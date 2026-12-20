#!/usr/bin/env python3
"""
Statement-review round — puts AI reviews of a Lean statement through ValiChord
==============================================================================
Feeds independent reviews of ONE formalised mathematical statement ("does this
Lean statement say what its prose says?") through the EXISTING decentralised
commit-reveal round. It does not reimplement the protocol: it builds the
researcher metrics and the validator verdicts and hands them to
`ai_validator.run_decentralised_protocol(data_hash, metrics, verdicts, discipline)`,
exactly as `pep_master_round.py` does for hardware readings.

What the round means
--------------------
  * The "researcher" claim is: this Lean statement faithfully formalises its
    informal statement.
  * Each validator is one independent review of that claim, sealed before any
    other review is seen.
  * "Reproduced" therefore means "this reviewer reached the same conclusion as
    the claimant" (faithful). It does NOT mean the theorem is true, and it does
    NOT mean the reviewer is right.

Review formats accepted (one JSON file per reviewer)
----------------------------------------------------
  * Palomar statement-alignment output: {"outcome": "neutral"|"warning"|"failure", ...}
      neutral (or pass/success) -> Reproduced
      warning                   -> PartiallyReproduced
      failure                   -> FailedToReproduce
  * Adversarial audit output: {"defects": [{"severity": "material"|"minor", ...}], ...}
      no defects                -> Reproduced
      only minor defects        -> PartiallyReproduced
      any material defect       -> FailedToReproduce
  * Anything else, or a file that does not parse -> UnableToAssess.

Boundary rules (docs/PROTOCOL_INTEGRATION_BOUNDARY.md)
-----------------------------------------------------
  * No integrity-zome change, no new entry or link type: this only calls the
    existing node APIs.                                               (§3.1, §3.2)
  * Digests only on the public DHT: the researcher metrics carry SHA-256
    digests of the statement reference and the Lean source; each validator's
    reasoning string is a fixed sentence plus that review's digest (published
    only for non-Reproduced outcomes, since Reproduced carries no content). The
    Lean text, the prose and the reviews' own words stay off the DHT; a local
    manifest maps the digests back to them.                              (§3.3)
  * Every crossing value is ASSERTED: the reviews are claims by the reviewers,
    the statement reference is a claim by whoever runs the round. Nothing here
    is observed evidence, and no protocol layer checks a review's content. (§3.4)

Usage
-----
    python3 demo/statement_review_round.py --round demo/statement_review/selfridge_prefix.json --dry-run
    python3 demo/statement_review_round.py --round demo/statement_review/selfridge_prefix.json
"""
from __future__ import annotations  # the Oracle server runs Python 3.9

import argparse
import hashlib
import json
import uuid
from pathlib import Path

DEMO_DIR = Path(__file__).parent

DISCIPLINE = {"type": "Other", "content": "Formal Mathematics (statement alignment)"}

DISCLAIMER = (
    "A Reproduced outcome means the reviewers agreed the Lean statement says what "
    "its prose says. It is not a proof that the theorem is true, and agreement "
    "between AI reviewers is not evidence that they are right."
)

_PALOMAR_MAP = {
    "neutral": "Reproduced",
    "pass": "Reproduced",
    "success": "Reproduced",
    "warning": "PartiallyReproduced",
    "failure": "FailedToReproduce",
}


# ── Pure logic (unit-tested in test_statement_review_round.py) ────────────────

def sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def canonical_json_bytes(obj) -> bytes:
    """Stable bytes for hashing a review: sorted keys, no whitespace, UTF-8."""
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def classify_review(review) -> str:
    """Map one review object to a ValiChord outcome. Never raises."""
    if not isinstance(review, dict):
        return "UnableToAssess"
    if "defects" in review:
        defects = review.get("defects")
        if not isinstance(defects, list):
            return "UnableToAssess"
        severities = [str(d.get("severity", "")).lower() for d in defects if isinstance(d, dict)]
        if len(severities) != len(defects):
            return "UnableToAssess"
        if any(s == "material" for s in severities):
            return "FailedToReproduce"
        if severities:  # only minor (or unlabelled) defects
            return "PartiallyReproduced"
        return "Reproduced"
    outcome = review.get("outcome")
    if isinstance(outcome, str):
        return _PALOMAR_MAP.get(outcome.strip().lower(), "UnableToAssess")
    return "UnableToAssess"


def build_verdict(review, review_digest: str, label: str) -> dict:
    """One validator verdict. The reasoning string is deliberately content-free
    (a label, the outcome and the review digest) so the reviewer's own words,
    which quote the Lean and the prose, never reach the public DHT."""
    outcome = classify_review(review)
    # Neither review format states the reviewer's confidence in its verdict, so
    # none is invented: Medium for a real verdict, Low when it could not be read.
    confidence = "Low" if outcome == "UnableToAssess" else "Medium"
    reasoning = f"{label}: statement-alignment review -> {outcome}; review sha256 {review_digest}"
    return {"outcome": outcome, "confidence": confidence, "reasoning": reasoning}


def build_researcher_metrics(statement_ref_digest: str, lean_digest: str) -> list:
    """The claimant's committed 'result': the statement is faithful, plus the
    digests that pin exactly which statement this round is about. It must not
    mention the reviews: the claimant commits before any review is revealed.
    String-valued MetricResult dicts, as the node scripts expect."""
    metrics = [
        {"metric_name": "statement_alignment", "produced_value": "faithful",
         "expected_value": "faithful", "within_tolerance": True},
        {"metric_name": "statement_ref_sha256", "produced_value": statement_ref_digest,
         "expected_value": statement_ref_digest, "within_tolerance": True},
        {"metric_name": "lean_source_sha256", "produced_value": lean_digest,
         "expected_value": lean_digest, "within_tolerance": True},
    ]
    return metrics


