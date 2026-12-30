"""The store: every vote and its reversal on a Sleep home made for the test (the design, 2 to 4)."""
import fcntl
import os
import re
import subprocess
import sys
import threading
import time
from datetime import date, timedelta
from pathlib import Path

import pytest

import homes
from sleep_inbox.sleep import DISCARDED_AT, PREV_NOTES, PREV_SOURCE, SleepError, SleepStore


def meta_of(store, cid):
    got = store.store.get_candidate(cid)
    assert got is not None
    return got[0]


def one(store, action, cid, **more):
    (result,) = store.vote(action, [cid], **more)
    return result


def in_pool(store, cid):
    return os.path.isfile(os.path.join(store.paths.candidates_dir(), cid + ".md"))


def in_archive(store, cid):
    return os.path.isfile(os.path.join(store.paths.archive_dir("candidates"), cid + ".md"))


def permanent(store):
    return sorted(name for name in os.listdir(store.memory_dir()) if name != "MEMORY.md")


def records(store):
    import json
    return {record["id"]: record for record in json.loads(store.snapshot().body)["records"]}


# ------------------------------------------------------------- promote ----
def test_promote_writes_a_permanent_record_and_archives_the_candidate(store):
    cid = homes.ids_of(store)[0]
    body = store.store.get_candidate(cid)[1]
    assert one(store, "promote", cid) == {"id": cid, "ok": True, "state": "promoted", "detail": ""}
    (name,) = permanent(store)
    text = Path(store.memory_dir(), name).read_text()
    assert body in text and "status: promoted" in text
    assert name[:-3] in Path(store.memory_dir(), "MEMORY.md").read_text()
    assert in_archive(store, cid) and not in_pool(store, cid)
    meta = meta_of(store, cid)
    assert meta["status"] == "promoted" and meta["source"] == "user" and meta["confirmed_by"] == "user"
    assert meta[PREV_SOURCE] == "agent"
    assert store.counts()["promoted"] == 1 and store.counts()["permanent"] == 1


def test_a_promote_is_the_users_own_confirmation_so_a_preference_is_taken(store):
    cid = homes.ids_of(store)[0]
    store._rewrite(cid, lambda meta: meta.update(kind="preference"))
    assert store.store.promote(cid, dry_run=True)[0] is False       # Sleep refuses an agent's reading of the user
    assert one(store, "promote", cid)["ok"] is True


def test_sleep_still_refuses_a_speculative_record_and_its_reason_is_given(store):
    cid = homes.ids_of(store)[0]
    store._rewrite(cid, lambda meta: meta.update(trust="speculative", source="inferred"))
    result = one(store, "promote", cid)
    assert result["ok"] is False and result["state"] == "inbox" and "speculative" in result["detail"]
    assert permanent(store) == [] if os.path.isdir(store.memory_dir()) else True


def test_unpromote_retracts_the_permanent_record_and_gives_the_candidate_back_as_it_was(store):
    cid = homes.ids_of(store)[0]
    before = dict(meta_of(store, cid))
    one(store, "promote", cid)
    (name,) = permanent(store)
    assert one(store, "unpromote", cid) == {"id": cid, "ok": True, "state": "inbox", "detail": ""}
    assert "status: retracted" in Path(store.memory_dir(), name).read_text()
    assert name[:-3] not in Path(store.memory_dir(), "MEMORY.md").read_text()
    assert in_pool(store, cid) and not in_archive(store, cid)
    after = meta_of(store, cid)
    assert after["source"] == "agent" and after["status"] == "provisional"
    assert {key: after[key] for key in before} == before
    assert set(after) - set(before) == {"reviewed"}
    assert store.counts()["permanent"] == 0
    # and it can be promoted again, into a file of its own
    assert one(store, "promote", cid)["ok"] is True
    assert len(permanent(store)) == 2 and store.counts()["permanent"] == 1


def test_demote_leaves_the_candidate_rejected_and_restore_reopens_it(store):
    cid = homes.ids_of(store)[0]
    one(store, "promote", cid)
    assert one(store, "demote", cid)["state"] == "rejected"
    assert meta_of(store, cid)["status"] == "refused" and in_pool(store, cid)
    assert one(store, "restore", cid)["state"] == "inbox"
    meta = meta_of(store, cid)
    assert meta["source"] == "agent" and "promoted_to" not in meta and PREV_SOURCE not in meta


