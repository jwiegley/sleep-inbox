"""The hub (the design, 7): three gateways as child processes, each over a home of its own, and a peer that is
down. `alpha` names the three others as peers; `beta` names `alpha` back."""
import json
import subprocess
import sys

import pytest

import homes
from serving import MARK, call, children, free_port, write_config

HOSTS = {"alpha": 6, "beta": 9, "gamma": 4}


@pytest.fixture
def fleet(tmp_path, sleepkit):
    ports = {name: free_port() for name in (*HOSTS, "delta")}
    ids = {}
    for seed, (name, count) in enumerate(HOSTS.items()):
        ids[name] = homes.ids_of(homes.make_home(tmp_path / name, count, seed=seed, sleepkit=sleepkit))
    origin = {name: f"http://127.0.0.1:{port}" for name, port in ports.items()}
    peers = {"alpha": {name: origin[name] for name in ("beta", "gamma", "delta")}, "beta": {"alpha": origin["alpha"]},
             "gamma": {}}
    configs = {name: write_config(tmp_path / f"{name}.toml", host=name, port=ports[name], home=tmp_path / name,
                                  peers=peers[name]) for name in HOSTS}
    with children(configs, ports) as procs:
        yield {"ports": ports, "ids": ids, "configs": configs, "procs": procs}


def counts(fleet, name):
    """A host's counts, asked of that host's own gateway."""
    return call(fleet["ports"][name], "GET", f"/api/v1/hosts/{name}/snapshot")[1]["counts"]


def test_one_gateway_shows_every_host_and_a_peer_that_is_down_stops_no_other(fleet):
    hub = fleet["ports"]["alpha"]
    assert call(hub, "GET", "/api/v1/hosts")[1]["hosts"] == ["alpha", "beta", "delta", "gamma"]
    for name, count in HOSTS.items():
        status, snap = call(hub, "GET", f"/api/v1/hosts/{name}/snapshot")
        assert status == 200 and snap["host"] == name and snap["counts"]["inbox"] == count
        assert {record["id"] for record in snap["records"]} == set(fleet["ids"][name])
    assert call(hub, "GET", "/api/v1/hosts/delta/snapshot") == (502, {"error": "peer_unreachable"})
    assert call(hub, "POST", "/api/v1/hosts/delta/votes", {"action": "discard", "ids": ["c1"]}) == (
        502, {"error": "peer_unreachable"})
    assert call(hub, "GET", "/api/v1/hosts/beta/snapshot")[0] == 200            # still, after delta's failure


def test_a_vote_through_the_hub_changes_the_named_host_and_no_other(fleet):
    hub = fleet["ports"]["alpha"]
    beta_ids = fleet["ids"]["beta"]
    status, voted = call(hub, "POST", "/api/v1/hosts/beta/votes", {"action": "discard", "ids": beta_ids[:4]})
    assert status == 200 and all(r["ok"] and r["state"] == "discarded" for r in voted["results"])
    assert voted["counts"]["inbox"] == 5 and voted["counts"]["discarded"] == 4
    assert counts(fleet, "beta")["discarded"] == 4
    assert counts(fleet, "alpha")["inbox"] == 6 and counts(fleet, "gamma")["inbox"] == 4
    for action, state in (("promote", "promoted"), ("keep", "parked"), ("reject", "rejected")):
        status, voted = call(hub, "POST", "/api/v1/hosts/gamma/votes",
                             {"action": action, "ids": [fleet["ids"]["gamma"].pop()]})
        assert status == 200 and voted["results"][0]["state"] == state
    gamma = counts(fleet, "gamma")
    assert (gamma["inbox"], gamma["promoted"], gamma["parked"], gamma["rejected"]) == (1, 1, 1, 1)
    status, undone = call(hub, "POST", "/api/v1/hosts/beta/votes", {"action": "restore", "ids": beta_ids[:4]})
    assert status == 200 and counts(fleet, "beta")["inbox"] == 9
    assert counts(fleet, "alpha") == call(hub, "GET", "/api/v1/hosts/alpha/snapshot")[1]["counts"]
    assert counts(fleet, "alpha")["inbox"] == 6


