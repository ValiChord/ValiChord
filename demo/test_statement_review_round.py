"""Tests for the pure logic in statement_review_round.py.

They do not touch Holochain: the commit-reveal round itself is exercised by the
live demo stack, as for pep_master_round.py.
"""
import json
from pathlib import Path

import pytest

from statement_review_round import (
    DISCIPLINE,
    build_researcher_metrics,
    build_round_inputs,
    build_verdict,
    canonical_json_bytes,
    classify_review,
    require_matching_review_count,
    sha256_hex,
    statement_ref_string,
)

DEMO_DIR = Path(__file__).parent
EXAMPLE = DEMO_DIR / "statement_review" / "selfridge_prefix.json"


# ── classify_review: Palomar format ───────────────────────────────────────────

@pytest.mark.parametrize("outcome,expected", [
    ("neutral", "Reproduced"),
    ("pass", "Reproduced"),
    ("success", "Reproduced"),
    ("Neutral", "Reproduced"),
    ("warning", "PartiallyReproduced"),
    ("failure", "FailedToReproduce"),
])
def test_palomar_outcomes_map(outcome, expected):
    assert classify_review({"outcome": outcome}) == expected


@pytest.mark.parametrize("review", [
    {"outcome": "maybe"},
    {"outcome": None},
    {"outcome": 3},
    {},
    None,
    "neutral",
    [],
])
def test_unreadable_reviews_are_unable_to_assess(review):
    # An unreadable review must never be counted as agreement.
    assert classify_review(review) == "UnableToAssess"


# ── classify_review: adversarial format ───────────────────────────────────────

def test_no_defects_is_reproduced():
    assert classify_review({"defects": []}) == "Reproduced"


def test_only_minor_defects_is_partial():
    assert classify_review({"defects": [{"severity": "minor"}]}) == "PartiallyReproduced"


def test_any_material_defect_fails():
    review = {"defects": [{"severity": "minor"}, {"severity": "Material"}]}
    assert classify_review(review) == "FailedToReproduce"


def test_malformed_defects_are_unable_to_assess():
    assert classify_review({"defects": "none"}) == "UnableToAssess"
    assert classify_review({"defects": ["material"]}) == "UnableToAssess"


# ── verdicts and metrics ──────────────────────────────────────────────────────

def test_verdict_reasoning_carries_no_review_text():
    review = {"outcome": "failure", "summary": "SECRET PROSE x.Coprime x"}
    digest = sha256_hex(canonical_json_bytes(review))
    v = build_verdict(review, digest, "r1")
    assert v["outcome"] == "FailedToReproduce"
    assert "SECRET" not in v["reasoning"] and "Coprime" not in v["reasoning"]
    assert digest in v["reasoning"]


def test_confidence_is_not_invented():
    assert build_verdict({"outcome": "neutral"}, "0" * 64, "r")["confidence"] == "Medium"
    assert build_verdict({"outcome": "?"}, "0" * 64, "r")["confidence"] == "Low"


def test_researcher_metrics_are_digests_and_claim_only():
    m = build_researcher_metrics("a" * 64, "b" * 64)
    names = [x["metric_name"] for x in m]
    assert names == ["statement_alignment", "statement_ref_sha256", "lean_source_sha256"]
    assert all(x["produced_value"] == x["expected_value"] for x in m)
    assert all(isinstance(x["produced_value"], str) for x in m)


def test_review_digest_is_key_order_independent():
    assert canonical_json_bytes({"a": 1, "b": 2}) == canonical_json_bytes({"b": 2, "a": 1})


# ── whole round ───────────────────────────────────────────────────────────────

def test_example_round_builds():
    spec = json.loads(EXAMPLE.read_text(encoding="utf-8"))
    metrics, verdicts, discipline, manifest = build_round_inputs(spec)
    assert discipline == DISCIPLINE
    assert [v["outcome"] for v in verdicts] == ["Reproduced", "Reproduced", "PartiallyReproduced"]
    assert manifest["statement_ref"] == statement_ref_string(spec["statement"])
    assert manifest["statement_ref_sha256"] == sha256_hex(manifest["statement_ref"].encode("utf-8"))
    # Nothing from the reviews' own words may appear in what gets committed.
    committed = json.dumps([metrics, verdicts])
    assert "degenerate" not in committed and "docstring" not in committed


def test_bad_lean_digest_rejected():
    spec = json.loads(EXAMPLE.read_text(encoding="utf-8"))
    spec["statement"]["lean_sha256"] = "not-a-digest"
    with pytest.raises(ValueError):
        build_round_inputs(spec)


def test_review_count_must_match_validators():
    require_matching_review_count(3, 3)
    with pytest.raises(ValueError):
        require_matching_review_count(2, 3)