# ---------------------------------------------------------------- keep ----
def test_keep_parks_a_record_that_stays_provisional(store):
    cid = homes.ids_of(store)[0]
    assert one(store, "keep", cid)["state"] == "parked"
    meta = meta_of(store, cid)
    assert meta["status"] == "provisional" and in_pool(store, cid)
    assert meta["kept_until"] == (date.today() + timedelta(days=56)).isoformat()
    assert cid in {m["id"] for m in store.store.list_candidates(status="provisional")}   # still T1, still recalled
    counts = store.counts()
    assert (counts["inbox"], counts["parked"], counts["provisional"]) == (11, 1, 12)
    assert records(store)[cid]["kept_until"] == meta["kept_until"]


def test_keep_takes_its_weeks_and_restore_ends_it(store):
    cid = homes.ids_of(store)[0]
    one(store, "keep", cid, weeks=2)
    assert meta_of(store, cid)["kept_until"] == (date.today() + timedelta(days=14)).isoformat()
    assert one(store, "restore", cid)["state"] == "inbox"
    meta = meta_of(store, cid)
    assert "kept" not in meta and "kept_until" not in meta


def test_a_keep_that_has_run_out_is_in_the_inbox_again(store):
    cid = homes.ids_of(store)[0]
    one(store, "keep", cid)
    store._rewrite(cid, lambda meta: meta.update(kept_until=date.today().isoformat()))
    assert store.state_of(cid) == "inbox"


# ------------------------------------------------------------- discard ----
def test_discard_moves_the_record_to_sleeps_archive_with_no_verdict(store):
    cid = homes.ids_of(store)[0]
    body = store.store.get_candidate(cid)[1]
    assert one(store, "discard", cid) == {"id": cid, "ok": True, "state": "discarded", "detail": ""}
    assert in_archive(store, cid) and not in_pool(store, cid)
    meta, kept_body = store.store.get_candidate(cid)
    assert meta["status"] == "discarded" and DISCARDED_AT in meta and kept_body == body
    assert cid not in {m["id"] for m in store.store.list_candidates()}                   # no longer recalled
    counts = store.counts()
    assert (counts["inbox"], counts["discarded"], counts["refused"], counts["pool"]) == (11, 1, 0, 11)


def test_a_discarded_record_may_be_learned_again_and_a_rejected_one_may_not(store):
    # Two texts with no words in common: Sleep's refusal gate scores a new text against every refused one.
    gone_text = "Quarterly orchard yields doubled whenever irrigation valves opened before sunrise."
    wrong_text = "Telescope mirrors fog over if the dome shutters stay closed past midnight."
    (_, gone), (_, wrong) = (store.store.add_candidate(text, cwd="/home/dev/src/atlas")
                             for text in (gone_text, wrong_text))
    one(store, "discard", gone)
    one(store, "reject", wrong)
    ok, new_id = store.store.add_candidate(gone_text, cwd="/home/dev/src/atlas")
    assert ok and new_id != gone
    ok, why = store.store.add_candidate(wrong_text, cwd="/home/dev/src/atlas")
    assert not ok and wrong in why          # the rejected record still stands in the way of its own text


def test_restore_brings_a_discarded_record_back_to_the_pool(store):
    cid = homes.ids_of(store)[0]
    before = dict(meta_of(store, cid))
    one(store, "discard", cid)
    assert one(store, "restore", cid)["state"] == "inbox"
    assert in_pool(store, cid) and not in_archive(store, cid)
    after = meta_of(store, cid)
    assert {key: after[key] for key in before} == before and set(after) - set(before) == {"reviewed"}


def test_a_discard_stopped_before_its_second_step_leaves_the_record_in_the_inbox(store, monkeypatch):
    cid = homes.ids_of(store)[0]
    real = os.unlink

    def fail(path, *args, **kwargs):
        if str(path).endswith(cid + ".md"):
            raise OSError("stopped")
        return real(path, *args, **kwargs)

    monkeypatch.setattr(os, "unlink", fail)
    result = one(store, "discard", cid)
    assert result["ok"] is False and result["state"] == "inbox"
    assert in_pool(store, cid) and meta_of(store, cid)["status"] == "provisional"
    assert sum(record["id"] == cid for record in records(store).values()) == 1
    monkeypatch.setattr(os, "unlink", real)
    assert one(store, "discard", cid)["state"] == "discarded"
    assert in_archive(store, cid) and not in_pool(store, cid)


