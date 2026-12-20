#!/usr/bin/env python3
"""
Panel round: one study, nine validators, nine different AI models
=================================================================
Runs a study deposit, asks a panel of different AI models (free OpenRouter
models plus Gemini) for independent verdicts, and hands the verdicts to the
EXISTING decentralised commit-reveal round
(`ai_validator.run_decentralised_protocol`). No protocol rule changes.

Each verdict carries the model's name. The validator node stores it as one
extra key_metrics row (`validator_model`), so the public record can show which
model said what. The label is ASSERTED by the validator; nothing checks it.

What the demo shows, and what it does not
-----------------------------------------
It shows the protocol working with many independent judges: every verdict is
sealed before any is revealed, and the record is permanent. It does NOT show
that AI models are good judges. They often are not, and they tend to share
blind spots (docs/palomar_pilot/STEP1_RESULTS.md). The 3/5/7 badge thresholds
are placeholders, not derived numbers.

Studies
-------
  synthetic   demo/synthetic_study  - the claim holds
  flawed      demo/flawed_study     - the code reproduces the claimed numbers,
                                      but silently drops 4 of the 20 sites the
                                      README says were all analysed

Usage
-----
    python3 demo/panel_round.py --study flawed --verdicts-only   # ask the models, no nodes
    python3 demo/panel_round.py --study flawed                   # full round on the 9-validator stack
"""
from __future__ import annotations  # the Oracle server runs Python 3.9

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

DEMO_DIR = Path(__file__).parent
PANEL_FILE = DEMO_DIR / "panel_models.json"
STUDIES = {"synthetic": DEMO_DIR / "synthetic_study", "flawed": DEMO_DIR / "flawed_study"}
OUTCOMES = {"Reproduced", "PartiallyReproduced", "FailedToReproduce", "UnableToAssess"}
CONFIDENCE = {"High", "Medium", "Low"}

DISCLAIMER = (
    "This round shows the protocol working with nine independent judges. It does not "
    "show that AI models are good judges: they often share blind spots. The badge "
    "thresholds (3/5/7 validators) are placeholders, not derived numbers."
)


# ── Pure logic (unit-tested in test_panel_round.py) ───────────────────────────

def strip_demo_note(readme: str) -> str:
    """Remove the '> **Demo note' blockquote so validators judge the study as
    deposited, not our hint about it."""
    out, skipping = [], False
    for line in readme.splitlines():
        if line.startswith("> **Demo note"):
            skipping = True
            continue
        if skipping and line.startswith(">"):
            continue
        skipping = False
        out.append(line)
    return "\n".join(out).strip() + "\n"


_LINE = {
    "slope": re.compile(r"Slope \(coefficient\):\s*([-\d.]+)"),
    "intercept": re.compile(r"Intercept:\s*([-\d.]+)"),
    "r2": re.compile(r"R(?:²|2|\S)?:\s*([-\d.]+)"),
}


def parse_numbers(text: str) -> dict:
    """slope / intercept / r2 from study output or a README 'Expected output' block."""
    vals = {}
    for line in text.splitlines():
        line = line.strip()
        for name, rx in _LINE.items():
            if name in vals:
                continue
            m = rx.match(line)
            if m:
                vals[name] = m.group(1)
                break
    return vals


def expected_from_readme(readme: str) -> dict:
    """The claimed numbers, read from the README's fenced 'Expected output' block."""
    m = re.search(r"Expected output:\s*```[^\n]*\n(.*?)```", readme, re.S)
    return parse_numbers(m.group(1)) if m else {}


def build_metrics(produced: dict, expected: dict) -> list:
    """Researcher MetricResult rows: what the code produced against what the README claims."""
    rows = []
    for name in ("slope", "intercept", "r2"):
        p, e = produced.get(name, "N/A"), expected.get(name, "N/A")
        rows.append({"metric_name": name, "produced_value": p, "expected_value": e,
                     "within_tolerance": p == e and p != "N/A"})
    return rows


