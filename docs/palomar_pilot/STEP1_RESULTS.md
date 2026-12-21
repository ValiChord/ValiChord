# Palomar pilot, step 1: is one AI reviewer reliable? (20 Dec 2026)

Working notes. **These runs did not use the ValiChord protocol**: each review was an independent
Claude Code subagent that saw no other review, but nothing was committed, sealed or recorded on a
Holochain network. They measure the problem ValiChord is meant to address, not ValiChord itself.

Reviewer: Claude Sonnet (as Claude Code subagents), given Palomar's
own statement-alignment prompt (`PalomarPolicy/prompts/02-statement-alignment.md` at each entry's
`review.policy_commit`) plus the same evidence inputs the rubric lists (policy files, formalization.yaml,
Challenge, README, comparator config, lakefile, toolchain). Not available to us: the mechanical report
and earlier passes' findings. Palomar itself uses `codex:gpt-6.2-sol`, so this tests *a* single AI
reviewer, not theirs.

Entries (registered 2026-12-20, CC0 registry data): PALOMAR-2026-12-20-000010 (Erdős–Obláth),
-000085 (Brass Br(3,4)), -000007 (Erdős 781), -000034 (Erdős 916), -000078 (Erdős 1032 variant).

## Results

| test | runs | outcome |
|---|---|---|
| clean registered entries | 5 (one each) | 5/5 pass, agreeing with Palomar; scores 4,4,4,4,5 |
| planted mistake, Lean only changed (6 kinds) | 6 | 6/6 caught; scores 1-2 |
| planted mistake, every quoted copy of the Lean changed too, only the plain-language maths shows it | 6 | 6/6 caught; scores 1-2 |

Planted mistakes (`plant_key*.json`): k≠4→k≠5; x.Coprime y→x.Coprime x; s.card 3→2; v∉→v∈ support;
5-critical→4-critical; 0<c→0≤c.

## What it shows

- For mistakes that contradict a number or word in the author's own prose, one AI reviewer was
  reliable here (12/12), and explained each correctly. The "re-roll" worry is weak for this class.
- Scores wobble even when the verdict does not (4 vs 5 on passes, 1 vs 2 on failures), matching
  Palomar's own note that the same commit scored 5 then 4.
