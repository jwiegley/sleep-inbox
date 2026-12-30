"""One host's Sleep home, read and changed through Sleep's own code (the design, 1 to 4).

`SleepStore` imports the `sleepkit` package of the Sleep tree it is pointed at and calls its functions. Promote, keep,
reject and demote are Sleep's own. Discard and restore have no Sleep verb: they take Sleep's candidate lock and write
with Sleep's own writer. Nothing here opens a candidate file for writing by any other means.

One process holds one Sleep home: `sleepkit.paths.SLEEP_HOME` is a module's value. Calls block, and the caller runs
them one at a time (the app's one worker thread).
"""
import hashlib
import importlib
import json
import os
import re
import sqlite3
import sys
from collections import Counter, defaultdict
from dataclasses import dataclass
from datetime import date
from pathlib import Path
from urllib.parse import quote

ACTIONS = ("promote", "keep", "discard", "reject", "restore", "demote", "unpromote")
STATES = ("inbox", "parked", "rejected", "discarded", "promoted", "other")
# An id names a file, `<id>.md`, in two directories: letters and digits and nothing else.
ID = re.compile(r"[A-Za-z0-9]{1,64}")
# The states an action may start from. Anything else is answered `ok: false` and changes nothing.
FROM = {
    "promote": ("inbox", "parked"),
    "keep": ("inbox", "parked"),
    "discard": ("inbox", "parked"),
    "reject": ("inbox", "parked"),
    "restore": ("parked", "discarded", "rejected"),
    "demote": ("promoted",),
    "unpromote": ("promoted",),
}
# The fields this app adds to a record's frontmatter, each removed again by the restore that reads it.
PREV_NOTES = "inbox_prev_notes"
PREV_SOURCE = "inbox_prev_source"
DISCARDED_AT = "discarded_at"
_WORKTREE = re.compile(r"/\.worktrees/[^/]+")
# Labels after Sleep's own priority list, from the most telling.
_LATER_LABELS = ("useful", "unresolved", "redundant", "unproven")
_STAT_KEYS = ("exposed", "reported", "positive", "supported", "days", "negative", "confirmed", "redundant")


class SleepError(Exception):
    """The Sleep tree or home cannot be used. The text names no path."""


@dataclass(frozen=True)
class Snapshot:
    etag: str
    body: bytes
    counts: dict
    records: dict


def _int(value) -> int:
    try:
        return max(0, int(str(value or "0").strip() or 0))
    except ValueError:
        return 0


def _list(value) -> list[str]:
    if isinstance(value, (list, tuple)):
        return [str(item) for item in value if item]
    return [item for item in str(value or "").split("|") if item]