def statement_ref_string(stmt: dict) -> str:
    """'repo@commit:path#declaration' — the human-readable reference, hashed for the DHT."""
    return f"{stmt['repo']}@{stmt['commit']}:{stmt['path']}#{stmt['declaration']}"


def build_round_inputs(round_spec: dict):
    """From a round spec, build (metrics, verdicts, discipline, manifest).
    The manifest is the local, off-DHT record that maps every digest back to
    what it stands for."""
    stmt = round_spec["statement"]
    ref = statement_ref_string(stmt)
    ref_digest = sha256_hex(ref.encode("utf-8"))
    lean_digest = stmt["lean_sha256"].lower()
    if len(lean_digest) != 64 or any(c not in "0123456789abcdef" for c in lean_digest):
        raise ValueError("statement.lean_sha256 must be a 64-character hex SHA-256 digest")

    verdicts, digests, labels = [], [], []
    for i, entry in enumerate(round_spec["reviews"], 1):
        review = entry.get("review")
        label = entry.get("label") or f"reviewer {i}"
        digest = sha256_hex(canonical_json_bytes(review))
        verdicts.append(build_verdict(review, digest, label))
        digests.append(digest)
        labels.append(label)

    metrics = build_researcher_metrics(ref_digest, lean_digest)
    manifest = {
        "statement_ref": ref,
        "statement_ref_sha256": ref_digest,
        "lean_source_sha256": lean_digest,
        "reviews": [{"label": l, "sha256": d, "outcome": v["outcome"]}
                    for l, d, v in zip(labels, digests, verdicts)],
        "discipline": DISCIPLINE,
        "note": DISCLAIMER,
    }
    return metrics, verdicts, DISCIPLINE, manifest


def require_matching_review_count(n_reviews: int, n_validators: int) -> None:
    """One review per validator node, or the commit loop zip-truncates silently
    (too few commits stall the phase gate; too many drop reviews)."""
    if n_reviews != n_validators:
        raise ValueError(
            f"round has {n_reviews} reviews but the stack drives {n_validators} validators; "
            f"they must match."
        )


def load_round(path) -> dict:
    return json.loads(Path(path).read_text(encoding="utf-8"))


# ── Orchestration ─────────────────────────────────────────────────────────────

def run(round_path: str, dry_run: bool = False, manifest_out: str | None = None) -> dict:
    round_path = Path(round_path)
    spec = load_round(round_path)
    metrics, verdicts, discipline, manifest = build_round_inputs(spec)

    print("=" * 64)
    print("  ValiChord: statement-alignment round")
    print("=" * 64)
    print(f"  Statement: {manifest['statement_ref']}")
    print(f"  Reviews:   {len(verdicts)}")
    for r in manifest["reviews"]:
        print(f"    - {r['label']}: {r['outcome']}  (sha256 {r['sha256'][:16]}...)")
    print()
    print(f"  {DISCLAIMER}")
    print()

    out = Path(manifest_out) if manifest_out else round_path.with_suffix(".manifest.json")
    out.write_text(json.dumps(manifest, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"  Local manifest (off-DHT, maps digests back to sources): {out}")

    if dry_run:
        print()
        print("  DRY RUN: nothing sent. These would be committed:")
        print("  Researcher metrics:")
        for m in metrics:
            print(f"    {m['metric_name']} = {m['produced_value']}")
        print("  Validator verdicts:")
        for v in verdicts:
            print(f"    {v['outcome']} ({v['confidence']}): {v['reasoning']}")
        return {"dry_run": True, "metrics": metrics, "verdicts": verdicts, "manifest": manifest}

    # Imported lazily so the pure logic and --dry-run need no protocol stack.
    import ai_validator

    require_matching_review_count(len(verdicts), len(ai_validator.VALIDATOR_URLS))
    data_hash = sha256_hex(canonical_json_bytes(manifest) + uuid.uuid4().bytes)
    result = ai_validator.run_decentralised_protocol(data_hash, metrics, verdicts, discipline=discipline)

    print()
    print("=" * 64)
    print("  PERMANENT RECORD (HarmonyRecord on the public DHT)")
    print("=" * 64)
    print(f"  Outcome:        {result.get('outcome_type')}")
    print(f"  AgreementLevel: {result.get('agreement_level')}")
    print(f"  HarmonyRecord:  {result.get('harmony_record_hash')}")
    if result.get("record_url"):
        print(f"  Record URL:     {result['record_url']}")
    print()
    print("  Note: the published agreement level comes from the protocol's own")
    print("  grading rule (shared_types). Known issue: that rule is still due its")
    print("  batched fix (e.g. unanimous FailedToReproduce reads as UnableToAssess).")
    manifest["harmony_record_hash"] = result.get("harmony_record_hash")
    manifest["record_url"] = result.get("record_url")
    out.write_text(json.dumps(manifest, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    return result


def main():
    p = argparse.ArgumentParser(description="Run a statement-alignment round through ValiChord.")
    p.add_argument("--round", required=True, help="Round spec JSON (statement + one review per validator).")
    p.add_argument("--dry-run", action="store_true", help="Build and print the round; contact no node.")
    p.add_argument("--manifest-out", help="Where to write the local manifest (default: next to the round file).")
    a = p.parse_args()
    run(a.round, dry_run=a.dry_run, manifest_out=a.manifest_out)


if __name__ == "__main__":
    main()