- Not yet tested: semantic misformalisations, where every text agrees and the error is in the
  mathematics (wrong object, degenerate witness, a theorem for coils stated for snakes). These are
  what formal-conjectures' AI audits actually find (e.g. #6573, #6574, #6575), and where that
  pipeline contradicted itself (#5718 vs #6575).

## Next test (proposed)

Use confirmed real misformalisations as ground truth: formal-conjectures issues labelled `ai-audit`
and closed as completed (162 on 2026-12-20). Take each statement as it was *before* the fix, run the
reviewer several times, and count how often it finds the known error. Mix in the fixed versions as
controls.

## Real misformalisations (formal-conjectures `ai-audit`, fixed by maintainers), 20 Dec 2026

Ground truth = the maintainers' fix PR. Each statement reviewed as it stood *before* the fix (2 runs)
and *after* it (1 run, control). Packets carry random ids; reviewer not told which version.
Files, fix PRs and key: `real_key.json`, runs: `real_runs.csv`.

| case (issue → fix PR) | defect | run 1 | run 2 |
|---|---|---|---|
| OEIS 105751 (#6563 → #6601) | trivially witnessed by a zero term | caught | caught |
| Erdős 147 (#6462 → #6481) | empty graph is a trivial witness | caught | caught |
| Regular primes (#5711 → #5723) | odd Bernoulli indices make it false | caught | caught |
| Erdős 748 (#6473 → #6495) | ℕ division weakens the bound | missed | **warning** |
| Erdős 361 (#6465 → #6487) | Θ-answer trivially satisfiable | missed | **warning** |
| Selfridge (#6573 → #6764) | n = 1 is a trivial witness | missed (saw it) | missed (saw it) |
| Erdős 649 (#6548 → #6636) | p = q allowed, answer trivial | missed (saw it) | missed |
| OEIS 113213 (#5690 → #5750) | fallback 0 makes it vacuous | missed (saw it) | missed (saw it) |
| Snake-in-the-box (#5714/#6574 → #6763) | coil bound applied to snakes | missed | missed |
| Green 25 (#6556 → #7007) | excluded: its docstring admits it is trivial | — | — |

Fixed versions (8): all passed (no false alarms).

Findings:
1. One reviewer caught 3/9 real defects on a single run; 5/9 if either of two runs counts.
2. Re-rolls flip verdicts on real cases: 2/9 went pass → warning (the second time proposing the
   maintainers' actual fix). This is the instability Palomar's spec worries about.
3. 4/9 were missed both times. In 3 of these the reviewer *noticed* the defect and judged it
   non-material: a judgement, not a blind spot, so re-rolling the same model does not help.
   The fourth needs the literature (offline reviewer).
4. So: repeats of one model recover the unstable cases; the stable misses need a *different*
   judge (another model family, or a human). This matches the independence simulation (PR #74):
   copies of one judge are correlated.

Limits: Sonnet via Claude Code, not Palomar's gpt-6.2-sol; 9 cases, 2 runs; formal-conjectures
files are not Palomar submissions (docstrings stand in for README/metadata); whether a Palomar
`warning` blocks registration was not checked.

## Are the fixed versions right? Adversarial audit of the current files (20 Dec 2026)

All 8 fixed files had changed again since their fixes (mostly conventions: `answer(False) ↔ P`
became `¬ P`; Erdős 748's lower bound, regular primes and snake-in-the-box now carry formal proofs,
two via Palomar entries). One Sonnet "try to break it" audit per current file, covering every
theorem in it (~40 statements). Result: no material defect. One docstring nit only: OEIS 105751 says
"p divides a(p) for odd p", but a(3) = 0, so for p = 3 the nonzero witness is a(2) = 3 instead
(checked by exact computation: zeros of a(n) below 200 are n = 0, 3 only; the statement itself holds
for every prime below 60, smallest witnesses computed). Not worth an upstream issue.

## Same reviewer, different question: adversarial prompt on the 4 stable misses (20 Dec 2026)

Pre-fix files renamed X1-X4 (blind). Prompt: "try to break it" (no Palomar policy).

| case | Palomar prompt, 2 runs | adversarial prompt |
|---|---|---|
| Selfridge (n = 1 trivial witness) | missed ×2 (saw it, dismissed) | **found** (high confidence), rated *minor* |
| OEIS 113213 (fallback 0) | missed ×2 (saw it, dismissed) | **found**, rated *minor* |
| Erdős 649 (p = q allowed) | missed ×2 | missed |
| Snake (coil bound for snakes) | missed ×2 | missed; said literature check needed offline |

Reading: the framing changed what gets *reported* (2 of 4 surfaced) but not the severity call
(both "minor"); the maintainers treated both as real defects. The p = q case was missed under
both framings; the snake case needs the literature. A different question surfaces some of what
one question hides, so diversity of *instructions* matters as well as diversity of models.

## Connector: `demo/statement_review_round.py` (20 Dec 2026)

Puts one statement and one review per validator through the existing decentralised commit-reveal
round (`ai_validator.run_decentralised_protocol`), as `pep_master_round.py` does for hardware.
No zome change. Claimant commits "faithful" plus digests of the statement reference and Lean
source; each review maps to an outcome (Palomar neutral/warning/failure, or adversarial
none/minor/material; anything unreadable is UnableToAssess); only digests reach the DHT, and a
local manifest maps them back. Example round: `demo/statement_review/selfridge_prefix.json`
(2 Palomar-prompt reviews + 1 adversarial). `--dry-run` needs no nodes. Tests:
`demo/test_statement_review_round.py` (24, run by the demo CI job; both deliberate-bug checks failed
as they should). Not yet run on a live stack.

## Different company: Gemini Flash on the 9 real defects (20 Dec 2026)

Same blind FC-### packets and Palomar prompt, one run each, model `gemini-flash-latest` (free tier;
Gemini Pro has no free quota on this account). Several calls hit temporary 503 "high demand" errors
and were retried; no verdict was affected.

| case | Claude Sonnet (2 runs) | Gemini Flash (1 run) |
|---|---|---|
| OEIS 105751 | caught ×2 | **caught** (failure, 2): n = 0 witness |
| Regular primes | caught ×2 | **caught** (failure, 1): odd k gives B_k = 0 |
| Erdős 147 | caught ×2 | missed (neutral, 5) |
| Erdős 748 | missed, then warning | missed (neutral, 5) |
| Erdős 361 | missed, then warning | missed (neutral, 5) |
| Selfridge | missed ×2 | missed (neutral, 5) |
| Erdős 649 | missed ×2 | missed (neutral, 5) |
| OEIS 113213 | missed ×2 | missed (neutral, 5) |
| Snake | missed ×2 | missed (neutral, 5) |

Gemini Flash caught 2/9, both of which Claude also caught. It caught nothing Claude missed, and
gave every miss full marks. On this small set, a second company's model did not cover the first's
blind spots: the errors were shared across companies, not only across re-runs of one model.
Limits: Flash is a lighter model than Sonnet, one run per case, 9 cases. The fixed versions were
not re-run on Gemini (no false-alarm check for it).

## Three more companies via OpenRouter free models (20 Dec 2026)

Same blind packets and prompt, one run each. Free `:free` variants on OpenRouter.

| case | Claude Sonnet | Gemini Flash | GLM-5.3 (Z.ai) | INTELLECT-4 (DeepSeek-based) |
|---|---|---|---|---|
| OEIS 105751 | caught ×2 | caught | **caught** | **caught** |
| Regular primes | caught ×2 | caught | **caught** | **caught** |
| Erdős 147 | caught ×2 | missed | **caught** | no answer |
| Erdős 748 | missed, then warning | missed | missed (4) | no answer |
| Erdős 361 | missed, then warning | missed | missed (4) | no answer |
| Selfridge | missed ×2 | missed | missed (4) | no answer |
| Erdős 649 | missed ×2 | missed | missed (4) | no answer |
| OEIS 113213 | missed ×2 | missed | missed (4) | no answer |
| Snake | missed ×2 | missed | missed (4) | no answer |

- GLM-5.3 caught exactly the three cases Claude caught on every run, and missed the other six.
- INTELLECT-4 answered only 2 of 9 (the rest were rate-limited upstream all day); both were the easy cases.
- NVIDIA Nemotron 3 Ultra could not be tested: NVIDIA reported the model "DEGRADED" for every call.

**Across four model families from four companies, no model caught any of the six cases Claude
missed on its first run.** The errors are shared, not idiosyncratic. Only re-running Claude (2 flips)
and changing the instructions (2 surfaced, rated minor) recovered any of them. Limits: one run per
non-Claude model, free-tier models, 9 cases.
