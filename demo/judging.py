"""Judging page: judges lock scores, then separate validators redo the sums.

Off unless VALICHORD_JUDGING is on. The nodes must run the matching
researcher-node.mjs and validator-node.mjs, so switch it on only after they do.

What this server is trusted with: nothing about the result. The judge's browser
seals the scores (contest-check.mjs) and sends only a fingerprint; the hash of
the locked list goes on the network before any score is sent here. Each validator
node then does the whole check itself and seals its own answer. This module only
carries messages, so a dishonest copy of it is caught the same way as a
dishonest organiser.

What goes on the permanent record: the list's hash, and totals by position
("entry 1 total"). Never a judge's or an entry's name.

The scores are held in memory while a round runs and dropped when it ends.
"""
from __future__ import annotations

import logging
import os
import re
import threading
import time
import urllib.parse
import uuid
from concurrent.futures import ThreadPoolExecutor

from ai_validator import _node_progress, _wait_until_seen
from ai_validator_cma import _node_get, _node_post
from free_panel import RESEARCHER_URL, validator_urls

log = logging.getLogger(__name__)

VALIDATORS = 3
MAX_LIVE = 2                 # contests being checked at once; the server has one core
MAX_CONTESTS = 200
TTL_S = 3600
LOCKS_PER_HOUR = 60          # each lock writes to a network that never forgets
MAX_BYTES = 64_000
POLL_S = 0.2
DISCIPLINE = {"type": "Other", "content": "Judging contest: did the locked scores give the announced winner?"}

_contests: dict = {}
_lock = threading.Lock()


def enabled() -> bool:
    return os.environ.get("VALICHORD_JUDGING", "").strip().lower() in {"1", "true", "yes", "on"}


class Refused(Exception):
    """A request we will not carry out; the text is shown to the visitor."""


def lock_list(list_hash: str) -> dict:
    """Put the hash of the locked list on the network, before any score is opened."""
    if not isinstance(list_hash, str) or not re.fullmatch(r"[0-9a-f]{64}", list_hash):
        raise Refused("That is not a fingerprint.")
    now = time.time()
    with _lock:
        for cid in [c for c, v in _contests.items()
                    if now - v["at"] > TTL_S and v["status"] != "running"]:
            del _contests[cid]
        if len(_contests) >= MAX_CONTESTS or sum(now - v["at"] < 3600 for v in _contests.values()) >= LOCKS_PER_HOUR:
            raise Refused("The judging demo is busy. Please try again in a little while.")
        cid = str(uuid.uuid4())
        _contests[cid] = {"at": now, "status": "locking", "hash": list_hash}
    urls = validator_urls()[:VALIDATORS]
    try:
        started = time.monotonic()
        ext = _node_post(f"{RESEARCHER_URL}/submit-request", {
            "data_hash_hex": list_hash, "discipline": DISCIPLINE,
            "num_validators_required": len(urls)}, timeout=60)["external_hash_b64"]
        with ThreadPoolExecutor(len(urls)) as pool:
            seen = all(pool.map(lambda u: _wait_until_seen(
                u, "request", 1, ext, old_pause=30, max_wait=60, every=POLL_S), urls))
        if not seen:
            raise RuntimeError("not every validator received the locked list")
    except Exception:
        with _lock:
            _contests.pop(cid, None)
        raise
    seconds = round(time.monotonic() - started, 2)
    _contests[cid].update(status="locked", ext=ext, urls=urls)
    return {"contest_id": cid, "external_hash_b64": ext, "validators": len(urls), "seconds": seconds}


def begin_check(cid: str, opened, announced, full_list) -> None:
    with _lock:
        c = _contests.get(cid)
        if not c:
            raise Refused("This contest has expired. Please start again.")
        if c["status"] != "locked":
            raise Refused("This contest has already been checked. A result can only be announced once.")
        if sum(v["status"] == "running" for v in _contests.values()) >= MAX_LIVE:
            raise Refused("Two other contests are being checked. Please try again in a few seconds.")
        c.update(status="running", phase="announcing", sealed=0)
    contest = {"list": full_list, "opened": opened, "announced": announced}
    threading.Thread(target=_run, args=(c, contest), daemon=True).start()