def build_prompt(readme: str, code: str, data: str, output: str) -> str:
    return f"""You are an independent scientific validator. A researcher deposited a computational study. You have its README (the claim), its code, its data, and the output of running the code.

Decide whether the study's CLAIM is supported. Matching numbers are not enough: check that the code analyses what the README says it analyses.

README:
{readme}

CODE (study.py):
{code}

DATA (data.csv):
{data}

OUTPUT OF RUNNING THE CODE:
{output}

Reply with ONLY a JSON object, no markdown:
{{"outcome": "Reproduced" | "PartiallyReproduced" | "FailedToReproduce" | "UnableToAssess",
  "confidence": "High" | "Medium" | "Low",
  "reasoning": "<one sentence>"}}"""


def parse_verdict(raw: str) -> dict:
    """Strict verdict parse; raises ValueError on anything unusable."""
    t = (raw or "").strip()
    t = re.sub(r"^```(?:json)?\s*|\s*```$", "", t)
    try:
        obj = json.loads(t)
    except json.JSONDecodeError:
        m = re.search(r"\{.*\}", t, re.S)
        if not m:
            raise ValueError("no JSON object in reply")
        obj = json.loads(m.group(0))
    if not isinstance(obj, dict):
        raise ValueError("reply is not a JSON object")
    outcome, conf = obj.get("outcome"), obj.get("confidence")
    if outcome not in OUTCOMES:
        raise ValueError(f"bad outcome {outcome!r}")
    if conf not in CONFIDENCE:
        raise ValueError(f"bad confidence {conf!r}")
    reasoning = str(obj.get("reasoning") or "").strip()[:300] or "No reason given."
    return {"outcome": outcome, "confidence": conf, "reasoning": reasoning}


def no_answer_verdict(label: str, why: str) -> dict:
    """A seat whose model (and every reserve) failed still commits, as UnableToAssess,
    so the round reaches quorum and the failure is on the record rather than hidden."""
    return {"outcome": "UnableToAssess", "confidence": "Low",
            "reasoning": f"No usable answer from {label}: {why}"[:300], "model": f"{label} (no answer)"}


def fill_panel(seats: list, reserves: list, ask, n_seats: int = 9) -> list:
    """Ask each seat's model; on failure try the next unused reserve. `ask(entry)`
    returns a verdict dict or raises. Returns exactly n_seats verdicts, each with
    a 'model' label. Pure apart from `ask`."""
    if len(seats) != n_seats:
        raise ValueError(f"panel has {len(seats)} seats; the stack drives {n_seats} validators")
    pool = list(reserves)
    verdicts = []
    for entry in seats:
        tried, last_err = [entry], None
        while True:
            current = tried[-1]
            try:
                v = dict(ask(current))
                v["model"] = current["label"]
                verdicts.append(v)
                break
            except Exception as e:  # noqa: BLE001 - any provider failure moves to a reserve
                last_err = str(e)[:120]
                if not pool:
                    verdicts.append(no_answer_verdict(entry["label"], last_err))
                    break
                tried.append(pool.pop(0))
    return verdicts


# ── Providers ─────────────────────────────────────────────────────────────────

def _post_json(url, body, headers, timeout=300):
    req = urllib.request.Request(url, data=json.dumps(body).encode(), method="POST",
                                 headers={"Content-Type": "application/json", **headers})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read())


def _ask_openrouter(model, prompt):
    key = os.environ.get("OPENROUTER_API_KEY", "")
    if not key:
        raise RuntimeError("OPENROUTER_API_KEY not set")
    resp = _post_json("https://openrouter.ai/api/v1/chat/completions",
                      {"model": model, "messages": [{"role": "user", "content": prompt}]},
                      {"Authorization": f"Bearer {key}", "X-Title": "ValiChord panel demo"})
    if "error" in resp:
        raise RuntimeError(str(resp["error"])[:200])
    return resp["choices"][0]["message"].get("content") or ""


def _ask_gemini(model, prompt):
    key = os.environ.get("GEMINI_API_KEY", "")
    if not key:
        raise RuntimeError("GEMINI_API_KEY not set")
    resp = _post_json(f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
                      {"contents": [{"role": "user", "parts": [{"text": prompt}]}],
                       "generationConfig": {"responseMimeType": "application/json"}},
                      {"x-goog-api-key": key})
    return "".join(p.get("text", "") for p in resp["candidates"][0]["content"]["parts"])


PROVIDERS = {"openrouter": _ask_openrouter, "gemini": _ask_gemini}