# -------------------------------------------------------------- reject ----
def test_reject_is_sleeps_refusal_and_keeps_the_record_in_view(store):
    cid = homes.ids_of(store)[0]
    assert one(store, "reject", cid, note="not  true\nany more")["state"] == "rejected"
    meta = meta_of(store, cid)
    assert meta["status"] == "refused" and meta["notes"] == "not true any more" and in_pool(store, cid)
    counts = store.counts()
    assert (counts["rejected"], counts["refused"], counts["provisional"]) == (1, 1, 11)


def test_restore_reopens_a_rejected_record_with_the_note_it_had(store):
    cid = homes.ids_of(store)[0]
    store._rewrite(cid, lambda meta: meta.update(notes="seen twice"))
    one(store, "reject", cid, note="wrong")
    assert meta_of(store, cid)[PREV_NOTES] == "seen twice"
    assert one(store, "restore", cid)["state"] == "inbox"
    meta = meta_of(store, cid)
    assert meta["notes"] == "seen twice" and PREV_NOTES not in meta and meta["status"] == "provisional"


def test_a_reject_without_a_note_keeps_the_notes(store):
    cid = homes.ids_of(store)[0]
    store._rewrite(cid, lambda meta: meta.update(notes="seen twice"))
    one(store, "reject", cid)
    assert meta_of(store, cid)["notes"] == "seen twice"
    one(store, "restore", cid)
    assert meta_of(store, cid)["notes"] == "seen twice"


# ---------------------------------------------------------------- bulk ----
def test_one_vote_takes_many_ids_and_answers_for_each(tmp_path, sleepkit):
    store = homes.make_home(tmp_path / "many", 600, sleepkit=sleepkit)
    ids = homes.ids_of(store)
    one(store, "reject", ids[0])
    asked = ids[:500] + ["c0000000000", "../../etc/passwd"]
    results = store.vote("discard", asked)
    assert [result["id"] for result in results][:501] == asked[:501]
    assert results[0] == {"id": ids[0], "ok": False, "state": "rejected", "detail": "is rejected"}
    assert all(result["ok"] and result["state"] == "discarded" for result in results[1:500])
    assert results[500] == {"id": "c0000000000", "ok": False, "state": None, "detail": "no such record"}
    assert results[501]["ok"] is False and results[501]["detail"] == "not an id"
    counts = store.counts()
    assert (counts["inbox"], counts["discarded"], counts["rejected"]) == (100, 499, 1)
    assert all(result["ok"] for result in store.vote("restore", ids[1:500]))
    assert store.counts()["inbox"] == 599


@pytest.mark.parametrize("action,start", [("restore", None), ("demote", None), ("unpromote", None),
                                          ("promote", "reject"), ("keep", "discard"), ("discard", "promote"),
                                          ("reject", "reject"), ("discard", "discard")])
def test_an_action_from_the_wrong_state_changes_nothing(store, action, start):
    cid = homes.ids_of(store)[0]
    if start:
        one(store, start, cid)
    state = store.state_of(cid)
    before = Path(store.store.get_candidate(cid)[0].get("_path", "") or (
        store._candidate_path(cid) if in_pool(store, cid) else store._archive_path(cid))).read_text()
    result = one(store, action, cid)
    assert result == {"id": cid, "ok": False, "state": state, "detail": "is " + state}
    where = store._candidate_path(cid) if in_pool(store, cid) else store._archive_path(cid)
    assert Path(where).read_text() == before


def test_an_unknown_action_is_an_error(store):
    with pytest.raises(ValueError):
        store.vote("delete", homes.ids_of(store)[:1])


