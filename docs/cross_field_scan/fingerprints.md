# Cross-field scan for ValiChord: the problems with the protocol words taken out

Started 2026-12-19, at Ceri's request, on the model of the sharding scan in
`ValiChord/polite-shrink/docs/cross_field_scan/fingerprints.md`.

Purpose: look through any branch of mathematics or science (new AI-made maths included) for
results whose FORM fits one of these problems, whatever the field's own subject. Judge each
candidate by whether it fits or could be adapted, not by its field. Report a miss as "nothing in
the statement matches", never "irrelevant field".

Why these and not cryptography: the commit-reveal core rests on Ed25519 signatures and hashing,
which nothing here needs to change. ValiChord's real open questions are below. Sources:
`docs/6_ValiChord_Open_Design_Questions.md` (Q12, Q15, Q16), `docs/10_Harmony_Records.md`
(the placeholder thresholds), `docs/23_Two_Round_Protocol_Proposal.md`, CLAUDE.md.

Every number marked *placeholder* is one: chosen by hand, "to be calibrated with real data",
never statistically justified. Do not present any of them as justified.

## V1. How many judges?

A claim is checked by n judges (now 3 to 7). Each returns one of four graded verdicts: full,
partial, failed, cannot tell. Judges have unknown, unequal reliability, and n is small. A public
grade (Bronze/Silver/Gold) is awarded at n >= 3 / 5 / 7 (*placeholders*). Want: the n, or better a
rule, that gives a stated confidence in the published grade, for small n, without ground truth.

## V2. How independent are the judges?

Each judge has observable features: hardware, operating system, software versions, institution,
country, training, past co-judging. Judges who share features may err together (same compiler
bug, same lab habit). Want a measure of the *effective number of independent judges* in a set:
growing when a genuinely different judge joins, barely growing for a near-copy, cheap to compute,
hard to inflate by misreporting features. This could replace the raw count in V1.

## V3. Turning verdicts into one grade

From the proportions of the four verdicts, one of five levels is derived (ExactMatch,
WithinTolerance, DirectionalMatch, Divergent, UnableToAssess) with cut-offs 90% / 70% / 50%
(*placeholders*). Want principled cut-offs for n = 3..7, ideally a confidence statement rather than
a proportion, that treat "cannot tell" sensibly.

## V4. When are two numbers "the same"?

The claimant states numbers (e.g. slope 2.4086). A judge re-runs and gets a number. Differences
arise from floating-point order, platform, library version, random seeds, or a real error. Want a
first-principles rule, per quantity and per field, for "match / within tolerance / differs", that
separates harmless numerical noise from a real failure.

## V5. Sealed, then opened: what leaks?

Judges seal verdicts before any are revealed, so none can copy another inside the system. But they
can still talk outside it, they all see the claimed numbers before judging (anchoring: the
two-round proposal), and named judges may herd towards the expected answer. Want: bounds on how far
hidden coordination or anchoring can shift a grade, and tests that detect coordinated or herded
judges from the public record alone, over many rounds.

## V6. Standing that never becomes authority

Judges earn standing over rounds (tiers at 3 / 10 / 25 rounds, *placeholders*). Standing should
reflect track record, but ground truth is often unknown: agreeing with the majority is not being
right. Constraints: no established group may block a credentialed newcomer; standing must not
calcify; it must not reward speed over care. Want a rule with these properties.

## V7. Similar judges or different ones?

A judge whose setup closely matches the claimant's tests exactness; a very different setup tests
robustness. The pool is small, so demanding close matches can leave a claim unchecked. Want a rule
for choosing the mix, and which features of a setup matter for which kind of claim.

## V8. The claims we see are not a fair sample

Claimants choose what to submit and mostly submit what they expect to pass. Want an estimate of
the true pass rate in the field from the biased sample of submitted claims, or a submission rule
that limits the bias.

## Classic tools to check first (stage 1)

These are known in their own fields but have NOT yet been applied to ValiChord. The scan should
judge whether each fits, and what goes beyond them:
Condorcet jury theorem and its correlated-voter versions (V1, V2); Dawid-Skene and other
annotator-reliability models (V1, V3, V6); Cohen/Fleiss kappa, Krippendorff's alpha, ICC (V3,
V4); Bland-Altman limits of agreement and equivalence testing / TOST (V4); effective number of
species / Hill numbers and diversity indices (V2); peer prediction and Bayesian truth serum (V5,
V6); information-cascade and herding models (V5); funnel plots, p-curve, selection models from
meta-analysis (V8).

## Stage 2: new maths

AI-made results (OpenAI `github.com/openai/math`, Alpoge/Anthropic Lean release, arithmetic
tensor geometry), screened against V1-V8 by form. First candidate (Claude, 2026-12-19,
speculation, untested): ATG's submodular increment, where a new copy inside the convex hull of
existing sites is free, read as V2: a judge similar to existing ones adds little independence, and
the mean width of judges' feature positions as an effective-independence measure.
