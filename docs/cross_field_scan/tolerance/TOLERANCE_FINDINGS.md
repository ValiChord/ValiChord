# Tolerance measurement: what it found (20 Dec 2026)

Ranked step 3 of `../SCREEN_1.md` (fingerprints V4 "when are two numbers the same?" and V7
"similar or different judges?"). Full tables: `TOLERANCE.md`. Code: `probe.py`, `analyse.py`.
Raw results: `results/`. The one-off GitHub workflow that ran it: `workflow.yml.txt` (removed from
`.github/` so it never runs again; GitHub run `50557648564`).

**What was run.** 22 typical research quantities, from the demo's own `study.py` to sums,
regressions (good and badly conditioned), a degree-9 polynomial fit, PCA, a float32 matrix chain,
logistic regression, k-means, a chaotic ODE, plus a bootstrap interval and a Monte Carlo estimate.
Run on **16 setups**: Linux x86, Linux ARM, Windows x86, Mac ARM; Python 3.10 + numpy 1.26 vs
Python 3.13 + numpy 2.5 (OpenBLAS, and Apple Accelerate on the new Mac stack); 1 vs 4 threads.
Each setup ran everything three times. Input data were proven bit-identical on every setup.

## Findings

1. **Re-running on the same setup never changed a single bit** (3 runs x 16 setups, including 4
   threads). Same machine + same software = same answer, for everything tested.
2. **The demo study is safe.** Its slope is bit-identical on all 16 setups. Its intercept differs
   only in the 15th digit, between Python 3.10 and 3.13 (Python 3.12 made `sum()` of floats more
   accurate). The published 4-decimal claim passes everywhere.
3. **Across setups, ordinary double-precision results agree to 9-16 significant digits.** The worst
   was a coefficient that is not really determined by the data (an ill-posed regression: 9
   digits); the quantity the data *does* determine agreed to 12.
4. **Single-precision (float32) work agrees to only about 5-6 digits** (a large dot product: 4.8).
   A strict "1 in a million" rule would fail honest float32 results.
5. **What moves results:** software version moved most of them; machine type moved anything using
   the maths library (BLAS) or ODE solver; thread count moved only BLAS-heavy work (dot products,
   PCA, matrix chains) and never made a run non-repeatable. Iterative fits (logistic regression,
   k-means) were bit-identical everywhere: they settle on the same answer.
6. **For random-seed analyses the seed is the whole story.** With the same seed, setups differed by
   about 1 part in 10^16. With a different seed, a bootstrap interval moved by up to 1.8% and a Monte
   Carlo estimate by 0.3% (ISO 5725 repeatability limit r = 2.8 s_r). So a validator who uses a
   different seed needs a tolerance more than 10^13 times wider than one who uses the same seed.
7. **Even the input can differ before analysis starts.** `sin` gives different last bits on Linux
   than on Mac and Windows, so data *generated* with maths functions can differ by platform.
8. **Chaos is a different class.** A Lorenz trajectory agreed to 14 digits at t = 5 but only 6.5 at
   t = 30, and the agreement keeps falling. Claims about chaotic paths cannot be pointwise.
9. **The textbook worst-case bounds (Higham) are 3-4 orders of magnitude looser than what happens.**
   They are guarantees, not useful tolerances.
10. **The demo's "same to 4 decimal places" rule depends on the size of the number.** It failed
    an honest float32 sum near -440 and honest values near 1,000,000 and 2,000,000 (where the 4th
    decimal is the 10th-11th digit),
    yet it passed a value of -0.00044 while checking only one significant figure. A rule in
    *significant digits* (relative difference) behaves the same at every scale.

## A first draft tolerance rule (proposal, not decided)

| kind of result | "match" if relative difference is within | basis |
|---|---|---|
| double precision, deterministic | 1e-8 | worst observed 1.1e-9 (ill-posed coefficient), x10 margin |
| single precision (float32) | 1e-4 | worst observed 1.7e-5, x6 margin |
| seeded, same seed declared | as its precision class above | platform adds ~1e-16 |
| seeded, validator uses own seed | the researcher's interval from >= 5 seeds (r = 2.8 s_r) | finding 6 |
| chaotic / long simulations | no pointwise match; compare statistics | finding 8 |

So the researcher's claim should say which class each number is in (and, for seeded work, either
the seed or a seed interval). The current core-bench default (relative 1e-3) is loose for
deterministic work but would wrongly fail honest different-seed reruns (up to 1.8e-2 here).

**Where this sits.** This is a demo- and client-side rule (how a validator decides
"Reproduced / Partially / Failed"), not something an integrity zome checks, so it needs **no
network break**. It belongs beside `AttestationOutcome`, not in the batched integrity fix.

## Limits

- GitHub's runners only: no GPUs (GPU atomics are a well-known, much larger source of run-to-run
  differences), no Intel MKL, no R or Julia, no `-ffast-math` compiler builds, no containers with
  old glibc. The real spread across labs will be at least this large, never smaller.
- 22 chosen quantities, one data size each. The classes are more trustworthy than the exact
  numbers; the 1e-8 / 1e-4 thresholds should be re-checked against real deposited studies.