# -------------------------------------------------------------- counts ----
def test_the_counts_are_the_numbers_sleeps_own_status_prints(store, sleepkit, env):
    ids = homes.ids_of(store)
    one(store, "promote", ids[0])
    one(store, "keep", ids[1])
    one(store, "discard", ids[2])
    one(store, "reject", ids[3])
    one(store, "promote", ids[4])
    one(store, "demote", ids[4])
    (store.home / ".quarantine" / "q1.json").write_text("{}")
    out = subprocess.run([sys.executable, str(sleepkit / "sleep.py"), "status"], env=env, capture_output=True,
                         text=True, check=True).stdout
    provisional, refused, total = map(int, re.search(
        r"T1 candidates\s+(\d+) provisional, (\d+) refused, (\d+) total", out).groups())
    parked = int(re.search(r"quarantine\s+(\d+) parked", out).group(1))
    permanent_line = int(re.search(r"\((\d+) permanent record", out).group(1))
    counts = store.counts()
    assert (counts["provisional"], counts["refused"], counts["pool"]) == (provisional, refused, total) == (8, 2, 10)
    assert counts["quarantine"] == parked == 1
    assert counts["permanent"] == 1 and permanent_line >= counts["permanent"]
    assert counts["inbox"] == 7 and counts["parked"] == 1 and counts["discarded"] == 1 and counts["promoted"] == 1
    assert sum(counts[state] for state in ("inbox", "parked", "rejected", "discarded", "promoted", "other")) == 12


def test_every_record_is_listed_once_with_what_the_page_shows(store):
    cid = homes.ids_of(store)[0]
    store._rewrite(cid, lambda meta: meta.update(cwd="/home/dev/src/atlas/.worktrees/topic-1", tags="build|tests",
                                                 evidence="a.txt|b.txt", injected="3", rediscovered="2"))
    listed = records(store)
    assert len(listed) == 12
    record = listed[cid]
    assert record["project"] == "/home/dev/src/atlas" and record["cwd"].endswith("topic-1")
    assert record["tags"] == ["build", "tests"] and record["evidence"] == ["a.txt", "b.txt"]
    assert (record["injected"], record["rediscovered"], record["state"]) == (3, 2, "inbox")
    assert record["body"] == store.store.get_candidate(cid)[1]


def test_a_project_under_the_users_home_is_written_with_a_tilde(store):
    home = os.path.expanduser("~")
    assert store.project_of(home + "/src/atlas/.worktrees/x") == "~/src/atlas"
    assert store.project_of(home + "-other/src") == home + "-other/src"


def test_a_superseded_record_is_listed_and_takes_no_vote(store):
    old, new = homes.ids_of(store)[:2]
    assert store.store.supersede(old, new)
    assert store.state_of(old) == "other" and records(store)[old]["superseded_by"] == [new]
    assert one(store, "discard", old)["ok"] is False


# -------------------------------------------------------------- reading ----
def tree(root):
    return sorted((str(path.relative_to(root)), path.stat().st_mtime_ns, path.stat().st_size)
                  for path in Path(root).rglob("*"))


def test_reading_writes_nothing(store):
    one(store, "promote", homes.ids_of(store)[0])
    before = tree(store.home)
    store._cache = None
    store.snapshot()
    store.counts()
    store.state_of(homes.ids_of(store)[0])
    assert tree(store.home) == before


def test_a_snapshot_is_kept_until_sleep_changes_the_home(store):
    first = store.snapshot()
    assert store.snapshot() is first
    time.sleep(0.01)
    assert store.store.set_status(homes.ids_of(store)[0], "refused")      # Sleep's own command, from anywhere
    second = store.snapshot()
    assert second.etag != first.etag and second.counts["rejected"] == 1


def test_only_the_files_that_changed_are_read_again(store, monkeypatch):
    ids = homes.ids_of(store)
    store.snapshot()
    parsed = []
    real = store.store.parse
    monkeypatch.setattr(store.store, "parse", lambda text: parsed.append(1) or real(text))
    time.sleep(0.01)
    store.store._write_candidate(store._candidate_path(ids[0]), dict(meta_of(store, ids[0]), notes="changed"),
                                 store.store.get_candidate(ids[0])[1])
    parsed.clear()
    assert records(store)[ids[0]]["notes"] == "changed" and len(parsed) == 1
    os.unlink(store._candidate_path(ids[1]))
    assert ids[1] not in records(store) and len(records(store)) == 11


