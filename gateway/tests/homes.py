"""Sleep homes made for a test: every record's text is generated here from the word lists below.

`make_home` lays down a private Sleep home and fills it through Sleep's own writer. Run as a program it makes one for
the page's end-to-end tests:

    python -P tests/homes.py DIR COUNT [SEED]
"""
import os
import random
import sys
import time
from pathlib import Path

GATEWAY = Path(__file__).resolve().parent.parent
if str(GATEWAY) not in sys.path:
    sys.path.insert(0, str(GATEWAY))

from sleep_inbox.sleep import SleepStore  # noqa: E402

SLEEPKIT = Path(os.environ.get("SLEEP_INBOX_SLEEPKIT") or "/nonexistent")
KINDS = ("fact",) * 16 + ("preference",) * 3 + ("warning", "procedure")
PROJECTS = ("atlas", "birch", "cobalt", "delta", "ember", "fjord", "garnet", "harbor", "indigo", "juniper",
            "kestrel", "lumen", "meadow", "nimbus", "orchid", "pewter", "quartz", "russet", "sable", "tundra")
NOUNS = ("parser", "scheduler", "cache", "index", "queue", "renderer", "migration", "fixture", "worker", "ledger",
         "router", "codec", "planner", "sampler", "bundle", "watcher")
VERBS = ("retries", "skips", "rebuilds", "reorders", "truncates", "merges", "defers", "validates", "rotates")
OBJECTS = ("stale entries", "empty batches", "its own output", "the second pass", "late rows", "duplicate keys",
           "the warm path", "unsorted input", "partial writes")
WHEN = ("after a restart", "under load", "on the first run", "when the list is empty", "once a day",
        "before each commit", "while a build is running", "at the end of a session")
TAGS = ("build", "tests", "layout", "naming", "tooling", "review", "storage", "timing")
ROOT = "/home/dev/src"


def sentence(rng: random.Random, n: int) -> str:
    """One record's text. The number makes each one its own, so that no two are near-duplicates."""
    return "In %s the %s %s %s %s (note %d). %s" % (
        rng.choice(PROJECTS), rng.choice(NOUNS), rng.choice(VERBS), rng.choice(OBJECTS), rng.choice(WHEN), n,
        "Seen once; the cause was not looked into." if rng.random() < 0.4 else "The same held in a second session.")


def record_of(rng: random.Random, n: int, now: float, seed: int = 7) -> tuple[dict, str]:
    project = rng.choice(PROJECTS)
    cwd = f"{ROOT}/{project}"
    if rng.random() < 0.2:
        cwd += "/.worktrees/topic-%d" % rng.randrange(4)
    ts = time.strftime("%Y-%m-%dT%H:%M:%S%z", time.localtime(now - rng.randrange(40 * 86400)))
    meta = {
        # A home's ids are its own: the seed is part of each, as a host's clock is of a real one.
        "id": "c%010d%02x%04x" % (1_700_000_000 + n, seed % 256, n),
        "ts": ts,
        "event_at": "",
        "source": "agent",
        "trust": "observed",
        "kind": rng.choice(KINDS),
        "status": "provisional",
        "session": "",
        "cwd": cwd,
        "tags": "|".join(sorted(rng.sample(TAGS, rng.randrange(0, 3)))),
        "evidence": f"{cwd}/notes/n{n}.txt" if rng.random() < 0.8 else "",
        "supersedes": "",
        "superseded_by": "",
        "redacted": "false",
        "notes": "",
    }
    if rng.random() < 0.7:
        meta["injected"] = str(rng.randrange(1, 9))
        meta["injected_at"] = ts
    return meta, sentence(rng, n)


def make_home(path: Path, count: int = 12, seed: int = 7, sleepkit: Path | None = None) -> SleepStore:
    """A private Sleep home at `path` holding `count` provisional records, and the store over it."""
    path = Path(path)
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    os.chmod(path, 0o700)
    store = SleepStore(sleepkit or SLEEPKIT, path)
    store.host = "alpha"
    store.paths.home()
    rng = random.Random(seed)
    now = time.time()
    for n in range(count):
        meta, body = record_of(rng, n, now, seed)
        store.store._write_candidate(os.path.join(store.paths.candidates_dir(), meta["id"] + ".md"), meta, body)
    return store


def ids_of(store: SleepStore) -> list[str]:
    return sorted(meta["id"] for meta in store.store.list_candidates())


if __name__ == "__main__":
    made = make_home(Path(sys.argv[1]), int(sys.argv[2]), seed=int(sys.argv[3]) if len(sys.argv) > 3 else 7)
    print(len(ids_of(made)))