def test_a_peers_ids_mean_nothing_on_another_host(fleet):
    hub = fleet["ports"]["alpha"]
    status, voted = call(hub, "POST", "/api/v1/hosts/gamma/votes", {"action": "discard", "ids": fleet["ids"]["beta"]})
    assert status == 200 and not any(r["ok"] for r in voted["results"])
    assert counts(fleet, "gamma")["inbox"] == 4 and counts(fleet, "beta")["inbox"] == 9


def test_a_forwarded_snapshot_is_not_sent_twice_and_a_refusal_is_passed_back(fleet):
    hub = fleet["ports"]["alpha"]
    status, snap = call(hub, "GET", "/api/v1/hosts/beta/snapshot")
    assert call(hub, "GET", "/api/v1/hosts/beta/snapshot",
                headers={**MARK, "If-None-Match": '"' + snap["etag"] + '"'})[0] == 304
    assert call(hub, "POST", "/api/v1/hosts/beta/votes", {"action": "nonsense", "ids": ["c1"]}) == (
        400, {"error": "bad_vote"})


def test_a_forwarded_request_is_never_forwarded_again(fleet):
    hop = {**MARK, "X-Sleep-Inbox-Hop": "1"}
    # beta names alpha as a peer, and alpha names beta: a request that has made one hop stops where it is.
    assert call(fleet["ports"]["beta"], "GET", "/api/v1/hosts/alpha/snapshot")[0] == 200
    assert call(fleet["ports"]["beta"], "GET", "/api/v1/hosts/alpha/snapshot", headers=hop) == (
        404, {"error": "not_found"})
    assert call(fleet["ports"]["alpha"], "POST", "/api/v1/hosts/beta/votes",
                {"action": "discard", "ids": fleet["ids"]["beta"]}, headers=hop) == (404, {"error": "not_found"})
    assert counts(fleet, "beta")["inbox"] == 9
    # a forwarded request for the host itself is served: that is what a hub sends
    assert call(fleet["ports"]["beta"], "GET", "/api/v1/hosts/beta/snapshot", headers=hop)[0] == 200


def test_the_hub_cannot_be_used_from_another_site(fleet):
    hub = fleet["ports"]["alpha"]
    for headers in ({}, {**MARK, "Origin": "https://elsewhere.example"}, {**MARK, "Sec-Fetch-Site": "cross-site"}):
        assert call(hub, "POST", "/api/v1/hosts/beta/votes", {"action": "discard", "ids": fleet["ids"]["beta"]},
                    headers=headers)[0] == 403
    assert counts(fleet, "beta")["inbox"] == 9


def test_a_gateway_that_is_stopped_says_nothing_of_a_request(fleet):
    hub = fleet["ports"]["alpha"]
    ids = fleet["ids"]["beta"]
    call(hub, "POST", "/api/v1/hosts/beta/votes", {"action": "reject", "ids": ids[:2], "note": "a private note"})
    call(hub, "GET", "/api/v1/hosts/delta/snapshot")
    call(hub, "GET", "/private/path?q=privatequery")
    logs = ""
    for proc in fleet["procs"].values():
        proc.terminate()
        logs += proc.communicate(timeout=10)[0]
    assert "serving alpha on 127.0.0.1" in logs and "stopped" in logs
    for private in (ids[0], "private", "/api/", "delta", "note"):
        assert private not in logs


def test_counts_prints_a_hosts_counts_and_changes_nothing(fleet, tmp_path):
    before = sorted((str(path), path.stat().st_mtime_ns) for path in (tmp_path / "gamma").rglob("*"))
    out = subprocess.run([sys.executable, "-P", "-m", "sleep_inbox", "counts", "--config", str(fleet["configs"]["gamma"])],
                         env={"PYTHONPATH": str(homes.GATEWAY)}, capture_output=True, text=True, check=True).stdout
    assert json.loads(out)["inbox"] == 4 and json.loads(out)["provisional"] == 4
    assert sorted((str(path), path.stat().st_mtime_ns) for path in (tmp_path / "gamma").rglob("*")) == before
