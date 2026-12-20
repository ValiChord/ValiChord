"""Tests for the pure logic in panel_round.py. No network, no Holochain."""
import json
import subprocess
import sys
from pathlib import Path

import pytest

from panel_round import (
    STUDIES,
    build_metrics,
    expected_from_readme,
    fill_panel,
    load_panel,
    no_answer_verdict,
    parse_numbers,
    parse_verdict,
    strip_demo_note,
)

DEMO_DIR = Path(__file__).parent


# ── verdict parsing ───────────────────────────────────────────────────────────

def test_parse_verdict_plain_and_fenced():
    raw = '{"outcome": "FailedToReproduce", "confidence": "High", "reasoning": "drops 4 sites"}'
    assert parse_verdict(raw)["outcome"] == "FailedToReproduce"
    assert parse_verdict("```json\n" + raw + "\n```")["confidence"] == "High"
    assert parse_verdict("Sure! " + raw + " Hope that helps.")["reasoning"] == "drops 4 sites"


@pytest.mark.parametrize("raw", [
    "", "no json here", "[1, 2]",
    '{"outcome": "Correct", "confidence": "High"}',
    '{"outcome": "Reproduced", "confidence": "Very"}',
])
def test_parse_verdict_rejects_unusable(raw):
    with pytest.raises(ValueError):
        parse_verdict(raw)


def test_reasoning_is_capped():
    raw = json.dumps({"outcome": "Reproduced", "confidence": "Low", "reasoning": "x" * 1000})
    assert len(parse_verdict(raw)["reasoning"]) == 300


# ── panel filling ─────────────────────────────────────────────────────────────

def _seat(label):
    return {"label": label, "provider": "openrouter", "model": label}


def test_fill_panel_labels_every_verdict():
    seats = [_seat(f"m{i}") for i in range(3)]
    out = fill_panel(seats, [], lambda e: {"outcome": "Reproduced", "confidence": "High", "reasoning": "ok"}, n_seats=3)
    assert [v["model"] for v in out] == ["m0", "m1", "m2"]


def test_failed_seat_uses_next_reserve():
    def ask(e):
        if e["label"] == "bad":
            raise RuntimeError("503")
        return {"outcome": "Reproduced", "confidence": "High", "reasoning": "ok"}
    out = fill_panel([_seat("a"), _seat("bad"), _seat("c")], [_seat("r1"), _seat("r2")], ask, n_seats=3)
    assert [v["model"] for v in out] == ["a", "r1", "c"]


def test_exhausted_reserves_commit_unable_to_assess():
    def ask(e):
        raise RuntimeError("down")
    out = fill_panel([_seat("a")], [_seat("r1")], ask, n_seats=1)
    assert out[0]["outcome"] == "UnableToAssess"
    assert out[0]["model"] == "a (no answer)"


def test_a_reserve_is_used_once():
    used = []
    def ask(e):
        used.append(e["label"])
        if e["label"].startswith("bad"):
            raise RuntimeError("x")
        return {"outcome": "Reproduced", "confidence": "High", "reasoning": "ok"}
    out = fill_panel([_seat("bad1"), _seat("bad2")], [_seat("r1")], ask, n_seats=2)
    assert out[0]["model"] == "r1"
    assert out[1]["outcome"] == "UnableToAssess"
    assert used.count("r1") == 1


def test_seat_count_must_match():
    with pytest.raises(ValueError):
        fill_panel([_seat("a")], [], lambda e: {}, n_seats=9)


def test_no_answer_verdict_shape():
    v = no_answer_verdict("m", "HTTP 503")
    assert v["outcome"] == "UnableToAssess" and v["confidence"] == "Low" and "HTTP 503" in v["reasoning"]


# ── studies ───────────────────────────────────────────────────────────────────

def test_demo_note_is_stripped_from_flawed_readme():
    readme = (STUDIES["flawed"] / "README.md").read_text(encoding="utf-8")
    assert "Demo note" in readme
    clean = strip_demo_note(readme)
    assert "Demo note" not in clean and "deliberately flawed" not in clean
    assert "all 20 sampling sites" in clean


def _run(study):
    res = subprocess.run([sys.executable, str(STUDIES[study] / "study.py")], capture_output=True,
                         text=True, encoding="utf-8", env={"PYTHONIOENCODING": "utf-8", "SYSTEMROOT": ""})
    assert res.returncode == 0, res.stderr
    return res.stdout


@pytest.mark.parametrize("study", ["synthetic", "flawed"])
def test_code_output_matches_readme_claim(study):
    # Both studies reproduce their claimed numbers exactly: the flaw is in what
    # the code analyses, not in the numbers it prints.
    readme = strip_demo_note((STUDIES[study] / "README.md").read_text(encoding="utf-8"))
    metrics = build_metrics(parse_numbers(_run(study)), expected_from_readme(readme))
    assert [m["metric_name"] for m in metrics] == ["slope", "intercept", "r2"]
    assert all(m["within_tolerance"] for m in metrics), metrics


def test_flawed_study_really_drops_sites():
    rows = (STUDIES["flawed"] / "data.csv").read_text(encoding="utf-8").strip().splitlines()[1:]
    assert len(rows) == 20
    assert sum(1 for r in rows if r.endswith(",ok")) == 16


def test_missing_numbers_are_not_within_tolerance():
    m = build_metrics({}, {"slope": "1"})
    assert not any(x["within_tolerance"] for x in m)


def test_panel_file_has_nine_seats():
    seats, reserves = load_panel()
    assert len(seats) == 9
    labels = [s["label"] for s in seats + reserves]
    assert len(labels) == len(set(labels))
    assert all(s["provider"] in ("openrouter", "gemini") for s in seats + reserves)
