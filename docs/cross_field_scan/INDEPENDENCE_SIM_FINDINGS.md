# Independence simulation: what it found (19 Dec 2026)

Ranked step 2 of `SCREEN_1.md` (fingerprint V2). Tables: `INDEPENDENCE_SIM.md`; code:
`independence_sim.py`. **The fault model is assumed, not measured**, so read the comparisons
between measures, not the absolute rates.

## In one paragraph

Choosing validators for *difference* helps, but only modestly, and how ValiChord learns who is
different matters far more than which formula it uses. Measures built on what validators
*declare* about their setup (including the arithmetic-tensor-geometry mean width) work about as
well as anything when declarations are honest, and collapse when they are not: three copies of one
machine that claim exotic setups are picked as the "most diverse" panel 79-94% of the time. A
measure built on the *track record* of who has made the same mistakes as whom is never fooled
(0% in the same test), but it needs a few hundred calibration rounds before it beats the
declared measures.

## Findings

1. **The gain is real but small.** For a panel of 3 in the baseline, the chance that the majority
   is wrong is 9.2% for a random panel, 8.2% for the best measure, and 6.7% for a perfect
   hindsight choice. Picking for diversity recovers about 40% of what is possible. The rest is
   hidden shared causes that no measure sees, plus luck.
2. **Declared setups can be gamed; track records cannot.** In the inflation attack (three copies
   declaring made-up rare setups), Leinster-Cobbold on declared setups chose two or more copies in
   79% of panels and mean width in 94%, making things *worse* than random (9.8% vs 9.3% wrong).
   Both track-record measures chose them 0% of the time and stayed at 8.2%.
3. **Mean width adds nothing over the simple similarity formula.** In every scenario it ranks
   panels almost exactly as Leinster-Cobbold on the same declared data does (within 0.002 when
   choosing, within 0.04 when ranking), and it is the most gameable of all (94%). The
   tensor-geometry idea stays an analogy; it is not a better tool here.
4. **Counting cloud providers is the weakest honest measure** (8.8% vs 8.2% at n = 3), and the
   per-provider Kish correction gives no improvement over it.
5. **Track records need time.** With 30 calibration rounds the track-record measure is slightly
   worse than declared setups (8.6% vs 8.2%); at 100 they tie; at 300 it is best (7.7%). A new
   network has no track record, which is exactly when cheating is cheapest.
6. **A side finding about even panels.** With 4 or 6 validators, if a tie counts as "no majority",
   *correlated* panels look better than independent ones (the rank correlations for even n are
   near zero or negative). Independent validators split 2-2 more often. This is the same even-n
   oddity the grade table found from the other side, and another reason to prefer odd panel
   sizes or a rule that treats a tie explicitly.

## What it suggests for ValiChord (proposals, not decisions)

- Use declared setups only to *start* (and to forbid obvious duplicates, e.g. the same account),
  and move weight to the co-error track record as it accumulates. The track record needs known
  answers: periodic calibration tasks whose correct result is known, mixed into normal work.
- Do not adopt mean width or provider counting as the independence measure.
- Before any of this is designed, it would be an integrity-level change (validator selection and
  record contents), so it joins the batched fix list, not a hot-swap.

## Limits

- One invented fault model; real faults may be rarer, larger, or concentrated in places this
  model does not have. The ranking of measures is more trustworthy than the percentages.
- Calibration tasks are assumed to exist and to be answered honestly. A validator who recognises
  a calibration task could behave differently on it; that is not modelled.
- Pools of 12 only, and copies are exact copies.