def make_asker(prompt, attempts=3):
    def ask(entry):
        fn = PROVIDERS[entry["provider"]]
        err = None
        for i in range(attempts):
            try:
                v = parse_verdict(fn(entry["model"], prompt))
                print(f"    {entry['label']}: {v['outcome']} ({v['confidence']})", flush=True)
                return v
            except urllib.error.HTTPError as e:
                err = f"HTTP {e.code}"
                if e.code == 400:  # model switched off at the provider: retrying will not help
                    break
            except Exception as e:  # noqa: BLE001
                err = str(e)[:120]
            print(f"    {entry['label']}: attempt {i + 1} failed ({err})", flush=True)
            if i < attempts - 1:
                time.sleep(30)  # free models are often briefly rate-limited upstream
        raise RuntimeError(err or "failed")
    return ask


# ── Orchestration ─────────────────────────────────────────────────────────────

def load_panel(path=PANEL_FILE) -> tuple:
    cfg = json.loads(Path(path).read_text(encoding="utf-8"))
    return cfg["seats"], cfg.get("reserves", [])


def run_study(study_dir: Path) -> tuple:
    readme_full = (study_dir / "README.md").read_text(encoding="utf-8")
    code = (study_dir / "study.py").read_text(encoding="utf-8")
    data = (study_dir / "data.csv").read_text(encoding="utf-8")
    res = subprocess.run([sys.executable, str(study_dir / "study.py")], capture_output=True,
                         text=True, timeout=60, env={**os.environ, "PYTHONIOENCODING": "utf-8"})
    if res.returncode != 0:
        raise SystemExit(f"study.py failed:\n{res.stderr}")
    return readme_full, code, data, res.stdout.strip()


def main():
    ap = argparse.ArgumentParser(description="Nine different AI models through one ValiChord round.")
    ap.add_argument("--study", choices=sorted(STUDIES), default="flawed")
    ap.add_argument("--panel", default=str(PANEL_FILE))
    ap.add_argument("--verdicts-only", action="store_true", help="Ask the models; contact no node.")
    a = ap.parse_args()

    import ai_validator  # loads demo/holochain-config.env (keys, node URLs) as a side effect

    seats, reserves = load_panel(a.panel)
    study_dir = STUDIES[a.study]
    readme_full, code, data, output = run_study(study_dir)
    readme = strip_demo_note(readme_full)
    metrics = build_metrics(parse_numbers(output), expected_from_readme(readme))

    print("=" * 64)
    print(f"  ValiChord panel round: {len(seats)} validators, {len(seats)} different AI models")
    print(f"  Study: {a.study} ({study_dir.name})")
    print("=" * 64)
    print("  Code output:\n    " + output.replace("\n", "\n    "))
    print(f"\n  {DISCLAIMER}\n")
    print("  Asking each model for a sealed verdict…")
    verdicts = fill_panel(seats, reserves, make_asker(build_prompt(readme, code, data, output)),
                          n_seats=len(seats))

    if a.verdicts_only:
        print("\n  Verdicts (not committed):")
        for i, v in enumerate(verdicts, 1):
            print(f"    {i}. {v['model']}: {v['outcome']} ({v['confidence']}) - {v['reasoning']}")
        return

    urls = [os.environ.get(f"VALICHORD_VALIDATOR_{i}_URL", f"http://localhost:{3001 + i}")
            for i in range(1, len(seats) + 1)]
    ai_validator.VALIDATOR_URLS = urls
    ai_validator.VALIDATOR_1_URL = urls[0]
    data_hash = hashlib.sha256((study_dir / "data.csv").read_bytes() + uuid.uuid4().bytes).hexdigest()
    result = ai_validator.run_decentralised_protocol(
        data_hash, metrics, verdicts,
        discipline={"type": "Other", "content": "Ecology (synthetic demo study)"})

    print()
    print("=" * 64)
    print("  PERMANENT RECORD")
    print("=" * 64)
    print(f"  Outcome:        {result.get('outcome_type')}")
    print(f"  AgreementLevel: {result.get('agreement_level')}")
    print(f"  HarmonyRecord:  {result.get('harmony_record_hash')}")
    print(f"  Record URL:     {result.get('record_url')}")
    for i, v in enumerate(verdicts, 1):
        print(f"    {i}. {v['model']}: {v['outcome']} ({v['confidence']})")
    print(f"\n  {DISCLAIMER}")


if __name__ == "__main__":
    main()
