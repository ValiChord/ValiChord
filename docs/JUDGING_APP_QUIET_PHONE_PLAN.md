# When a judge's phone goes quiet: one-page plan

**Status:** plan, 2026-12-26. All four steps of the build order are done, on pretend phones on one PC. Nothing has been tried on real phones. Part of the [judging app plan](JUDGING_APP_PLAN.md).

## The idea

**Once a judge has locked their scores, those scores count, even if their phone dies a second later.**

When a judge locks, their phone also makes a locked copy of the scoresheet. The key to it is cut into pieces, one for each other person in the contest. One piece is useless. When it is time to open, everybody hands in the pieces they hold, and the missing sheet opens too.

## Why not just leave that judge out?

Because it could change the winner, and somebody could do it on purpose.

- Scores open one after another. A judge who sees the others first could "lose signal" to remove their own sheet.
- An organiser could say "we lost Judge 3" when they dislike Judge 3's scores.

In 2,000 made-up contests with random scores, dropping one sheet changed who was in the lead about 3 times in 10. Real judges agree more than random ones, so expect fewer, but not none.

## What happens at each stage

| The phone goes quiet | What the others do | What the screen says |
|---|---|---|
| Before it locks | The organiser taps, every other phone agrees, and the contest goes on with a new list of judges. Nothing has been seen, so nothing is lost. Needs three judges left | "This contest is going on without Judge 3, who had not locked any scores." |
| After it locks, before it opens | Open its sheet from the pieces. **All scores count** | "Judge 3's scores were locked in and are included." |
| After it opens, before it checks | Finish the check without it | "Checked by 2 of 3 judges' phones. We haven't heard from Judge 3's phone." |
| After its check has opened, before the record is saved | Tap, and save the record without it | "Checked by all 3 judges' phones. The permanent record holds 2 of them." |

The app never says a judge "left". A phone can only tell that it has heard nothing.

## The rules

1. **A lock counts only when everyone holds their piece.** Until then the screen says "locking".
2. **Pieces are handed in every time**, straight after the list of locks is fixed, not only when a phone is quiet. Then nobody has to decide who is missing, and going quiet on purpose gains nothing.
3. **Opening early takes everybody else together:** all the other judges and the organiser.
4. **Finishing the check without a phone needs a tap from every remaining judge.** The organiser cannot do it alone. More than half the judges must remain (2 of 3, 3 of 4, 3 of 5, 6 of 10), so two separate groups can never both finish.
5. **Slow is not quiet.** The tap is offered only after 15 seconds of silence. A phone that is behind tells the others it is still here, which holds the offer back for up to a minute.
6. **A late check is still shown**, marked "late". If it disagrees, the screen says so, so nobody can bury an awkward answer by calling a phone quiet.

## The permanent record

ValiChord will not open a round until the number of checkers it asked for have sealed. If it asked for three and one is gone, that round stays unfinished. That rule is right, and this plan does not touch it.

Instead, the remaining phones start a **second, smaller round** for the same contest. The record itself says "2 of 3 judges' phones", names nobody, and points to the unfinished first round, which stays visible.

- **Each phone works out the smaller round for itself.** If the organiser starts a different one, no judge seals it.
- **The missing judge's scores must still be there**, or the check fails.
- **If another phone goes quiet**, the judges can tap again, as long as more than half remain.
- **If the phone that writes the record stops**, the next judge's phone writes it.
- **The organiser's phone is needed** to start the smaller round. ValiChord does not let a checker be the one who asked for the check.

**The catch:** the demo's networks refuse a round with fewer than three checkers. So a contest with exactly three judges needed a choice:

- **Allow two (chosen, 2026-12-26).** Each contest has its own private network, so this can be set for the app alone. The live demo keeps three. Three was always a placeholder, not a calculated number.
- **Keep three (not chosen).** Those contests would get a result and a saved file, but no permanent record.

## What this does not solve

- **Two quiet phones before opening.** Each lacks the other's piece, so neither sheet opens. If the leader is so far ahead that no score on the shut sheets could change it, every phone says the winner is already certain, and **the organiser chooses: finish now, or keep waiting.** If they wait and the sheets turn up, all the scores count. If they finish, the app names the winner and says how many sheets stayed shut; the record is marked partial, never a full match. Otherwise it names no winner. Needing fewer pieces would fix this, but would let a smaller group peek.
- **The organiser's phone dies.** If all the scores are open, every judge still has them and can see the totals. Before that, the contest starts again. A stand-in organiser is a later job.
- **Too few judges left.** If half or more go quiet after the scores open, there is no tap to finish. Everyone still has the scores and totals, but the check stays unfinished.
- **A phone that comes back much later.** Notes are retried for about 30 seconds. After that a returning phone has missed some, and nothing sends them again yet.
- **Judges who hear different things.** If Judge 3's check reaches Judge 1 but not Judge 2, only Judge 2 sees the button, so it does not finish until the notes or the permanent record get through.
- **A wrong piece handed in.** The sheet will not open. The phones can tell whose piece was wrong if each piece's fingerprint is sent with the lock, so it should be.

## Tried so far

- **The pieces alone:** 2,000 missing sheets out of 2,000 were rebuilt and passed our existing contest check unchanged. With one piece missing, all 2,000 stayed shut.
- **Between pretend phones:** a judge who goes quiet after locking, one who vanishes after seeing the others' scores, and one whose phone is really switched off all still had their scores counted. Two quiet judges, or a wrong piece, gave no winner; the wrong piece's sender was named.
- **The smaller round** worked with three, four and five judges, including with a phone really switched off. It also worked with two phones going quiet one after the other out of five.
- **A dead phone held up the living ones.** Holochain waits 60 seconds for a phone that does not answer, and one contest with four judges never got its record. The app now sets that wait to 15 seconds, and the same game saved it within 17.
- **The last phone must not seal too early.** The last seal opens the round, but only if its phone can already see the others. With five judges, one that waited only 10 seconds left a round shut for good. The first cure was to make the last judge wait. Since 2026-12-28 every phone seals at once and then keeps asking ValiChord to look again. With five judges sealing together, 6 of 6 contests finished; with the asking and the waiting both taken out, 0 of 6 did.
- **The tap to finish:** it worked when a judge went quiet, sealed a check but never opened it, or really switched off. When one judge did not tap, nothing finished. A late check was shown on every phone, whether or not it agreed, and did not change the result.
- **A fault found and fixed:** the first version offered the tap after 5 seconds, and a living phone about 10 seconds behind was left out. Now it takes 15 seconds of silence, and a judge 22 seconds late was waited for. These times are guesses until tried on real phones.
- **Five judges** also worked. The permanent record took 13 to 39 seconds after the announcement, against 5 to 20 with three. It varies a lot, but five does look slower. All the phones shared one PC. Ten judges has not been tried.

## Build order: stop at any step that fails

1. **The pieces**, added to the lock and open notes, with their own tests.
2. **Pretend phones, new games:** a phone dies at each stage in the table; a judge goes quiet on purpose; someone hands in a wrong piece; two phones die.
3. **The tap to finish** and the late check.
4. **The second, smaller round.** This is the least certain part, so test it with three judges and with four. *Done, and with five.*

It needs no change to ValiChord's shared rules. Two demo files gained an option the live demo does not use: the fewest checkers a network accepts (still three unless set), and the check of a smaller round's list.