def _announced_metrics(announced) -> list:
    sums = announced.get("totals") if isinstance(announced, dict) else None
    sums = sums if isinstance(sums, list) else []
    row = lambda name, v: {"metric_name": name, "produced_value": str(v)[:20],
                           "expected_value": str(v)[:20], "within_tolerance": True}
    rows = [row(f"entry {i + 1} total", v) for i, v in enumerate(sums[:30]) if type(v) is int]
    w = announced.get("winner") if isinstance(announced, dict) else None
    return rows + ([row("winner is entry", w + 1)] if type(w) is int else [])


def _first_to_see_all(urls: list, ext: str) -> str:
    """The first node holding every opened answer; any of them may write the record.

    Waiting for one fixed node took 2.3 s (median) in local rounds, against 0.8 s
    for whichever is first."""
    give_up = time.monotonic() + 120
    while time.monotonic() < give_up:
        for u in urls:
            if (_node_progress(u, "attestations", ext) or 0) >= len(urls):
                return u
        time.sleep(POLL_S)
    raise RuntimeError("the opened answers did not reach any validator")


def _run(c: dict, contest: dict) -> None:
    try:
        _round(c, contest)
        c["status"] = "done"
    except Exception as e:      # shown to the visitor in plain words; details in the log
        log.warning("judging round failed: %s", e)
        c.update(status="error", error="The network did not finish this round. Nothing is wrong with "
                                       "your contest: please start again.")


def _round(c: dict, contest: dict) -> None:
    ext, urls = c["ext"], c["urls"]
    started = time.monotonic()
    metrics = _announced_metrics(contest["announced"])
    # The organiser's result is sealed here, after the list and before any validator answers.
    _node_post(f"{RESEARCHER_URL}/lock-result", {"data_hash_hex": c["hash"], "metrics": metrics}, timeout=60)

    c["phase"] = "checking"
    answers = [None] * len(urls)

    def commit(i):
        answers[i] = _node_post(f"{urls[i]}/commit", {
            "external_hash_b64": ext, "discipline": DISCIPLINE, "contest": contest}, timeout=120)
        with _lock:
            c["sealed"] += 1

    with ThreadPoolExecutor(len(urls)) as pool:
        # The validator that completes the set opens the reveal, and checks only once
        # whether it is the last, so it must see the other seals first.
        list(pool.map(commit, range(len(urls) - 1)))
        _wait_until_seen(urls[-1], "commitments", len(urls) - 1, ext, old_pause=30, every=POLL_S)
        commit(len(urls) - 1)

        c["phase"] = "opening"
        q = urllib.parse.quote(ext)
        give_up = time.monotonic() + 120
        while _node_get(f"{RESEARCHER_URL}/phase?hash={q}").get("phase") != "RevealOpen":
            if time.monotonic() > give_up:
                raise RuntimeError("the reveal phase did not open")
            time.sleep(POLL_S)
        opening = [pool.submit(_node_post, f"{u}/reveal", {"external_hash_b64": ext}) for u in urls]
        _node_post(f"{RESEARCHER_URL}/reveal", {"external_hash_b64": ext, "metrics": metrics})
        for f in opening:
            f.result()

    c["phase"] = "recording"
    writer = _first_to_see_all(urls, ext)
    if not _node_post(f"{writer}/create-harmony-record", {"external_hash_b64": ext}).get("harmony_record_hash"):
        raise RuntimeError("the record was not written")
    c["result"] = {
        "answers": [{"outcome": a["outcome"], "reasoning": a["reasoning"]} for a in answers],
        "confirmed": all(a["outcome"] == "Reproduced" for a in answers),
        "record_url": f"{RESEARCHER_URL}/record?hash={q}",
        "seconds": round(time.monotonic() - started, 1),
    }


def status(cid: str):
    c = _contests.get(cid)
    return c and {k: c[k] for k in ("status", "phase", "sealed", "result", "error") if k in c}