def test_a_vote_answers_with_each_changed_record(store):
    ids = homes.ids_of(store)
    shown = store.vote_and_show("keep", ids[:2] + ["c0"], weeks=3)
    assert [result.get("record", {}).get("state") for result in shown["results"]] == ["parked", "parked", None]
    assert shown["results"][0]["record"] == records(store)[ids[0]]
    assert shown["counts"]["parked"] == 2 and shown["etag"] == store.snapshot().etag
    again = store.vote_and_show("restore", ids[:1])
    assert again["before"] == shown["etag"] and again["etag"] != again["before"]


def test_a_parked_record_that_was_discarded_or_rejected_comes_back_parked(store):
    gone, wrong = homes.ids_of(store)[:2]
    store.vote("keep", [gone, wrong], weeks=3)
    until = meta_of(store, gone)["kept_until"]
    one(store, "discard", gone)
    one(store, "reject", wrong)
    assert one(store, "restore", gone)["state"] == "parked" and one(store, "restore", wrong)["state"] == "parked"
    assert meta_of(store, gone)["kept_until"] == until
    assert one(store, "restore", gone)["state"] == "inbox"


def test_the_permanent_store_is_sleeps_own_and_never_the_working_directorys(store, tmp_path, monkeypatch):
    legacy = tmp_path / "home" / ".claude-work" / "projects" / "x" / "memory"
    legacy.mkdir(parents=True)
    (legacy / "old.md").write_text("---\nid: old\n---\nold\n")
    monkeypatch.chdir(tmp_path)
    assert store.memory_dir() == str(store.home / "memory")
    monkeypatch.setenv("SLEEP_MEMORY_DIR", str(tmp_path / "elsewhere"))
    assert store.memory_dir() == str(tmp_path / "elsewhere")
    monkeypatch.delenv("SLEEP_MEMORY_DIR")
    (store.home / "env").write_text("OTHER_KEY=never-read\nexport SLEEP_MEMORY_DIR='" + str(tmp_path / "named") + "'\n")
    assert store.memory_dir() == str(tmp_path / "named")


def test_a_directory_without_sleepkit_is_refused(tmp_path):
    with pytest.raises(SleepError):
        SleepStore(tmp_path, tmp_path / "sleep")


# ------------------------------------------------------------- signals ----
def test_sleeps_own_judgement_orders_the_inbox(store):
    if store.review is None:
        pytest.skip("this Sleep tree has no review module")
    ids = homes.ids_of(store)
    good, bad, mixed = ids[3], ids[5], ids[7]
    with store.feedback.ledger() as db:
        def report(cid, session, outcome, evidence, day):
            record = dict(store.store.get_candidate(cid)[0], _body=store.store.get_candidate(cid)[1])
            row = (store.feedback.scope(record["cwd"]), store.feedback.reference(record), session, outcome,
                   evidence, day)
            db.execute("INSERT OR IGNORE INTO events VALUES (?,?,?,?,?,?)", row)
            return row[0], row[1]
        for n, day in enumerate(("2026-01-01", "2026-01-02", "2026-01-03")):
            report(good, f"s{n}", "exposed", "none", day)
            report(good, f"s{n}", "helpful", "ok", day)
        for n in range(2):
            project, ref = report(bad, f"t{n}", "exposed", "none", "2026-01-02")
            report(bad, f"t{n}", "incorrect", "none", "2026-01-02")
        report(mixed, "u0", "exposed", "none", "2026-01-02")
        db.execute("CREATE TABLE IF NOT EXISTS recommendations (week TEXT, project TEXT, ref TEXT, "
                   "PRIMARY KEY(week, project, ref)) WITHOUT ROWID")
        db.execute("INSERT INTO recommendations VALUES (?,?,?)", (date.today().strftime("%G-W%V"), project, ref))
    import json
    payload = json.loads(store.snapshot().body)
    assert payload["signals"] is True
    order = [record["id"] for record in payload["records"]]
    assert order[:2] == [bad, good]                      # this week's recommendation, then what asks for a decision
    listed = {record["id"]: record for record in payload["records"]}
    assert listed[bad]["signal"]["label"] == "consider refusal" and listed[bad]["signal"]["recommended"] is True
    assert listed[good]["signal"] == {"label": "consider promotion", "recommended": False, "asks": True,
                                      "exposed": 3, "reported": 3, "positive": 3, "supported": 3, "days": 3,
                                      "negative": 0, "confirmed": 0, "redundant": 0}
    assert listed[mixed]["signal"]["label"] == "unproven" and listed[mixed]["signal"]["asks"] is False
    assert listed[ids[0]]["signal"] is None
    rest = [listed[cid]["ts"] for cid in order[2:]]
    assert rest == sorted(rest, reverse=True)            # the rest newest first


