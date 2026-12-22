# Judging page: one-page plan

**Status:** 2026-12-22. A first version for one person playing every part is built and works on a local network: `/demo/judging`, off unless `VALICHORD_JUDGING=1`. Separate links for real judges are not built. Names and numbers are open to change.

## The idea

**Every judge locks in their scores. Nobody peeks. Anyone can check the winner.**

A web page for small competitions: hackathons, school and science fairs, pitch nights, baking, photo and craft shows. No account, no app to install.

## How it works

1. **Set up.** The organiser enters the entries, what is being scored, and the list of judges. Each judge gets a private link.
2. **Lock.** Each judge scores on their own phone. The phone seals the scores and sends only a fingerprint. The organiser sees "4 of 5 locked", never the scores. The judge keeps a receipt.
3. **Open.** Once everyone has locked, or time runs out, the full list of fingerprints is published. Only then do the phones send the scores, and each must match its fingerprint.
4. **Check.** Independent ValiChord validators each redo the sums from the opened scores, without seeing each other's answer.
5. **Result.** A public page shows the scores, the winner, and whether the validators got the same result as the organiser.

Step 4 is what ValiChord already does: "Reproduced" still means "an independent party got the same result". It does **not** mean the judges chose well.

## What it can and cannot promise

| It can show | It cannot stop |
|---|---|
| Scores were not changed after locking | Judges talking to each other |
| Nobody saw scores early through the page, us included | A biased judge, or a badly chosen panel |
| The adding-up is right | An organiser ignoring the result (but everyone can see it) |
| A judge who locked but never opened | An organiser inventing judges, so the list is published first |

## Rules for the first version

- Sealing happens in the judge's browser, with a long random secret. Scores out of 10 are easy to guess without one.
- Names and comments stay off the shared network, because its records are permanent. Only fingerprints and the check result go there.
- Losing the phone must not lose the scores: the receipt can also open them.
- Works on a cheap phone, in plain words, in under a minute per judge.
- One scoring method: add up the scores. Nothing clever.

## Check before building

1. ~~Can one ValiChord round carry the locked list first and the opened scores afterwards?~~ **Yes, tested 2026-12-22** with five made-up judges and three validators on one PC, with no change to the network's rules. An honest contest came out "Reproduced". A changed score and a wrong winner both came out "FailedToReproduce". The researcher node's helper program needed one small change: it now accepts the list before a result is locked.
   - Not covered: lost phones, or an organiser running altered software. Our software refused a second list or a second result, but whether every other computer would refuse too has not been checked.
   - An organiser could publish a *different* list with a judge swapped or dropped. Each judge's phone must therefore refuse to open unless its own fingerprint, and the agreed judges, are on the published list.
   - Validators' written reasons go on the permanent record, so they must say "one scoresheet", never a judge's name.
2. Today every validator node is ours. Until someone else runs one, say "checked by separate computers", not "independent".
3. The page itself could be tampered with by whoever runs it, so its code must be public.
4. If children take part, use entry numbers, not names.

## Build order

1. The sealing, receipt and opening, on one page with made-up judges.
2. The ValiChord check and the public result page.
3. A ready-made example anyone can try alone, playing all five judges, including one where the organiser changes a score and is caught.

The third step is the show-don't-tell part, and it needs no real competition.

## Speed, measured

One PC, four nodes, so no internet delay is included. One entry, written and seen by all three other nodes: **1.2 seconds** (median of 40; 9 in 10 within 1.8; worst 3.0). Polygon's own figure for one settled entry is [2 to 5 seconds](https://docs.polygon.technology/pos/concepts/finality/finality.md). The two are not quite the same thing: "seen by every node in a small group" is not "settled for a whole public chain". A whole check, from announcing to the permanent record, took roughly 4 to 11 seconds in four games.

Next idea, not tested: nodes can also message each other directly. Sealed answers could travel that way first, with the shared record following behind.

## How we will know

Put it online and count contests set up by people we do not know. Suggested mark: **5 finished contests in 3 months** means carry on to an Android app. This is a guess, not a calculated number.

## Why there may be room for it

- [Miss Universe 2025](https://www.nbcnews.com/world/asia/two-miss-universe-judges-resign-allegations-rigging-rcna244913): judges reportedly quit amid claims of a secret vote. The organisers deny it.
- [Bahamas pageant, 2024](https://www.tribune242.com/news/2025/jan/29/pageant-contestant-says-she-lost-crown-after-she-refused-to-share/): the crown was moved after the organisers re-read the judges' sheets.
- [Miss Florida 2014](https://www.foxnews.com/entertainment/tabulation-error-in-miss-florida-contest): the wrong winner was crowned because of a counting error.
- [Midnight hackathon, 2025](https://midnight.network/blog/correcting-the-midnight-summit-hackathon-scoring-process): the organisers said their own scoring was not fair or transparent enough, and planned a second event.
- [Greenhouse](https://www.greenhouse.com/guidance/how-scorecard-peeking-can-create-bias-in-hiring) (hiring software): 85% of its customers stop interviewers seeing each other's scores first.

**Nearest rival found:** [OpenScore](https://www.skool.com/miniappscompetition/openscore-transparent-competition-judging) lists hidden scores plus a tamper-evident record. The page would not open for us, so we do not know if it is in use. What we found no sign of there is separate parties redoing the result.
