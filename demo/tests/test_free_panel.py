import json
import os
import sys
import threading
import time
import urllib.error

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import app as demo_app
import free_panel as fp
import local_mode

SOURCES = "Ballot B-017 machine: A | paper: B"


def reply(outcome="NotReproduced", quote="B-017 machine: A"):
    return json.dumps({"outcome": outcome, "confidence": "High", "reasoning": "One differs.",
                       "evidence": [{"source": 1, "quote": quote}]})


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(demo_app, "_custom_running", False)
    # test_local_mode.py reloads this module with local mode on and leaves it on.
    monkeypatch.setattr(demo_app, "LOCAL_ENABLED", False)
    demo_app.app.config["TESTING"] = True
    with demo_app.app.test_client() as c:
        yield c


@pytest.fixture
def on(monkeypatch):
    monkeypatch.setenv("VALICHORD_FREE_PANEL", "1")
    monkeypatch.setenv("OPENROUTER_API_KEY", "test-value")
    monkeypatch.setattr(fp, "requests_left", lambda *a: 50)


def body(**kw):
    return {"mode": "free", "claim": "c", "user_answer": "a", "user_verdict": "NotSupported",
            "sources": SOURCES, **kw}


# ── off unless opted in ───────────────────────────────────────────────────────

@pytest.mark.parametrize("flag,key", [("", "k"), ("1", ""), ("0", "k")])
def test_off_without_both_flag_and_key(monkeypatch, client, flag, key):
    monkeypatch.setenv("VALICHORD_FREE_PANEL", flag)
    monkeypatch.setenv("OPENROUTER_API_KEY", key)
    page = client.get("/demo").data.decode()
    assert "const VALICHORD_FREE=false;" in page
    assert client.get("/demo/panel-status").status_code == 404
    assert client.post("/demo/custom/run", json=body()).status_code == 400


def test_page_has_no_unfilled_placeholders(client, on):
    page = client.get("/demo").data.decode()
    assert "const VALICHORD_FREE=true;" in page
    assert "__PANEL_SIZE__" not in page and "__VALICHORD_" not in page
    assert "test-value" not in page


# ── request checks ────────────────────────────────────────────────────────────

@pytest.mark.parametrize("bad", [{"sources": ""}, {"user_verdict": ""}, {"user_verdict": "Maybe"},
                                 {"claim": "x" * (fp.MAX_CLAIM + 1)},
                                 {"sources": "x" * (fp.MAX_SOURCES + 1)}])
def test_bad_requests_are_refused(client, on, bad):
    assert client.post("/demo/custom/run", json=body(**bad)).status_code == 400


def test_refused_when_todays_allowance_is_used(client, on, monkeypatch):
    monkeypatch.setattr(fp, "requests_left", lambda *a: 2)
    r = client.post("/demo/custom/run", json=body())
    assert r.status_code == 429 and "midnight UTC" in r.get_json()["error"]


def test_status_counts_whole_checks(on, monkeypatch):
    monkeypatch.setenv("VALICHORD_PANEL_VALIDATOR_URLS", ",".join(f"http://n{i}" for i in range(9)))
    assert fp.status() == {"validators": 9, "checks_left": 5, "available": True}


# ── panel ─────────────────────────────────────────────────────────────────────

def test_panel_has_no_gemini_and_only_free_models():
    seats, reserves = fp.panel(9)
    for m in seats + reserves:
        assert m["provider"] == "openrouter"
        assert m["model"].endswith(":free") or m["model"] == "openrouter/free"
    assert len(seats) == 9


def test_failed_model_is_replaced_and_not_asked_again():
    asked = []

    def ask(entry, prompt):
        asked.append(entry["model"])
        if entry["model"] == fp.panel(3)[0][0]["model"]:
            raise OSError("busy")
        return reply()

    out = fp.ask_panel("claim", local_mode.split_sources(SOURCES), 3, ask=ask)
    assert [v["outcome"] for v in out] == ["FailedToReproduce"] * 3
    assert len(asked) == 4 == len(set(asked))


def test_busy_model_is_asked_again_once_reserves_run_out(monkeypatch):
    monkeypatch.setattr(fp, "BUSY_PAUSE_S", 0.01)
    monkeypatch.setattr(fp, "panel", lambda n: ([{"model": "m", "label": "m"}], []))
    calls = []

    def ask(entry, prompt):
        calls.append(1)
        if len(calls) < 3:
            raise urllib.error.HTTPError("u", 429, "busy", {}, None)
        return reply()

    out = fp.ask_panel("claim", local_mode.split_sources(SOURCES), 1, ask=ask)
    assert out[0]["outcome"] == "FailedToReproduce" and len(calls) == 3


def test_one_slow_model_does_not_hold_up_the_panel():
    slow = fp.panel(3)[0][1]["model"]
    let_go = threading.Event()

    def ask(entry, prompt):
        if entry["model"] == slow:
            let_go.wait(20)
        return reply()

    began = time.monotonic()
    out = fp.ask_panel("claim", local_mode.split_sources(SOURCES), 3, ask=ask, deadline=1)
    took = time.monotonic() - began
    let_go.set()
    assert took < 10
    assert [v["outcome"] for v in out] == ["FailedToReproduce", "UnableToAssess", "FailedToReproduce"]


