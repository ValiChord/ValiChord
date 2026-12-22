"""The no-key path for the web demo: a panel of free AI models judges pasted evidence.

Off unless VALICHORD_FREE_PANEL is on AND OPENROUTER_API_KEY is set, so merging
this changes nothing on a deployment that has not opted in.

How it differs from the visitor's-own-key path
----------------------------------------------
* The models have no web search, so they judge the claim ONLY against the source
  material the visitor pastes (same prompt and quote check as local_mode).
* Only OpenRouter ':free' models. Gemini's free tier is left out on purpose: its
  terms allow only paid services in apps offered to people in the UK, EEA or
  Switzerland.
* What goes on the permanent public record is outcomes, confidence and model
  names, plus fingerprints. The claim, the sources, the visitor's answer and the
  models' written reasons stay off it: that record can never be deleted, and a
  visitor may paste anything. The visitor gets a receipt holding the text and the
  salt, which is what lets them prove later what the fingerprints stand for.
* No AI adjudicator. The visitor picks a verdict as well as writing an answer, so
  the comparison is a plain lookup and costs no request.
* The daily allowance is shared by every visitor and is small (50 requests on an
  account that has never bought credit). A model that fails is replaced by the
  next reserve. When the reserves run out, a model that said "busy" (HTTP 429) is
  asked again until the deadline: busy replies did not count against the allowance
  when measured on 2026-12-22 (about 20 requests sent, 11 counted).
* Only models that answered take part in the round. A busy model has not judged
  anything, and recording it as UnableToAssess would let silence outvote real
  verdicts. The page and the public record both say how many answered out of how
  many were asked.
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import secrets
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, wait

import local_mode
from agreement import derive_agreement_level, derive_majority_outcome
from ai_validator import _wait_until_seen
from ai_validator_cma import _node_get, _node_post, extract_verdict_json

log = logging.getLogger(__name__)

OPENROUTER = "https://openrouter.ai/api/v1"
RESEARCHER_URL = os.environ.get("VALICHORD_RESEARCHER_URL", "http://localhost:3001")
PANEL_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "panel_models.json")

MODEL_TIMEOUT_S = 60     # silence from one model
BUSY_PAUSE_S = 20
PANEL_DEADLINE_S = 45   # the whole panel; every answer that came in tests came within 32 s
MIN_ANSWERS = 3         # fewer than this and the round is not submitted
AT_ONCE = 4             # node calls in flight together; the Oracle server has one core
REVEAL_WINDOW_S = 600   # how long a finished panel waits for the visitor to click Reveal
MAX_CLAIM, MAX_ANSWER, MAX_SOURCES = 1500, 2000, 12000

# What the visitor and the models say -> what the protocol records.
WIRE = {"Reproduced": "Reproduced", "PartiallyReproduced": "PartiallyReproduced",
        "NotReproduced": "FailedToReproduce"}
PLAIN = {"Reproduced": "Supported", "PartiallyReproduced": "Partly supported",
         "FailedToReproduce": "Not supported", "UnableToAssess": "No answer"}
USER_VERDICTS = {"Supported": "Reproduced", "PartiallySupported": "PartiallyReproduced",
                 "NotSupported": "FailedToReproduce"}


# ── configuration ─────────────────────────────────────────────────────────────

def enabled() -> bool:
    flag = os.environ.get("VALICHORD_FREE_PANEL", "").strip().lower()
    return flag in {"1", "true", "yes", "on"} and bool(os.environ.get("OPENROUTER_API_KEY", "").strip())


def validator_urls() -> list:
    """The nodes that take part. A comma-separated VALICHORD_PANEL_VALIDATOR_URLS
    sets the panel size; without it, the three nodes the rest of the demo uses."""
    urls = [u.strip().rstrip("/") for u in
            os.environ.get("VALICHORD_PANEL_VALIDATOR_URLS", "").split(",") if u.strip()]
    if urls:
        return urls
    return [os.environ.get(f"VALICHORD_VALIDATOR_{i}_URL", f"http://localhost:{3001 + i}")
            for i in (1, 2, 3)]


def panel(n: int, path: str = PANEL_FILE) -> tuple:
    """(n seats, reserves) from panel_models.json, OpenRouter ':free' models only."""
    with open(path, encoding="utf-8") as f:
        cfg = json.load(f)
    models = [m for m in cfg["seats"] + cfg.get("reserves", [])
              if m["provider"] == "openrouter"
              and (m["model"].endswith(":free") or m["model"] == "openrouter/free")]
    if len(models) < n:
        raise ValueError(f"panel_models.json has {len(models)} free models for {n} validators")
    return models[:n], models[n:]


# ── daily allowance ───────────────────────────────────────────────────────────

_quota_lock = threading.Lock()
_quota = {"at": 0.0, "remaining": None}


def requests_left(max_age: float = 30.0):
    """Free requests left today, from OpenRouter's own counter, or None if unknown.
    Asked rather than counted here: this process restarts and loses any count."""
    with _quota_lock:
        if time.monotonic() - _quota["at"] < max_age and _quota["remaining"] is not None:
            return _quota["remaining"]
        try:
            req = urllib.request.Request(f"{OPENROUTER}/key", headers=_auth())
            with urllib.request.urlopen(req, timeout=10) as r:
                left = int(json.loads(r.read())["data"]["free_model_daily_requests"]["remaining"])
        except Exception as e:  # noqa: BLE001 - the page still works without a number
            log.warning("could not read the free allowance: %s", type(e).__name__)
            return None
        _quota.update(at=time.monotonic(), remaining=left)
        return left


def status() -> dict:
    n = len(validator_urls())
    left = requests_left()
    return {
        "validators": n,
        # An upper bound: a failed model costs an extra request.
        "checks_left": None if left is None else left // n,
        "available": left is None or left >= n,
    }


# ── asking the models ─────────────────────────────────────────────────────────

def _auth() -> dict:
    return {"Authorization": f"Bearer {os.environ.get('OPENROUTER_API_KEY', '').strip()}"}


def ask_model(entry: dict, prompt: str) -> str:
    body = json.dumps({"model": entry["model"],
                       "messages": [{"role": "user", "content": prompt}]}).encode()
    req = urllib.request.Request(f"{OPENROUTER}/chat/completions", data=body, method="POST",
                                 headers={"Content-Type": "application/json",
                                          "X-Title": "ValiChord demo", **_auth()})
    with urllib.request.urlopen(req, timeout=MODEL_TIMEOUT_S) as r:
        resp = json.loads(r.read())
    if "error" in resp:
        raise RuntimeError("provider error")
    return resp["choices"][0]["message"].get("content") or ""


def read_verdict(raw: str, sources: list) -> dict:
    obj = extract_verdict_json(raw)
    if not isinstance(obj, dict):
        raise ValueError("reply is not an object")
    outcome = WIRE.get(local_mode.normalise_outcome(obj.get("outcome")))
    if not outcome:
        raise ValueError("no usable outcome")
    return {
        "outcome":    outcome,
        "confidence": local_mode.normalise_confidence(obj.get("confidence")) or "Low",
        "reasoning":  str(obj.get("reasoning", "")).strip()[:1500],
        "evidence":   local_mode.clean_evidence(obj.get("evidence"), sources),
    }


def no_answer(entry: dict) -> dict:
    return {"outcome": "UnableToAssess", "confidence": "Low", "evidence": [],
            "reasoning": "This model gave no usable answer in time.",
            "model": f"{entry['label']} (no answer)"}


def ask_panel(claim: str, sources: list, n: int, ask=ask_model, deadline=PANEL_DEADLINE_S,
              on_answer=lambda: None) -> list:
    """n verdicts, asked at the same time. No two seats ever hold the same model."""
    seats, reserves = panel(n)
    lock = threading.Lock()
    closed = threading.Event()
    asking = list(seats)   # which model each seat is waiting for right now

    def fill(idx):
        entry = seats[idx]
        prompt = local_mode._VALIDATOR_TEMPLATE.format(
            system=local_mode.VALIDATOR_SOURCES_SYSTEM, idx=idx + 1, n=n,
            claim=claim, sources=local_mode.render_sources(sources))
        while True:
            asking[idx] = entry
            began = time.monotonic()
            try:
                verdict = {**read_verdict(ask(entry, prompt), sources), "model": entry["label"]}
                log.warning("free panel: %s answered in %.0fs", entry["label"], time.monotonic() - began)
                on_answer()
                return verdict
            except Exception as e:  # noqa: BLE001 - any failure moves to a reserve
                why = f"HTTP {e.code}" if isinstance(e, urllib.error.HTTPError) else type(e).__name__
                log.warning("free panel: %s gave no usable answer (%s)", entry["label"], why)
                with lock:
                    if closed.is_set():
                        return no_answer(entry)
                    if reserves:
                        entry = reserves.pop(0)
                        continue
                if not why.endswith("429") or closed.wait(BUSY_PAUSE_S):
                    return no_answer(entry)

    # Not a `with` block: that would wait for the slow ones. A socket timeout alone
    # is not a limit either, because a provider can drip keep-alive bytes for minutes.
    pool = ThreadPoolExecutor(max_workers=n)
    futures = [pool.submit(fill, i) for i in range(n)]
    done, late = wait(futures, timeout=deadline)
    closed.set()
    pool.shutdown(wait=False)
    if late:
        log.warning("free panel: stopped waiting for %d model(s)", len(late))
    return [f.result() if f in done else no_answer(asking[i]) for i, f in enumerate(futures)]


# ── fingerprints ──────────────────────────────────────────────────────────────

def fingerprint(salt: str, *parts: str) -> str:
    """SHA-256 over the salt and the parts, as a JSON list so parts cannot run together."""
    return hashlib.sha256(json.dumps([salt, *parts], ensure_ascii=False).encode("utf-8")).hexdigest()


# ── the round ─────────────────────────────────────────────────────────────────

def start(claim: str, user_answer: str, user_verdict: str, sources_raw: str, job: dict) -> None:
    """Seal the visitor's answer, ask the panel, commit every verdict blind."""
    urls = validator_urls()
    n = len(urls)
    sources = local_mode.split_sources(sources_raw)
    salt = secrets.token_hex(16)
    answer_fp = fingerprint(salt, user_verdict, user_answer)
    study_fp = fingerprint(salt, claim, answer_fp, local_mode.sources_digest(sources))
    metrics = [{"metric_name": "sealed_answer_sha256", "produced_value": answer_fp,
                "expected_value": "see_receipt", "within_tolerance": True}]

    ext = _node_post(f"{RESEARCHER_URL}/lock-result",
                     {"data_hash_hex": study_fp, "metrics": metrics})["external_hash_b64"]
    job.update(external_hash_b64=ext, metrics=metrics, phase="asking", _salt=salt,
               models_asked=n, models_answered=0,
               sources=[{"index": s["index"], "sha256": s["sha256"]} for s in sources])

    counted = threading.Lock()

    def add_one(key):
        with counted:
            job[key] = job.get(key, 0) + 1

    asked = ask_panel(claim, sources, n, on_answer=lambda: add_one("models_answered"))
    verdicts = [v for v in asked if v["outcome"] != "UnableToAssess"]
    k = len(verdicts)
    job.update(models_answered=k, _silent=[v["model"] for v in asked if v["outcome"] == "UnableToAssess"])
    if k < min(MIN_ANSWERS, n):
        raise RuntimeError("Too few of the free AI models answered just now. They are shared with "
                           "many other people and are often busy. Please try again later.")
    urls = urls[:k]
    job["phase"] = "committing"
    discipline = {"type": "Other",
                  "content": f"Claim check (web demo): {k} of {n} AI models asked gave an answer"}

    _node_post(f"{RESEARCHER_URL}/submit-request", {
        "external_hash_b64": ext, "discipline": discipline, "num_validators_required": k})

    def commit(url, v):
        _wait_until_seen(url, "request", 1, ext, old_pause=30)
        _node_post(f"{url}/commit", {
            "external_hash_b64": ext,
            "discipline": discipline,
            "metrics": [{"metric_name": "claim_assessment", "produced_value": v["outcome"],
                         "expected_value": "independent_verdict", "within_tolerance": True}],
            "verdict": {"outcome": v["outcome"], "confidence": v["confidence"], "model": v["model"],
                        "reasoning": "Written reasons are kept off the public record. sha256: "
                                     + fingerprint(salt, v["reasoning"])},
        })
        add_one("validators_committed")

    # The validator that completes the set opens the reveal phase, and checks only
    # once whether it is the last. So all but one can go in together; the last must
    # see every other commitment first, or the round is stuck for good.
    with ThreadPoolExecutor(max_workers=AT_ONCE) as pool:
        list(pool.map(commit, urls[:-1], verdicts[:-1]))
    _wait_until_seen(urls[-1], "commitments", k - 1, ext, old_pause=30)
    commit(urls[-1], verdicts[-1])
    job["verdicts"] = verdicts
    job["_reveal_by"] = time.time() + REVEAL_WINDOW_S
    job["phase"] = "awaiting_reveal"


