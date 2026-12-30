"""The gateway's interface and its refusals (the design, 5 and 6)."""
import gzip
import json
import logging

import pytest

import homes
from serving import MARK, run, serving
from sleep_inbox.static import CSP

SNAPSHOT = "/api/v1/hosts/alpha/snapshot"
VOTES = "/api/v1/hosts/alpha/votes"


async def post(client, body, headers=MARK, path=VOTES):
    async with client.post(path, json=body, headers=headers) as answer:
        return answer.status, await answer.json()


def test_hosts_names_this_host_and_its_peers(store):
    async def go():
        async with serving(store, peers={"gamma": "https://gamma.example:8450",
                                         "beta": "https://beta.example:8450"}) as client:
            async with client.get("/api/v1/hosts", headers=MARK) as answer:
                assert answer.status == 200 and answer.headers["Cache-Control"] == "no-store"
                return await answer.json()
    assert run(go()) == {"self": "alpha", "hosts": ["alpha", "beta", "gamma"], "version": "0.1.0"}


def test_the_snapshot_lists_every_record_and_is_not_sent_twice(store):
    async def go():
        async with serving(store) as client:
            async with client.get(SNAPSHOT, headers=MARK) as answer:
                assert answer.status == 200 and answer.headers["Content-Encoding"] == "gzip"
                etag, first = answer.headers["ETag"], await answer.json()
            async with client.get(SNAPSHOT, headers={**MARK, "If-None-Match": etag}) as answer:
                assert answer.status == 304 and await answer.read() == b""
            async with client.get(SNAPSHOT, headers={**MARK, "Accept-Encoding": "identity"}) as answer:
                assert "Content-Encoding" not in answer.headers
                assert await answer.json() == first
            return etag, first
    etag, first = run(go())
    assert first["host"] == "alpha" and first["keep_weeks"] == 8.0 and etag == '"' + first["etag"] + '"'
    assert len(first["records"]) == 12 and first["counts"]["inbox"] == 12
    assert {record["id"] for record in first["records"]} == set(homes.ids_of(store))


def test_a_vote_changes_the_store_and_answers_with_the_new_counts(store):
    ids = homes.ids_of(store)

    async def go():
        async with serving(store) as client:
            async with client.get(SNAPSHOT, headers=MARK) as answer:
                before = answer.headers["ETag"]
            status, voted = await post(client, {"action": "discard", "ids": ids[:3]})
            assert status == 200
            async with client.get(SNAPSHOT, headers={**MARK, "If-None-Match": before}) as answer:
                assert answer.status == 200
                after = await answer.json()
            status, kept = await post(client, {"action": "keep", "ids": [ids[3]], "weeks": 2})
            status2, rejected = await post(client, {"action": "reject", "ids": [ids[4]], "note": "wrong"})
            status3, undone = await post(client, {"action": "restore", "ids": ids[:5]})
            return voted, after, kept, rejected, undone
    voted, after, kept, rejected, undone = run(go())
    assert [r["state"] for r in voted["results"]] == ["discarded"] * 3 and all(r["ok"] for r in voted["results"])
    assert [r["record"] for r in voted["results"]] == [
        record for cid in ids[:3] for record in after["records"] if record["id"] == cid]
    assert kept["results"][0]["record"]["kept_until"] and rejected["results"][0]["record"]["notes"] == "wrong"
    assert voted["counts"]["inbox"] == 9 and voted["counts"]["discarded"] == 3 and voted["etag"] == after["etag"]
    assert voted["before"] != voted["etag"] and kept["before"] == voted["etag"]
    assert kept["results"][0]["state"] == "parked" and rejected["results"][0]["state"] == "rejected"
    assert store.store.get_candidate(ids[4])[0]["status"] == "provisional"       # restored below
    assert all(r["ok"] and r["state"] == "inbox" for r in undone["results"]) and undone["counts"]["inbox"] == 12


@pytest.mark.parametrize("body", [
    {"action": "delete", "ids": ["c1"]}, {"action": "discard"}, {"action": "discard", "ids": []},
    {"action": "discard", "ids": "c1"}, {"action": "discard", "ids": [1]}, {"action": "discard", "ids": ["a", "a"]},
    {"action": "keep", "ids": ["c1"], "weeks": 0}, {"action": "keep", "ids": ["c1"], "weeks": True},
    {"action": "reject", "ids": ["c1"], "note": "x" * 501}, {"action": "discard", "ids": ["c1"], "extra": 1},
    ["discard"], "discard",
])
def test_a_body_that_is_no_vote_is_refused_and_changes_nothing(store, body):
    async def go():
        async with serving(store) as client:
            return await post(client, body)
    assert run(go()) == (400, {"error": "bad_vote"})
    assert store.counts()["inbox"] == 12