class SleepStore:
    def __init__(self, sleepkit_dir: Path, sleep_home: Path | None = None):
        root = Path(sleepkit_dir)
        if not (root / "sleepkit" / "store.py").is_file():
            raise SleepError("the sleepkit directory holds no sleepkit/store.py")
        if sleep_home is not None:
            os.environ["SLEEP_HOME"] = str(sleep_home)
        if str(root) not in sys.path:
            sys.path.insert(0, str(root))
        try:
            self.paths = importlib.import_module("sleepkit.paths")
            self.store = importlib.import_module("sleepkit.store")
        except Exception as error:
            raise SleepError("sleepkit cannot be imported: " + type(error).__name__) from None
        if Path(self.store.__file__).resolve().parent != (root / "sleepkit").resolve():
            raise SleepError("another sleepkit is already imported in this process")
        # Sleep's judgement of a record's use. A release tree without the review module has none.
        try:
            self.review = importlib.import_module("sleepkit.review")
            self.feedback = importlib.import_module("sleepkit.feedback")
        except Exception:
            self.review = self.feedback = None
        if sleep_home is not None:
            self.paths.SLEEP_HOME = str(sleep_home)
        self.home = Path(self.paths.SLEEP_HOME)
        self._user_home = os.path.expanduser("~")
        self._cache: tuple[tuple, Snapshot] | None = None
        # Each record's file as last parsed, by path, with the file's signature: a file Sleep has not touched
        # since is not read again.
        self._files: dict[str, tuple[tuple, dict | None]] = {}
        self.host = ""
        self.keep_weeks = 8.0

    # ------------------------------------------------------------ where ----
    def memory_dir(self) -> str:
        """T2: the override Sleep itself honours, else Sleep's own home. Never a directory read from the working
        directory of this process, which is what Sleep's legacy fallback would do."""
        value = (os.environ.get("SLEEP_MEMORY_DIR") or "").strip()
        if not value:
            value = self._env_file_value("SLEEP_MEMORY_DIR")
        return os.path.expanduser(value) if value else os.path.join(str(self.home), "memory")

    def _env_file_value(self, key: str) -> str:
        """One key of Sleep's env file, which may hold what a headless model call logs in with: no other line of it
        is kept, and none is ever logged."""
        try:
            with open(self.home / "env", encoding="utf-8") as handle:
                for raw in handle:
                    line = raw.strip()
                    if line.startswith("export "):
                        line = line[len("export "):].strip()
                    name, sep, value = line.partition("=")
                    if sep and name.strip() == key:
                        return value.strip().strip("'\"")
        except (OSError, UnicodeError):
            pass
        return ""

    def _candidate_path(self, cid: str) -> str:
        return os.path.join(self.paths.candidates_dir(), cid + ".md")

    def _archive_path(self, cid: str) -> str:
        return os.path.join(self.paths.archive_dir("candidates"), cid + ".md")

    # ------------------------------------------------------------ state ----
    def _state(self, meta: dict, archived: bool) -> str:
        status = meta.get("status")
        if status == "refused":
            return "rejected"
        if archived:
            return status if status in ("promoted", "discarded") else "other"
        if status == "provisional":
            return "parked" if self.store.is_kept(meta) else "inbox"
        return "other"

    def state_of(self, cid: str) -> str | None:
        """The state of one record as it is on disk now, or None where no file holds it. The pool's copy is read
        first, as Sleep reads it."""
        for path, archived in ((self._candidate_path(cid), False), (self._archive_path(cid), True)):
            try:
                with open(path, encoding="utf-8") as handle:
                    meta, body = self.store.parse(handle.read())
            except (OSError, UnicodeError):
                continue
            if meta.get("id") == cid and body.strip():
                return self._state(meta, archived)
        return None

    def project_of(self, cwd: str) -> str:
        """A record's project: its working directory with a worktree's own directory folded away, and the user's
        home written `~`."""
        project = _WORKTREE.sub("", cwd or "").rstrip("/")
        if project == self._user_home or project.startswith(self._user_home + "/"):
            project = "~" + project[len(self._user_home):]
        return project

    # ------------------------------------------------------------- read ----
    def _version(self) -> tuple:
        stamps = [date.today().isoformat()]
        for path in (self.paths.candidates_dir(), self.paths.archive_dir("candidates"), self.memory_dir(),
                     str(self.home / "feedback.sqlite3"), str(self.home / ".quarantine")):
            try:
                stamps.append(os.stat(path).st_mtime_ns)
            except OSError:
                stamps.append(0)
        return tuple(stamps)

    def _scan(self, directory: str, seen: set) -> list[dict]:
        """The parsed records of one directory, by name. Sleep writes a record as a new file renamed into place,
        so a file whose signature is unchanged holds what it held."""
        out = []
        try:
            entries = sorted(os.scandir(directory), key=lambda entry: entry.name)
        except OSError:
            return out
        for entry in entries:
            if not entry.name.endswith(".md"):
                continue
            try:
                stat = entry.stat()
            except OSError:
                continue
            signature = (stat.st_mtime_ns, stat.st_size, stat.st_ino)
            seen.add(entry.path)
            cached = self._files.get(entry.path)
            if cached is None or cached[0] != signature:
                try:
                    with open(entry.path, encoding="utf-8") as handle:
                        meta, body = self.store.parse(handle.read())
                except (OSError, UnicodeError):
                    meta = None
                else:
                    meta["_body"] = body
                    meta["_name"] = entry.name[:-3]
                cached = (signature, meta)
                self._files[entry.path] = cached
            if cached[1] is not None and cached[1]["_body"].strip():
                out.append(cached[1])
        return out

    def _load(self) -> list[tuple[dict, bool]]:
        """Every record once, with whether its file is the archive's, by Sleep's own rules of what a record is
        (`list_candidates`, `_archived_candidates`). The pool's copy stands where both hold one."""
        seen_paths: set = set()
        pool = [meta for meta in self._scan(self.paths.candidates_dir(), seen_paths)
                if meta.get("id") == meta["_name"]]
        seen = {meta["id"] for meta in pool}
        out = [(meta, False) for meta in pool]
        for meta in self._scan(self.paths.archive_dir("candidates"), seen_paths):
            if not meta.get("id") or meta["id"] in seen:
                continue
            seen.add(meta["id"])
            out.append((meta, True))
        for path in [path for path in self._files if path not in seen_paths]:
            del self._files[path]
        return out

    def _events(self):
        """The feedback ledger, read-only: rows by reference and project, and this week's reserved
        recommendations. None where there is no ledger or it cannot be read now."""
        path = self.home / "feedback.sqlite3"
        if self.review is None or not path.is_file():
            return None
        try:
            db = sqlite3.connect("file:" + quote(str(path)) + "?mode=ro", uri=True, timeout=1)
        except sqlite3.Error:
            return None
        try:
            rows = defaultdict(lambda: defaultdict(list))
            for project, ref, session, outcome, evidence, day in db.execute(
                    "SELECT project,ref,session,outcome,evidence,day FROM events "
                    "ORDER BY day,session,outcome,evidence"):
                rows[ref][project].append((session, outcome, evidence, day))
            try:
                reserved = set(db.execute("SELECT project,ref FROM recommendations WHERE week=?",
                                          (date.today().strftime("%G-W%V"),)))
            except sqlite3.Error:
                reserved = set()
            return rows, reserved
        except sqlite3.Error:
            return None
        finally:
            db.close()

    def _label_rank(self, label: str) -> int:
        priority = tuple(getattr(self.review, "PRIORITY", ()))
        order = priority + tuple(item for item in _LATER_LABELS if item not in priority)
        return order.index(label) if label in order else len(order)

    def _signal(self, record: dict, ledger) -> dict | None:
        """Sleep's own judgement of one record (`review.classify`), from the project whose sessions say the most."""
        if ledger is None or not record.get("cwd"):
            return None
        rows, reserved = ledger
        ref = record.get("_ref")
        if ref is None:
            try:
                ref = self.feedback.reference(record)
            except Exception:
                return None
            record["_ref"] = ref        # of the file's own fields, so it stands for as long as the file does
        by_project = rows.get(ref)
        if not by_project:
            return None
        best = None
        for project, events in by_project.items():
            stats = self.review.summarize(events)
            label = self.review.classify(record, stats)
            recommended = (project, ref) in reserved
            key = (not recommended, self._label_rank(label), -stats["reported"], -stats["exposed"])
            if best is None or key < best[0]:
                best = (key, label, stats, recommended)
        _, label, stats, recommended = best
        asks = label in tuple(getattr(self.review, "PRIORITY", ()))
        return {"label": label, "recommended": recommended, "asks": asks,
                **{key: int(stats[key]) for key in _STAT_KEYS}}

    def _permanent(self) -> dict:
        """Active T2 records by id, where this Sleep build can list them with their provenance."""
        entries = getattr(self.store, "permanent_entries", None)
        if entries is None:
            return {}
        try:
            return {entry["id"]: entry for entry in entries(self.memory_dir())}
        except Exception:
            return {}

    def _permanent_count(self) -> int:
        try:
            names = os.listdir(self.memory_dir())
        except OSError:
            return 0
        count = 0
        for name in names:
            if not name.endswith(".md") or name == "MEMORY.md":
                continue
            try:
                with open(os.path.join(self.memory_dir(), name), encoding="utf-8") as handle:
                    if self.store.parse(handle.read())[0].get("status") != "retracted":
                        count += 1
            except (OSError, UnicodeError):
                continue
        return count

    def _record(self, meta: dict, archived: bool, ledger, permanent: dict) -> dict:
        state = self._state(meta, archived)
        signal = None
        if state in ("inbox", "parked"):
            signal = self._signal(meta, ledger)
        elif state == "promoted" and meta["id"] in permanent:
            signal = self._signal(permanent[meta["id"]], ledger)
        cwd = str(meta.get("cwd") or "")
        return {
            "id": meta["id"],
            "state": state,
            "kind": str(meta.get("kind") or ""),
            "source": str(meta.get("source") or ""),
            "trust": str(meta.get("trust") or ""),
            "cwd": cwd,
            "project": self.project_of(cwd),
            "tags": _list(meta.get("tags")),
            "evidence": _list(meta.get("evidence")),
            "ts": str(meta.get("ts") or ""),
            "event_at": str(meta.get("event_at") or ""),
            "body": str(meta.get("_body") or ""),
            "injected": _int(meta.get("injected")),
            "injected_at": str(meta.get("injected_at") or ""),
            "rediscovered": _int(meta.get("rediscovered")),
            "notes": str(meta.get("notes") or ""),
            "kept_until": str(meta.get("kept_until") or "") if state == "parked" else "",
            "reviewed": str(meta.get("reviewed") or ""),
            "promoted_at": str(meta.get("promoted_at") or "") if state == "promoted" else "",
            "superseded_by": _list(meta.get("superseded_by")),
            "redacted": meta.get("redacted") is True,
            "signal": signal,
        }

    @staticmethod
    def _order(record: dict):
        signal = record["signal"] or {}
        return (not signal.get("recommended", False), not signal.get("asks", False))

    def _counts(self, records: list[dict], loaded: list[tuple[dict, bool]]) -> dict:
        tally = Counter(record["state"] for record in records)
        counts = {state: tally.get(state, 0) for state in STATES}
        # The three numbers `sleepctl status` prints for T1, by its own rules.
        counts["provisional"] = counts["inbox"] + counts["parked"]
        counts["refused"] = counts["rejected"]
        counts["pool"] = sum(1 for _, archived in loaded if not archived)
        try:
            counts["quarantine"] = sum(1 for name in os.listdir(self.home / ".quarantine") if name.endswith(".json"))
        except OSError:
            counts["quarantine"] = 0
        counts["permanent"] = self._permanent_count()
        return counts

    def _build(self) -> Snapshot:
        loaded = self._load()
        ledger = self._events()
        permanent = self._permanent()
        records = [self._record(meta, archived, ledger, permanent) for meta, archived in loaded]
        # Recommended first, then what asks for a decision, then the rest; newest first within each.
        records.sort(key=lambda record: record["ts"], reverse=True)
        records.sort(key=self._order)
        counts = self._counts(records, loaded)
        payload = {"host": self.host, "keep_weeks": self.keep_weeks, "signals": ledger is not None,
                   "counts": counts, "records": records}
        rest = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode()
        etag = hashlib.sha256(rest).hexdigest()[:32]
        body = b'{"etag":"' + etag.encode() + b'",' + rest[1:]
        return Snapshot(etag=etag, body=body, counts=counts, records={record["id"]: record for record in records})

    def snapshot(self) -> Snapshot:
        """Every record with its state and signal, and the counts. Kept until a directory it was read from
        changes; a read that a write overlapped is answered and not kept."""
        before = self._version()
        if self._cache is not None and self._cache[0] == before:
            return self._cache[1]
        built = self._build()
        self._cache = (before, built) if self._version() == before else None
        return built

    def counts(self) -> dict:
        return self.snapshot().counts

    # ------------------------------------------------------------ write ----
    def _rewrite(self, cid: str, change) -> bool:
        """Under Sleep's candidate lock: read the record where it lives, apply `change` to its frontmatter, write
        it back with Sleep's writer, then let Sleep file it by its status. False where no file holds the id."""
        with self.store._store_lock(".candidate-write.lock"):
            got = self.store.get_candidate(cid)
            if not got:
                return False
            meta, body = got
            change(meta)
            path = self._candidate_path(cid)
            if not os.path.isfile(path):
                path = self._archive_path(cid)
            self.store._write_candidate(path, meta, body)
            self.store._relocate_for_status(cid, meta.get("status"))
            return True

    def _discard(self, cid: str) -> bool:
        """Move a provisional record to Sleep's candidate archive, with no verdict. The archive's copy is written
        first and the pool's removed second, so a stop between the two leaves the record as it was."""
        with self.store._store_lock(".candidate-write.lock"):
            pool = self._candidate_path(cid)
            try:
                with open(pool, encoding="utf-8") as handle:
                    meta, body = self.store.parse(handle.read())
            except (OSError, UnicodeError):
                return False
            if meta.get("id") != cid or meta.get("status") != "provisional" or not body.strip():
                return False
            now = self.paths.now()
            meta["status"] = "discarded"
            meta["reviewed"] = now
            meta[DISCARDED_AT] = now
            self.store._write_candidate(self._archive_path(cid), meta, body)
            os.unlink(pool)
            return True

    def _restore(self, cid: str) -> bool:
        def change(meta: dict) -> None:
            if meta.get("status") == "provisional":
                # Parked: the restore ends the keep. Of any other state it takes back the verdict alone, and a
                # record that was parked when it was discarded or rejected is parked again.
                meta.pop("kept", None)
                meta.pop("kept_until", None)
            meta["status"] = "provisional"
            meta["reviewed"] = self.paths.now()
            meta.pop(DISCARDED_AT, None)
            if PREV_NOTES in meta:
                meta["notes"] = meta.pop(PREV_NOTES)
            if PREV_SOURCE in meta:
                # A promote's confirmation made the source `user`; taken back, the record says again who wrote it.
                meta["source"] = meta.pop(PREV_SOURCE)
                for key in ("confirmed_by", "confirmed_at", "promoted_to", "promoted_at"):
                    meta.pop(key, None)
        return self._rewrite(cid, change)

    def _apply(self, action: str, cid: str, weeks: float, note: str) -> tuple[bool, str]:
        store = self.store
        if action == "promote":
            before = store.get_candidate(cid)
            source = str(before[0].get("source") or "") if before else ""
            ok, detail = store.promote(cid, memory_dir=self.memory_dir(), confirmed=True)
            if ok:
                self._rewrite(cid, lambda meta: meta.setdefault(PREV_SOURCE, source))
            return ok, "" if ok else detail
        if action == "keep":
            ok, detail = store.keep_candidate(cid, weeks=weeks)
            return ok, "" if ok else detail
        if action == "discard":
            return self._discard(cid), ""
        if action == "reject":
            extra = None
            if note:
                before = store.get_candidate(cid)
                extra = {"notes": note, PREV_NOTES: str(before[0].get("notes") or "") if before else ""}
            return bool(store.set_status(cid, "refused", extra)), ""
        if action == "restore":
            return self._restore(cid), ""
        if action in ("demote", "unpromote"):
            ok, detail = store.demote(cid, memory_dir=self.memory_dir())
            if ok and action == "unpromote":
                ok = self._restore(cid)
            return ok, "" if ok else detail
        raise ValueError(action)

    def vote(self, action: str, ids: list[str], weeks: float | None = None, note: str = "") -> list[dict]:
        """Apply one action to each id, in order. Each answer says whether it was done, the record's state now,
        and why not where it was not. One record's failure stops no other."""
        if action not in ACTIONS:
            raise ValueError("unknown action")
        note = " ".join(str(note or "").split())
        results = []
        for cid in ids:
            if not isinstance(cid, str) or not ID.fullmatch(cid):
                results.append({"id": str(cid)[:64], "ok": False, "state": None, "detail": "not an id"})
                continue
            state = self.state_of(cid)
            if state is None:
                results.append({"id": cid, "ok": False, "state": None, "detail": "no such record"})
                continue
            if state not in FROM[action]:
                results.append({"id": cid, "ok": False, "state": state, "detail": "is " + state})
                continue
            try:
                ok, detail = self._apply(action, cid, weeks if weeks is not None else self.keep_weeks, note)
            except Exception as error:
                ok, detail = False, type(error).__name__
            results.append({"id": cid, "ok": bool(ok), "state": self.state_of(cid), "detail": detail})
        self._cache = None
        return results

    def vote_and_show(self, action: str, ids: list[str], weeks: float | None = None, note: str = "") -> dict:
        """A vote, and what the page needs to show its outcome without asking again: each changed record as it
        is now, the counts, and the snapshot's tag."""
        before = self.snapshot().etag
        results = self.vote(action, ids, weeks, note)
        snap = self.snapshot()
        for result in results:
            if result["ok"]:
                result["record"] = snap.records.get(result["id"])
        # `before` is the tag of what these results were applied to: a page that holds that snapshot, and
        # applies them, holds the one tagged `etag`.
        return {"results": results, "counts": snap.counts, "before": before, "etag": snap.etag}
