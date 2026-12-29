# Ways of judging, and a result you can share: one-page plan

**Status:** plan, 2026-12-28. Weighted criteria, places and picking favourites (step 1) work on pretend phones. Sitting out (step 2) and signing (step 3) do too. The share page and printout (step 4) work in a PC browser, and the page is on the demo site at `/r/`. No real phone or paper has been tried. Part of the [judging app plan](JUDGING_APP_PLAN.md).

## Why

Other judging apps offer more ways to judge than we do. Award Force and Zealous have weighted criteria and let a judge sit out an entry. We have one score out of 10. We should match what people expect, and keep what makes us different: scores locked before anyone looks, and every judge's phone checking the result.

**One rule above all: a person with a pencil must be able to check the winner.** That is why we leave out automatic adjusting for harsh or generous judges.

## 1. Weighted criteria

The organiser sets up to six criteria, each with a weight: taste 50, looks 30, originality 20. The weights add up to 100.

- Judges score each criterion 0 to 10. An entry's points are weight × score, added up. Whole numbers only, so nothing is rounded.
- **The criteria and weights are locked with the list of judges**, before scoring. Nobody can change the rules after seeing the scores.
- One criterion at 100 is exactly what we have today, so simple contests stay simple.

### 1st, 2nd, 3rd

- **Places.** The organiser says how many places are awarded, from 1 up to every entry. The judges' phones check the whole order, not just the winner.
- **Picking favourites.** Instead of scoring, each judge can pick a 1st, 2nd and 3rd. **The organiser sets how many picks and what each is worth**, up to 100 points: 5, 3, 1, or 25, 18, 15, 12. The app starts by suggesting 3, 2, 1 for three prizes, 4, 3, 2, 1 for four, and so on. A lower pick can never be worth more than a higher one. Picks and weighted criteria cannot be mixed.
- **The points matter:** the same votes can give a different winner under 3, 2, 1 and 10, 2, 1. So they are locked before judging, like the weights, and every judge sees them first.
- **Ties** show in the totals, and tied entries may be listed either way round for now. A tie-break rule is a later step.

## 2. Sitting out an entry

A judge taps "I know this person" before scoring. **It is said openly, not sealed** (changed from the first plan): it gives away no scores, every phone can see at once if too few judges are left, and the organiser cannot hide it later. The other judges and the organiser do see who sat out. The permanent record shows only how many judges scored each entry.

- Entries are then compared by **average**, not total, or an entry would lose points for having an honest judge.
- **More than half the judges must score every entry.** If not, the app says so before anything opens.
- The result shows how many judges scored each entry.

**The catch:** when a harsh judge sits out, that entry's average goes up. In made-up contests with five judges, one judge sitting out one of five entries changed first place about 1 time in 16, and 1 in 10 when some judges were much harsher than others. With three judges it was up to 1 in 6. The app should say this when a judge sits out of a small panel.

## 3. "Already decided", with both of these

The rule stays the same: name a winner only if nothing on the shut sheets could change it. The phones already know who sat out, even for a shut sheet. The app tries the worst case for each rival, and if unsure, names no winner.

When the winner is certain, the phones say so and the organiser chooses to finish or to wait. That choice cannot change who wins.

With several places, the app names only the certain ones, from 1st down. It may say "1st is certain, 2nd and 3rd are not", so finishing early can mean giving up the lower places.

## 4. Print and share

Every phone already holds the full result, so this needs no server of ours to store it.

- **Print or PDF**, made on the phone: results sheet and winners' certificates.
- **A link and QR code that contain the result.** A free web page reads it and redoes the sums on the reader's own device. The part after the `#` in a link is not sent to whoever hosts the page.
- **Customise:** logo, colours, contest name, date, message. **Not** the check panel: "5 of 5 judges' phones agree", and any missing sheets or signatures, look the same on every page.

| What the link holds | 3 judges | 5 judges | 10 judges |
|---|---|---|---|
| **Short:** name, totals, winner, signatures | about 800 characters | about 1,100 | about 1,800 |
| **Full:** also names and every score | about 1,200 | about 1,600 | about 2,650 |

*Measured with 12 entries, before any logo.* The QR code uses a tighter form of its own. On 29 December 2026 a real phone read the ten-judge code off a screen, after failing on the first, denser version. **Real paper has not been tried.** In an imitation of a poor printer (150 dpi), codes printed 9 cm wide were read every time; at 100 dpi the ten-judge code mostly failed. So: the QR code carries the short form, and the full form is a link or a file. A logo is too big for either, so it goes on the printout and in the file only.

**The contest's name is signed too**, so a real result cannot be passed off as another contest. The logo, colours, date and message are not, and the page says so.

**Private by default.** The short form has no judges' names. The organiser must turn on the full form, and every judge sees that choice before scoring.

**With no internet.** After one visit the page stays on the reader's device and opens later codes offline. It keeps its own files, never a result. A phone may clear it if it goes unused.

**A scanner in the app, still to build.** The app will carry the same checking page inside it, so anyone with the app can scan and check a result offline from the start, with no website. It comes with the app's screens. The checker must never come from the code itself: a cheat's code could bring a page that always says "signed".

## 5. Judges sign the result

After checking, each judge's phone signs the result with its own key. The page checks the signatures.

- **It proves** that these phones approved exactly this result, and nothing was changed since.
- **It does not prove** who held the phone, or that the contest was real: someone could invent one using phones they own. The page says "signed by 5 judges' phones", never "signed by these 5 people".
- A club can narrow that gap by publishing its judges' phone keys somewhere people already trust.
- **The keys of all the judges are inside the signed text**, so nobody can quietly drop a missing judge and call it "4 of 4". It holds no judges' names and no scores.
- **A missing signature is shown:** "4 of 5 signed". A judge whose phone disagrees does not sign, and the page says so.
- The short form cannot redo the sums, because it has no scores. It shows what the phones signed. Only the full form can be fully rechecked, and the page must say which one it is.

## Build order: stop at any step that fails

1. **Weighted criteria, places and picks**, in the check file and on pretend phones, with the cheat of changing a weight afterwards.
2. **Sitting out**, with the averages and the new "already decided" sums tested against every possible shut sheet.
3. **Signing**, in the small module that passes notes between phones. ValiChord's own rules do not change.
4. **The share page and printout.** Try the ten-judge QR code from real paper before promising it.

**Later, if wanted:** dropping the highest and lowest score, a tie-break rule chosen beforehand, comments, a pass/fail first round.

## Not known yet

- Whether the tiny village contest wants any of this. The simple version must stay the first screen.
- Which phones' browsers can check these signatures by themselves. Node can, with the same built-in code browsers use, but no phone browser has been tried. An older one must say "cannot check signatures here", never "not signed", or the page carries its own code for it.
- What the live website demo should offer. It shares the check file, so each step must leave today's contests working exactly as before.