def test_a_vote_that_is_not_json_text_is_refused(store):
    async def go():
        async with serving(store) as client:
            async with client.post(VOTES, data=b"{not json", headers={**MARK, "Content-Type": "application/json"}) as a:
                return a.status, await a.json()
    assert run(go()) == (400, {"error": "bad_vote"})


# ------------------------------------------------------------ refusals ----
CROSS_SITE = [
    ({}, "mark_missing"),                                                         # a form, an image, a bare fetch
    ({"X-Sleep-Inbox": "0"}, "mark_missing"),
    ({**MARK, "Origin": "https://elsewhere.example"}, "origin_refused"),
    ({**MARK, "Origin": "null"}, "origin_refused"),
    ({**MARK, "Sec-Fetch-Site": "cross-site"}, "cross_site"),
    ({**MARK, "Sec-Fetch-Site": "same-site"}, "cross_site"),
    ({**MARK, "Origin": "https://alpha.example:8450", "Sec-Fetch-Site": "none"}, "cross_site"),
]


@pytest.mark.parametrize("headers,reason", CROSS_SITE)
def test_a_request_from_another_site_cannot_vote_or_read(store, headers, reason):
    ids = homes.ids_of(store)

    async def go():
        async with serving(store) as client:
            voted = await post(client, {"action": "discard", "ids": ids}, headers=headers)
            async with client.get(SNAPSHOT, headers=headers) as answer:
                read = answer.status, await answer.json()
            async with client.get("/api/v1/hosts", headers=headers) as answer:
                listed = answer.status
            return voted, read, listed
    voted, read, listed = run(go())
    assert voted == (403, {"error": reason}) and read == (403, {"error": reason}) and listed == 403
    assert store.counts()["inbox"] == 12 and store.counts()["discarded"] == 0


def test_the_pages_own_requests_are_taken(store):
    headers = {**MARK, "Origin": "https://alpha.example:8450", "Sec-Fetch-Site": "same-origin"}

    async def go():
        async with serving(store) as client:
            return await post(client, {"action": "discard", "ids": homes.ids_of(store)[:1]}, headers=headers)
    status, body = run(go())
    assert status == 200 and body["results"][0]["ok"] is True