def headline(outcomes: list, user_outcome: str) -> str:
    (top, count), *rest = Counter(outcomes).most_common()
    if rest and rest[0][1] == count:
        return "No single verdict: the AIs that answered were split"
    who = f"all {count} AIs that answered" if not rest else f"{count} of the {len(outcomes)} AIs that answered"
    match = "the same as your sealed answer" if top == user_outcome else "different from your sealed answer"
    return f"{PLAIN[top]}, say {who} ({match})"


def finish(claim: str, user_answer: str, user_verdict: str, job: dict) -> None:
    ext, verdicts = job["external_hash_b64"], job["verdicts"]
    urls = validator_urls()[:len(verdicts)]
    job["phase"] = "revealing"
    phase_url = f"{RESEARCHER_URL}/phase?hash={urllib.parse.quote(ext)}"
    for _ in range(240):
        if _node_get(phase_url).get("phase") == "RevealOpen":
            break
        time.sleep(1)
    else:
        raise RuntimeError("The reveal phase did not open after 4 minutes")

    _node_post(f"{RESEARCHER_URL}/reveal", {"external_hash_b64": ext, "metrics": job["metrics"]})
    with ThreadPoolExecutor(max_workers=AT_ONCE) as pool:
        list(pool.map(lambda u: _node_post(f"{u}/reveal", {"external_hash_b64": ext}), urls))
    _wait_until_seen(urls[0], "attestations", len(urls), ext, old_pause=30)
    record = _node_post(f"{urls[0]}/create-harmony-record", {"external_hash_b64": ext})
    if not record.get("harmony_record_hash"):
        raise RuntimeError("HarmonyRecord was not written to the DHT")

    outcomes = [v["outcome"] for v in verdicts]
    job["result"] = {
        "harmony_record_hash": record["harmony_record_hash"],
        "external_hash_b64":   ext,
        "outcome":             derive_majority_outcome(outcomes),
        "agreement_level":     derive_agreement_level(outcomes),
        "headline":            headline(outcomes, USER_VERDICTS[user_verdict]),
        "comparison_summary":  "",
        "researcher_answer":   f"{PLAIN[USER_VERDICTS[user_verdict]]}. {user_answer}",
        "validator_count":     len(verdicts),
        "models_asked":        job["models_asked"],
        "models_silent":       [m.replace(" (no answer)", "") for m in job["_silent"]],
        "record_url":          f"{RESEARCHER_URL}/record?hash={urllib.parse.quote(ext)}",
        "sources":             job["sources"],
        "validator_verdicts":  [{"validator": i + 1, **v, "outcome": PLAIN[v["outcome"]]}
                                for i, v in enumerate(verdicts)],
        "receipt": {
            "about": "Keep this. The public record holds only fingerprints; this is what they stand for. "
                     "fingerprint = SHA-256 of the JSON list [salt, part, part, ...] in UTF-8.",
            "record_url": f"{RESEARCHER_URL}/record?hash={urllib.parse.quote(ext)}",
            "salt": job["_salt"], "claim": claim, "your_verdict": user_verdict,
            "your_answer": user_answer,
            "sealed_answer_sha256": job["metrics"][0]["produced_value"],
            "source_sha256": [s["sha256"] for s in job["sources"]],
            "reasons": [{"validator": i + 1, "model": v["model"], "reasoning": v["reasoning"]}
                        for i, v in enumerate(verdicts)],
        },
    }
    job["status"] = "done"
    job["phase"] = "done"
