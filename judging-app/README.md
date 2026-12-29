# Judging app: the parts built so far

Plan: [docs/JUDGING_APP_PLAN.md](../docs/JUDGING_APP_PLAN.md). The first screens exist and can play a whole contest on pretend phones. This folder holds the pieces it will use and a way to try them on one PC.

| Part | What it does |
|---|---|
| `courier/` | A small Holochain module that passes short notes straight from one phone to another. It sits beside ValiChord's rules, changes none of them, and writes nothing to the shared network. |
| `contest-notes.mjs` | What a phone may believe from those notes: seal every answer, open only when all seals are held (or everyone left has tapped to finish without a quiet phone), then check against the permanent record. |
| `key-pieces.mjs` | The locked copy of each scoresheet, and the cutting of its key into pieces. A judge's locked scores still count if their phone goes quiet. |
| `signed-result.mjs` | What each judge's phone signs once its own check agrees, and how anyone can test the signatures later with no network. |
| `share-link.mjs`, `result-words.mjs`, `qr.mjs` | A result inside a link: how it is packed, what a reader may believe of it, what the page may say, and a QR code maker. |
| `result.html`, `result-page.mjs` | The page that opens a link or saved file, checks it on the reader's device, and prints it with certificates. Online at https://valichord-demo.onrender.com/r/, and any other website can host a copy. |
| `offline.mjs` | Keeps the result page, never a result, on the reader's device after one visit, so it opens later codes with no internet. |
| [`contest-check.mjs`](../demo/contest-check.mjs) | The rules every phone checks: criteria, picks, places, finer scores, leaving out the highest and lowest, tie-breaks, comments, sitting out. |
| [`app/`](app/) | The app's screens. Set up a contest, what the judges agree to, one judge's scoresheet, and how the contest is going (`contest-view.mjs` holds that wording, `templates.mjs` the ready-made contests). To practise with no phones, when nothing leaves the page: `python -m http.server 8092` in the repository's main folder, then open http://localhost:8092/judging-app/app/. |
| `joining.mjs` | The code judges scan, whose contests a phone believes, and which names are allowed. |
| `pretend-phones/` | An organiser and three judges (or more), each with its own Holochain, playing whole contests. Also plays the cheats. `room.mjs` plays set games; `screens.mjs` puts the app's screens on the phones, side by side, for a person to tap; `phones.mjs` switches them on for both. |

## Two results, and which one counts

1. **Quick result**, by direct note. Every judge's phone does its own sums, seals the answer, and opens it once it holds everyone's seal.
2. **Permanent record**, on the shared network, a few seconds later. Each phone compares it with what it was told and says so if they differ.

The record is what counts. The app must show the quick result as "all judges' phones agree, saving the record", never as final.

## Running it

```
node --test judging-app/test_contest_notes.mjs judging-app/test_key_pieces.mjs judging-app/test_signed_result.mjs judging-app/test_share_link.mjs judging-app/test_contest_form.mjs judging-app/test_contest_view.mjs judging-app/test_joining.mjs
python -m http.server 8765 --bind 127.0.0.1   # then open http://127.0.0.1:8765/judging-app/result.html
cd judging-app/courier && cargo build --release --target wasm32-unknown-unknown
node judging-app/pretend-phones/room.mjs <new folder> honest "wrong winner" "two answers"
node judging-app/pretend-phones/screens.mjs <new folder>   # then open http://127.0.0.1:8093/
```

The last two lines need three settings, listed at the top of `phones.mjs`. Joining takes about three minutes.

## Known limits

- Every pretend phone runs on one PC, so distance, weak signal and sleeping phones are not tested.
- If a judge's phone goes quiet after locking, its scores still count, and the other judges can tap to finish the check without it if more than half remain. A smaller round then saves the permanent record, which says how many phones checked. See the [quiet-phone plan](../docs/JUDGING_APP_QUIET_PHONE_PLAN.md).
- If two phones go quiet before opening, neither sheet opens. If no score on the shut sheets could change the winner, every phone says so and the organiser chooses: finish now, or keep waiting. A sheet that turns up while waiting still counts. Otherwise no winner is named.
- **3 to 10 judges.** Ten is a choice, not a technical wall. Ten judges have been played on pretend phones, on one PC: the quick result took about a second and a half, the permanent record about 30 seconds. Real panels are mostly three to five, and the more phones there are, the likelier it is that two go quiet: if each has a 1 in 20 chance, that is about 1 contest in 12 with ten judges and 1 in 4 with twenty.
- A judge who never locks stops the contest: everyone else sees who is missing, and nothing more. Carrying on without them is not built yet.
- A half-filled scoresheet is lost if the page is refreshed. A locked one is not.
- Any member of the contest's network can send notes to any other. Notes are limited to 64 KB each, but not in number.
- After five seconds of silence a phone says who it is waiting for, by name. It cannot know why: a dead phone and a sleeping one look the same, so the app must not guess.
- "Still here" notes are sent once and never pile up. With ten judges, retrying them froze a slow phone. A phone that is waiting asks the others directly, and they repeat what they already said, so one that has finished is not taken for a dead one.
- One call per phone: a dead phone must not hold up the others (`tell` in `phone.mjs`).
- Anybody who gets the joining code can join the group. The organiser sees every name and can take one off, and every judge sees the whole list before scoring. A name is only what somebody typed.
- The pretend phones have no camera: "Scan" reads the organiser's code for them.
- A signature proves that a phone's key approved exactly this result. It does not prove who held the phone, or that the contest was real.
- What the scores mean and what to look for are on the card every judge agrees to, but not in the signed or shared result.
- The ready-made contests are our own suggestions, not any society's official rules.
- The contest's name is on the card and signed. The logo, colour, date and message are not signed, and the page says so.
- The page needs serving from the repository's top folder, because it shares `demo/contest-check.mjs`. It loads nothing else and can send nothing.
- The courier must be installed under the name `courier`.