@pytest.mark.parametrize("content_type", ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data"])
def test_a_vote_in_a_forms_encoding_is_refused(store, content_type):
    async def go():
        async with serving(store) as client:
            body = json.dumps({"action": "discard", "ids": homes.ids_of(store)})
            async with client.post(VOTES, data=body, headers={**MARK, "Content-Type": content_type}) as answer:
                return answer.status, await answer.json()
    assert run(go()) == (403, {"error": "not_json"})
    assert store.counts()["discarded"] == 0


def test_no_answer_ever_allows_another_origin(store):
    async def go():
        async with serving(store) as client:
            headers = {"Origin": "https://elsewhere.example", "Access-Control-Request-Method": "POST",
                       "Access-Control-Request-Headers": "x-sleep-inbox,content-type"}
            async with client.options(VOTES, headers=headers) as answer:
                preflight = answer.status, dict(answer.headers)
            async with client.get(SNAPSHOT, headers={**MARK, "Origin": "https://alpha.example:8450"}) as answer:
                return preflight, dict(answer.headers)
    (status, pre), plain = run(go())
    assert status == 403
    assert not [name for name in (*pre, *plain) if name.lower().startswith("access-control-")]


@pytest.mark.parametrize("host", ["attacker.example", "127.0.0.1", "alpha.example:8450", "localhost:7450"])
def test_a_request_under_another_host_name_is_refused(store, host):
    async def go():
        async with serving(store) as client:
            async with client.get(SNAPSHOT, headers={**MARK, "Host": host}) as answer:
                read = answer.status, await answer.json()
            async with client.get("/healthz", headers={"Host": host}) as answer:
                return read, answer.status
    assert run(go()) == ((403, {"error": "host_refused"}), 403)


def test_health_holds_no_data_and_needs_no_mark(store):
    async def go():
        async with serving(store) as client:
            async with client.get("/healthz") as answer:
                return answer.status, await answer.json(), answer.headers["Cache-Control"]
    assert run(go()) == (200, {"ok": True, "host": "alpha", "version": "0.1.0"}, "no-store")


def test_a_path_outside_the_interface_is_not_found(store):
    async def go():
        async with serving(store) as client:
            out = []
            for path in ("/api/v1/hosts/alpha", "/api/v1/hosts/alpha/records", "/api/v1/hosts/ALPHA/snapshot",
                         "/api/v1/hosts/beta/snapshot", "/api/v2/hosts", "/index.html", "/"):
                async with client.get(path, headers=MARK) as answer:
                    out.append((answer.status, (await answer.json())["error"]))
            return out
    assert run(go()) == [(404, "not_found")] * 7


# ---------------------------------------------------------------- logs ----
def test_nothing_of_a_request_or_a_record_is_logged(store, caplog, capfd):
    ids = homes.ids_of(store)
    text = store.store.get_candidate(ids[0])[1]

    async def go():
        async with serving(store) as client:
            await post(client, {"action": "reject", "ids": ids[:2], "note": "a private note"})
            await post(client, {"action": "nonsense"})
            await post(client, {"action": "discard", "ids": ids}, headers={})
            async with client.get(SNAPSHOT + "?q=privatequery", headers=MARK) as answer:
                await answer.read()
            async with client.get("/nowhere/privatepath") as answer:
                await answer.read()
    with caplog.at_level(logging.DEBUG):
        run(go())
    captured = capfd.readouterr()
    logged = caplog.text + captured.out + captured.err
    for private in (ids[0], ids[1], text, "private note", "privatequery", "privatepath", "/api/v1"):
        assert private not in logged


def test_a_handlers_failure_is_logged_by_its_class_alone(store, caplog, monkeypatch):
    def fail():
        raise RuntimeError("/secret/path and a record's words")
    monkeypatch.setattr(store, "snapshot", fail)

    async def go():
        async with serving(store) as client:
            async with client.get(SNAPSHOT, headers=MARK) as answer:
                return answer.status, await answer.json()
    with caplog.at_level(logging.DEBUG):
        assert run(go()) == (500, {"error": "internal"})
    assert "RuntimeError" in caplog.text and "secret" not in caplog.text and "words" not in caplog.text


# -------------------------------------------------------------- bundle ----
@pytest.fixture
def bundle(tmp_path):
    root = tmp_path / "web"
    (root / "assets").mkdir(parents=True)
    (root / "fonts").mkdir()
    (root / "index.html").write_text("<!doctype html><title>page</title>" + "x" * 2000)
    (root / "build.json").write_text('{"bundle":"0"}')
    (root / "assets" / "main-abc123.js").write_text("export {};" + " " * 2000)
    (root / "assets" / "main-abc123.css").write_text("body{}")
    (root / "assets" / "main.js.map").write_text("{}")
    (root / "fonts" / "face.woff2").write_bytes(b"wOF2" + bytes(64))
    (root / ".hidden").write_text("no")
    (root / "notes.md").write_text("no")
    (root / "link.js").symlink_to(tmp_path / "home")
    (tmp_path / "outside.js").write_text("outside")
    (root / "assets" / "leak.js").symlink_to(tmp_path / "outside.js")
    return root


def test_the_page_is_served_by_an_exact_list_with_its_policy(store, bundle):
    async def go():
        async with serving(store, web_root=bundle) as client:
            out = {}
            for path in ("/", "/build.json", "/assets/main-abc123.js", "/assets/main-abc123.css", "/fonts/face.woff2",
                         "/index.html", "/assets/main.js.map", "/.hidden", "/notes.md", "/link.js",
                         "/assets/leak.js", "/assets/", "/assets/../index.html", "/assets%2f..%2f..%2foutside.js"):
                async with client.get(path) as answer:
                    out[path] = (answer.status, answer.headers.get("Content-Type"),
                                 answer.headers.get("Cache-Control"), dict(answer.headers), await answer.read())
            return out
    out = run(go())
    status = {path: got[0] for path, got in out.items()}
    assert [path for path, code in status.items() if code == 200] == [
        "/", "/build.json", "/assets/main-abc123.js", "/assets/main-abc123.css", "/fonts/face.woff2"]
    assert all(code == 404 for path, code in status.items() if path not in (
        "/", "/build.json", "/assets/main-abc123.js", "/assets/main-abc123.css", "/fonts/face.woff2"))
    assert out["/"][1] == "text/html; charset=utf-8" and out["/"][2] == "no-cache"
    assert out["/"][3]["Content-Security-Policy"] == CSP and "'unsafe-inline'" not in CSP
    assert out["/"][3]["X-Content-Type-Options"] == "nosniff" and out["/"][3]["X-Frame-Options"] == "DENY"
    assert out["/"][3]["Referrer-Policy"] == "no-referrer"
    assert out["/assets/main-abc123.js"][1] == "text/javascript; charset=utf-8"
    assert out["/assets/main-abc123.js"][2] == "public, max-age=31536000, immutable"
    assert out["/fonts/face.woff2"][1] == "font/woff2" and out["/fonts/face.woff2"][4].startswith(b"wOF2")


def test_gzip_of_a_snapshot_is_its_body(store):
    async def go():
        async with serving(store) as client:
            client._auto_decompress = False
            async with client.get(SNAPSHOT, headers=MARK) as answer:
                return await answer.read()
    assert json.loads(gzip.decompress(run(go())))["host"] == "alpha"
