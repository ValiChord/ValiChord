# Android judging app: one-page plan

**Status:** plan, 2026-12-22. Build step 1 and the message module are done (2026-12-26, see [judging-app](../judging-app/README.md)); there is no app yet. The web demo it grows from is in [JUDGING_PAGE_PLAN.md](JUDGING_PAGE_PLAN.md).

## The idea

**Every judge locks in their scores. Nobody peeks. The judges' own phones check the winner.**

There is no ValiChord server and no owner. Each phone runs ValiChord itself. The web page stays as the shop window: try it now, nothing to install.

## How a contest works

1. **Start.** The organiser lists the entries and shows a QR code. That makes a private network for this one contest.
2. **Join.** Each judge scans the code. Every phone shows the same list of judges, and each judge agrees to it.
3. **Lock.** Each phone seals its scores. Everyone sees "4 of 5 locked", never a score.
4. **Open.** When all have locked, the list of locks is fixed, then the scores open.
5. **Check.** The organiser announces. Every judge's phone redoes the sums and seals its own answer before seeing anyone else's.
6. **Keep.** Every phone keeps the full result. Anyone can be sent it as a file and check it.

This is better than the web demo in one important way: there, we run all three validators. Here, the people in the contest do.

## What we reuse

| From | What | State |
|---|---|---|
| Hearth | Holochain running inside an Android app, joining by code, faster joining | Works; tried on one phone, a Pixel 8 Pro |
| Judging page | The sealing and checking code (`demo/contest-check.mjs`) | Works; tested |
| ValiChord | Seal, open together, permanent record | Works; used as it is |
| Speed test | Direct phone-to-phone messages: about 0.2 s against 1.2 s | Tested on one PC only |

**New:** the screens, and one small extra Holochain module to pass the opened scoresheets between the contest's phones. It would sit beside ValiChord's own rules without changing them, so it should not cause a network break. To be confirmed at step 2.

## Finding each other

Today a phone needs an *introducer*, a small server that tells devices where the others are, and sometimes a *relay* to pass messages on. Hearth uses Holochain's public ones, which are meant for developers. They cannot read the contest or change it, but they are a weak spot: if they are down, new phones cannot join.

**Is something better coming?** Partly. Holochain has an open design item for phones finding each other on the same Wi-Fi ([kitsune2 #497](https://github.com/holochain/kitsune2/issues/497)), but its description still says "TODO" and it has no date. Lightningrod Labs already make a version that does this, kept up to date (0.7.2, 12 December). Hearth tested an earlier one on two computers: with the internet unplugged, they found each other in about a minute. It cannot talk to ordinary Holochain, which matters little here, because each contest is its own small group.

**So:** start with the ordinary introducer, let people choose a different one, and test the same-Wi-Fi version early. A village hall with poor signal is exactly where it helps. Judges in different places would still need an introducer.

## Problems to solve

- **Sleeping phones.** Sealing and opening need the phones awake. For a contest in one room that is reasonable: the app says "keep this open". Afterwards every phone has a full copy.
- **A judge leaves or a phone dies.** The rest must be able to finish. See the [quiet-phone plan](JUDGING_APP_QUIET_PHONE_PLAN.md).
- **Lost phone.** Sealed scores are private to that phone, and Holochain's own restore does not bring them back. The judge needs a receipt they can save.
- **An organiser with fake judges.** The app cannot tell who is real. Showing everyone the same list before scoring is the defence.
- **Judges are not outsiders.** Say "checked by every judge's phone", never "independently verified".
- **3 to 10 judges.** Three is a placeholder, not a calculated number. Ten covers nearly every real panel; the reasons are in the [judging-app notes](../judging-app/README.md).

## Build order: stop at any step that fails

1. **Three pretend phones on the PC** play a whole contest with no server of ours. Uses what we have.
2. **The new module and screens**, on the PC, including the cheating games.
3. **One real phone plus the PC**, using Hearth's Android build.
4. **Same Wi-Fi, internet unplugged**, using the Lightningrod version.
5. **A download on GitHub**, like Hearth. Free.
6. **Play Store**, only if people use the download.

## Costs

Steps 1 to 5 cost nothing. The Play Store charges [US$25 once](https://support.google.com/googleplay/android-developer/answer/6112435), and newer personal accounts must first have [12 testers signed up for 14 days in a row](https://support.google.com/googleplay/android-developer/answer/14151465). That is the hard part, so it comes last.

## Not known yet

- Whether ValiChord's rules run fast enough on a cheap phone.
- How much battery and storage a contest uses.
- Whether strangers want it. The web page is the cheap way to find out.