def test_without_a_ledger_there_are_no_signals_and_none_is_made(store):
    import json
    payload = json.loads(store.snapshot().body)
    assert payload["signals"] is False and all(record["signal"] is None for record in payload["records"])
    assert not (store.home / "feedback.sqlite3").exists()
    stamps = [record["ts"] for record in payload["records"]]
    assert stamps == sorted(stamps, reverse=True)


# ---------------------------------------------------------------- lock ----
def test_a_vote_waits_for_sleeps_candidate_lock(store):
    cid = homes.ids_of(store)[0]
    done = []
    with open(store.home / ".candidate-write.lock", "a+b") as lock:
        fcntl.flock(lock.fileno(), fcntl.LOCK_EX)          # as a Sleep process holds it while it writes
        voter = threading.Thread(target=lambda: done.append(store.vote("discard", [cid])))
        voter.start()
        voter.join(0.4)
        assert voter.is_alive() and in_pool(store, cid)    # nothing has changed while the lock is held
        fcntl.flock(lock.fileno(), fcntl.LOCK_UN)
    voter.join(10)
    assert done and done[0][0]["state"] == "discarded"


WRITER = """
import os, sys
sys.path.insert(0, sys.argv[1])
from sleepkit import paths, store
ids = sys.argv[3:]
paths.home()
n = 0
while not os.path.exists(sys.argv[2]):
    store.record_injection(ids)                      # what every session's recall does
    store.add_candidate("Writer %d note %d: the sampler rotates late rows." % (os.getpid(), n),
                        cwd="/home/dev/src/atlas")   # what a nightly pass does
    n += 1
print(n)
"""


def test_votes_and_sleeps_own_writers_do_not_corrupt_each_other(tmp_path, sleepkit, env):
    store = homes.make_home(tmp_path / "sleep", 80, sleepkit=sleepkit)
    ids = homes.ids_of(store)
    bodies = {cid: store.store.get_candidate(cid)[1] for cid in ids}
    stop = tmp_path / "stop"
    writers = [subprocess.Popen([sys.executable, "-c", WRITER, str(sleepkit), str(stop), *ids], env=env,
                                stdout=subprocess.PIPE, text=True) for _ in range(2)]
    try:
        time.sleep(0.3)
        for _ in range(3):
            assert all(r["ok"] for r in store.vote("discard", ids[:20]))
            assert all(r["ok"] for r in store.vote("keep", ids[20:40]))
            assert all(r["ok"] for r in store.vote("reject", ids[40:60], note="wrong"))
            assert all(r["ok"] for r in store.vote("promote", ids[60:80]))
            assert all(r["ok"] for r in store.vote("restore", ids[:60]))
            assert all(r["ok"] for r in store.vote("unpromote", ids[60:80]))
        assert all(r["ok"] for r in store.vote("discard", ids[:20]))
        assert all(r["ok"] for r in store.vote("reject", ids[20:40]))
    finally:
        stop.write_text("")
        rounds = [int(writer.communicate(timeout=60)[0]) for writer in writers]
    assert all(writer.returncode == 0 for writer in writers) and min(rounds) > 0
    for n, cid in enumerate(ids):
        assert in_pool(store, cid) != in_archive(store, cid)             # in exactly one place
        meta, body = store.store.get_candidate(cid)
        assert body == bodies[cid] and meta["id"] == cid
        assert meta["status"] == ("discarded" if n < 20 else "refused" if n < 40 else "provisional")
        assert int(meta.get("injected", 0)) > 0                          # the writers' stamps survived the votes
    leftovers = [name for name in os.listdir(store.paths.candidates_dir()) if not name.endswith(".md")]
    assert leftovers == []                                               # no half-written file
    counts = store.counts()
    assert (counts["discarded"], counts["rejected"]) == (20, 20) and counts["inbox"] >= 40
