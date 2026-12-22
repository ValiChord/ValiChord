"""The judging page's server side, with the nodes faked. The check itself is in
contest-check.mjs and tested by demo/test_contest_check.mjs."""
import os
import sys
import time

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import app as demo_app  # noqa: E402
import judging  # noqa: E402

HASH = "ab" * 32


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setenv("VALICHORD_JUDGING", "1")
    judging._contests.clear()
    demo_app.app.config["TESTING"] = True
    with demo_app.app.test_client() as c:
        yield c


@pytest.fixture
def nodes(monkeypatch):
    calls = []

    def post(url, payload, timeout=0):
        calls.append((url.rsplit("/", 1)[1], payload))
        return {"submit-request": {"external_hash_b64": "uEXT"},
                "commit": {"outcome": "Reproduced", "reasoning": "same"},
                "create-harmony-record": {"harmony_record_hash": "uREC"}}.get(url.rsplit("/", 1)[1], {})

    monkeypatch.setattr(judging, "_node_post", post)
    monkeypatch.setattr(judging, "_node_get", lambda url: {"phase": "RevealOpen"})
    monkeypatch.setattr(judging, "_wait_until_seen", lambda *a, **k: True)
    monkeypatch.setattr(judging, "_node_progress", lambda *a: 3)
    return calls


def _finish(client, cid):
    for _ in range(100):
        s = client.get(f"/demo/judging/status/{cid}").get_json()
        if s["status"] in ("done", "error"):
            return s
        time.sleep(0.02)
    raise AssertionError(s)


def test_off_by_default(client, monkeypatch):
    monkeypatch.delenv("VALICHORD_JUDGING")
    assert client.get("/demo/judging").status_code == 404
    assert client.get("/demo/judging/contest-check.mjs").status_code == 404
    assert client.post("/demo/judging/lock", json={"list_hash": HASH}).status_code == 404


def test_page_and_its_check_module_are_served(client):
    assert b"Can you fix this competition?" in client.get("/demo/judging").data
    r = client.get("/demo/judging/contest-check.mjs")
    assert r.status_code == 200 and "javascript" in r.content_type


def test_a_whole_contest(client, nodes):
    locked = client.post("/demo/judging/lock", json={"list_hash": HASH}).get_json()
    # Only the fingerprint has gone out so far.
    assert [c[0] for c in nodes] == ["submit-request"] and nodes[0][1]["data_hash_hex"] == HASH
    contest = {"list": {"l": 1}, "opened": [{"judge": "Ada"}], "announced": {"totals": [3, 5], "winner": 1}}
    body = {"contest_id": locked["contest_id"], **contest}
    assert client.post("/demo/judging/check", json=body).status_code == 200
    s = _finish(client, locked["contest_id"])
    assert s["result"]["confirmed"] and len(s["result"]["answers"]) == 3
    # The organiser's result is sealed before any validator starts, and every
    # validator is handed the contest itself, not a verdict.
    kinds = [c[0] for c in nodes]
    assert kinds.index("lock-result") < kinds.index("commit")
    commits = [p for k, p in nodes if k == "commit"]
    assert len(commits) == 3 and all(p["contest"] == contest and "verdict" not in p for p in commits)
    # Nothing the organiser's node publishes names a judge.
    assert "Ada" not in str([p for k, p in nodes if k != "commit"])
    # Announced once only, and the scores are not kept.
    assert client.post("/demo/judging/check", json=body).status_code == 409
    assert "Ada" not in str(judging._contests)


def test_one_validator_disagreeing_is_not_confirmed(client, nodes, monkeypatch):
    real, n = judging._node_post, iter(range(9))

    def post(url, payload, timeout=0):
        out = real(url, payload)
        return {"outcome": "FailedToReproduce", "reasoning": "no"} if url.endswith("/commit") and next(n) == 1 else out

    monkeypatch.setattr(judging, "_node_post", post)
    cid = client.post("/demo/judging/lock", json={"list_hash": HASH}).get_json()["contest_id"]
    client.post("/demo/judging/check", json={"contest_id": cid, "announced": None})
    assert _finish(client, cid)["result"]["confirmed"] is False


@pytest.mark.parametrize("bad", [None, "", "zz" * 32, 7, HASH + "a", ["a"]])
def test_only_a_fingerprint_can_be_locked(client, nodes, bad):
    assert client.post("/demo/judging/lock", json={"list_hash": bad}).status_code == 409
    assert nodes == []


def test_limits(client, nodes, monkeypatch):
    assert client.post("/demo/judging/lock", data=b"[" + b"1," * 40_000).status_code == 413
    monkeypatch.setattr(judging, "LOCKS_PER_HOUR", 1)
    assert client.post("/demo/judging/lock", json={"list_hash": HASH}).status_code == 200
    assert client.post("/demo/judging/lock", json={"list_hash": HASH}).status_code == 409


def test_a_network_fault_says_so_without_details(client, nodes, monkeypatch):
    def broken(*a, **k):
        raise RuntimeError("secret-host refused")

    cid = client.post("/demo/judging/lock", json={"list_hash": HASH}).get_json()["contest_id"]
    monkeypatch.setattr(judging, "_node_post", broken)
    client.post("/demo/judging/check", json={"contest_id": cid})
    s = _finish(client, cid)
    assert s["status"] == "error" and "secret-host" not in str(s)
    r = client.post("/demo/judging/lock", json={"list_hash": HASH})
    assert r.status_code == 502 and "secret-host" not in r.get_data(as_text=True)