def test_no_reserves_left_is_an_honest_blank():
    out = fp.ask_panel("claim", local_mode.split_sources(SOURCES), 3, ask=lambda e, p: "no idea")
    assert {v["outcome"] for v in out} == {"UnableToAssess"}
    assert all("no answer" in v["model"] for v in out)


def test_invented_quote_is_marked():
    s = local_mode.split_sources(SOURCES)
    assert fp.read_verdict(reply(), s)["evidence"][0]["verified"]
    assert not fp.read_verdict(reply(quote="all 24 match"), s)["evidence"][0]["verified"]


def test_headlines():
    f, r = "FailedToReproduce", "Reproduced"
    assert fp.headline([f, f, f], f) == "Not supported, say all 3 AIs that answered (the same as your sealed answer)"
    assert "2 of the 3 AIs that answered (different" in fp.headline([f, f, r], r)
    assert "split" in fp.headline([f, r], r)


# ── the round ─────────────────────────────────────────────────────────────────

def _run(monkeypatch, verdicts):
    posts = []

    def post(url, payload, timeout=600):
        posts.append((url, payload))
        return {"external_hash_b64": "uhC8kX", "harmony_record_hash": "uhCkkY"}

    monkeypatch.setattr(fp, "_node_post", post)
    monkeypatch.setattr(fp, "_node_get", lambda u: {"phase": "RevealOpen"})
    monkeypatch.setattr(fp, "_wait_until_seen", lambda *a, **k: None)
    monkeypatch.setattr(fp, "ask_panel", lambda *a, **k: verdicts)
    job = {}
    fp.start("SECRETCLAIM", "SECRETANSWER", "NotSupported", "SECRETSOURCE text", job)
    return posts, job


def _v(outcome):
    return {"outcome": outcome, "confidence": "High", "reasoning": "SECRETREASON", "evidence": [],
            "model": "some/model"}


def test_nothing_the_visitor_typed_reaches_the_public_record(monkeypatch):
    posts, job = _run(monkeypatch, [_v("FailedToReproduce")] * 3)
    fp.finish("SECRETCLAIM", "SECRETANSWER", "NotSupported", job)
    sent = json.dumps(posts)
    assert "SECRET" not in sent
    assert job["_salt"] not in sent
    assert job["status"] == "done"


def test_last_commit_waits_until_it_sees_all_the_others(monkeypatch):
    events = []
    monkeypatch.setattr(fp, "_node_post", lambda url, p, timeout=600:
                        events.append(url) or {"external_hash_b64": "uhC8kX"})
    monkeypatch.setattr(fp, "_wait_until_seen", lambda url, what, need, *a, **k:
                        events.append((url, what, need)))
    monkeypatch.setattr(fp, "ask_panel", lambda *a, **k: [_v("Reproduced")] * 3)
    fp.start("c", "a", "Supported", "text", {})
    last = fp.validator_urls()[-1]
    gate = events.index((last, "commitments", 2))
    commits = [i for i, e in enumerate(events) if isinstance(e, str) and e.endswith("/commit")]
    assert [i < gate for i in commits] == [True, True, False]


def test_receipt_reproduces_the_published_fingerprints(monkeypatch):
    posts, job = _run(monkeypatch, [_v("FailedToReproduce")] * 3)
    fp.finish("SECRETCLAIM", "SECRETANSWER", "NotSupported", job)
    r = job["result"]["receipt"]
    published = posts[0][1]["metrics"][0]["produced_value"]
    assert fp.fingerprint(r["salt"], r["your_verdict"], r["your_answer"]) == published
    commit = next(p for u, p in posts if u.endswith("/commit"))
    assert fp.fingerprint(r["salt"], r["reasons"][0]["reasoning"]) in commit["verdict"]["reasoning"]


def test_silent_models_take_no_seat_and_the_record_says_so(monkeypatch):
    monkeypatch.setenv("VALICHORD_PANEL_VALIDATOR_URLS", ",".join(f"http://n{i}" for i in range(9)))
    asked = [_v("UnableToAssess")] * 5 + [_v("FailedToReproduce")] * 4
    posts, job = _run(monkeypatch, asked)
    fp.finish("SECRETCLAIM", "SECRETANSWER", "NotSupported", job)
    request = next(p for u, p in posts if u.endswith("/submit-request"))
    assert request["num_validators_required"] == 4
    assert "4 of 9" in request["discipline"]["content"]
    assert sum(u.endswith("/commit") for u, _ in posts) == 4
    r = job["result"]
    assert (r["validator_count"], r["models_asked"], len(r["models_silent"])) == (4, 9, 5)
    assert r["outcome"] == "FailedToReproduce"


def test_round_is_not_submitted_when_most_models_failed(monkeypatch):
    with pytest.raises(RuntimeError, match="Too few"):
        _run(monkeypatch, [_v("Reproduced"), _v("UnableToAssess"), _v("UnableToAssess")])
