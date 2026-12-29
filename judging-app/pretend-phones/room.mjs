/**
 * The room: switches pretend phones on, points cameras at the QR code, presses
 * buttons and reads screens. It carries no scores and no results.
 *
 *   node room.mjs <run folder> <game> [game ...]
 *
 * games: honest | wrong winner | swap a judge | two stories (organiser cheats)
 *        changes mind | two answers (a judge cheats)
 *        goes quiet | peek and vanish | two go quiet | wrong piece (after locking)
 *        dies locked (really switched off, before opening its scores; last only)
 *        phone dies (the same, after opening them; last only)
 *
 *        quiet then finish | comes back late | late and different | seals and stops, finish
 *        opens and stops, finish | saves and stops, finish | half heard, finish
 *          (the others tap to finish without the last judge)
 *        one then another, finish (two judges, one after the other; needs JUDGES=5)
 *        stops before saving (Judge 1 stops just before writing the record; nobody needs to tap)
 *        slow but here (the last judge checks 22 seconds late; nobody may be offered the tap)
 *        quiet, one will not tap (only Judge 1 taps)
 *        dies then finish (really switched off after opening its scores; last only)
 *
 *        two go quiet, decided, finish (two sheets stay shut but cannot change the winner; needs JUDGES=5)
 *        wrong piece, decided, finish (one sheet stays shut but cannot change the winner)
 *          In both, the organiser is told the winner is certain and presses "finish now".
 *        two go quiet, decided, wait (the organiser does not press it: nothing may be announced)
 *        two go quiet, decided, come back (the organiser waits, both return: a full result)
 *        two go quiet, decided, last second, finish (a missing sheet reaches one phone just as the organiser finishes)
 *        hides a sheet (the organiser says an opened sheet stayed shut)
 *
 *        weights (three weighted criteria)
 *        weights, changes a weight | weights, drops them | weights, wrong sums | shuffles entries (organiser cheats)
 *        two go quiet, weights, decided, finish (needs JUDGES=5)
 *        places (scores out of ten, awarding 1st, 2nd and 3rd) | picks (judges choose a 1st, 2nd and 3rd)
 *        picks, own points (5, 3 and 1 instead of 3, 2 and 1)
 *        picks, wrong order | picks, fewer places | picks, changes the points (organiser cheats)
 *        wrong piece, picks, decided, finish (1st is certain, 2nd and 3rd are not; needs JUDGES=5)
 *        sits out (Judge 2 sits out Lemon, which wins on average but not on total)
 *        sits out, drops it | sits out, wrong winner (organiser cheats) | sits out, too few left (stops before opening; JUDGES=3)
 *        two go quiet, sits out, decided, finish (needs JUDGES=5)
 *
 *        olympic (half points, highest and lowest left out, a tie settled by most top marks, comments; needs JUDGES=5)
 *        olympic, drops nothing | olympic, forgets the tie-break (organiser cheats; JUDGES=5)
 *
 *        one disagrees (Judge 1 says its check disagrees, though its record says otherwise: no signature, and caught)
 *        signs something else (Judge 1 signs a different result)
 *
 * JUDGES=5 changes the number of judges (default 3). JUDGES=10 runs 11 copies of Holochain: allow 5 GB of free memory.
 *
 * Needs: HOLOCHAIN_BIN   folder with holochain and kitsune2-bootstrap-srv
 *        CLIENT_MODULES  a node_modules folder with @holochain/client
 *        COURIER_WASM    the built courier module
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url)), REPO = path.resolve(HERE, '../..'), DEMO = `${REPO}/demo`;
const { HOLOCHAIN_BIN: BIN, CLIENT_MODULES, COURIER_WASM } = process.env;
const [runArg, ...games] = process.argv.slice(2);
if (!BIN || !CLIENT_MODULES || !COURIER_WASM || !runArg || !games.length) {
  console.error('See the top of room.mjs for what to give it.');
  process.exit(2);
}
const RUN = path.resolve(runArg), JUDGES = Number(process.env.JUDGES ?? 3), LAST = `Judge ${JUDGES}`;
if (fs.existsSync(RUN)) { console.error('That run folder already exists; use a new name.'); process.exit(2); }
fs.mkdirSync(RUN, { recursive: true });

import { checkSigned } from '../signed-result.mjs';

const T0 = Date.now(), seen = [];
const ALL = JUDGES + 1, count = ev => seen.filter(e => e.ev === ev).length;
const bootLog = fs.openSync(`${RUN}/boot.log`, 'a');
const introducer = spawn(`${BIN}/kitsune2-bootstrap-srv.exe`, ['--listen', '127.0.0.1:9100'], { stdio: ['ignore', bootLog, bootLog], windowsHide: true });

const phones = Array.from({ length: JUDGES + 1 }, (_, i) => {
  const d = `${RUN}/p${i}`;
  fs.mkdirSync(d);
  for (const f of fs.readdirSync(DEMO).filter(f => /\.(mjs|yaml)$/.test(f))) fs.copyFileSync(`${DEMO}/${f}`, `${d}/${f}`);
  fs.symlinkSync(CLIENT_MODULES, `${d}/node_modules`, 'junction');
  fs.writeFileSync(`${d}/cc.yaml`, fs.readFileSync(`${d}/conductor-config-node.yaml`, 'utf8')
    // Holochain waits 60 seconds for a phone that has died before asking another. In a room of phones that is far too long.
    .replace(/^network:\r?$/m, 'network:\n  request_timeout_s: 15')
    .replaceAll('__BOOTSTRAP_URL__', 'http://127.0.0.1:9100').replaceAll('__ADMIN_PORT__', String(4600 + i)));
  const phone = spawn('node', [`${HERE}/phone.mjs`, i ? 'validator' : 'researcher', String(i), d, BIN, `${REPO}/valichord/workdir`, COURIER_WASM],
    { stdio: ['pipe', 'pipe', fs.openSync(`${d}/err.log`, 'a')], windowsHide: true });
  readline.createInterface({ input: phone.stdout }).on('line', line => {
    const e = JSON.parse(line); seen.push(e);
    const { at, who, ev, invite, cid, ...x } = e;
    console.log(((at - T0) / 1000).toFixed(1).padStart(6), who.padEnd(10), ev, Object.keys(x).length ? JSON.stringify(x) : '');
  });
  phone.stdin.on('error', () => {}); // a phone that died
  return phone;
});
const press = (i, x) => phones[i].stdin.write(`${JSON.stringify(x)}\n`);
let joining = true;
async function wait(f, ms) {
  for (const t = Date.now(); Date.now() - t < ms;) {
    const x = f(); if (x) return x;
    if (joining && count('FAULT')) return null;
    await new Promise(r => setTimeout(r, 50));
  }
  return null;
}
function end(code) {
  phones.forEach((_, i) => { try { press(i, { off: 1 }); } catch { /* already off */ } });
  setTimeout(() => { introducer.kill(); process.exit(code); }, 2000);
}

// One PC plays every phone, so more than five judges need longer, and join one at a time.
const SLOW = JUDGES > 5 ? 3 : 1, AT_ONCE = JUDGES > 5 ? 1 : JUDGES;
await wait(() => count('switched on') === ALL, 150000 * SLOW);
press(0, { scan: { seed: `phones-${crypto.randomUUID()}` } });
const qr = await wait(() => seen.find(e => e.ev === 'QR'), 150000 * SLOW);
for (let i = 1; qr && i <= JUDGES; i++) {
  press(i, { scan: qr.invite });
  if (i % AT_ONCE === 0 && i < JUDGES && !await wait(() => count('sees judge') >= i, 200000)) break;
}
if (!qr || !await wait(() => count('sees judge') >= JUDGES, 200000)) { console.log('NOT ALL JOINED'); end(1); }
else {
  joining = false;
  // The quiet judge's scores must be in the totals every living phone agrees with.
  const CRITERIA = [{ name: 'Taste', weight: 50 }, { name: 'Looks', weight: 30 }, { name: 'Originality', weight: 20 }];
  const fullTotals = (cid, weighted) => [0, 1, 2, 3].map(j => phones.slice(1).reduce((t, _, n) => t
    + (weighted ? CRITERIA : [{ weight: 1 }]).reduce((p, { weight }, c) => p + weight * (((n + 1) * 3 + j * 2 + c + cid.length) % 6 + 4), 0), 0));
  const countedAnyway = s => s.checks.length === JUDGES - 1 && s.checks.every(c => c.outcome === 'Reproduced' && String(c.totals) === String(s.full))
    && s.quick === 0 && s.incomplete === JUDGES && s.waiting.length === JUDGES && s.waiting.every(w => w === LAST);
  // Everyone still there shows the same shortened check, and the record itself says how many checked.
  // `out` judges are left off the record; `counted` of those had already checked, so the quick result still counts them.
  const finished = (s, phonesLeft, out = 1, counted = 0) => s.quicks.length === phonesLeft && !s.faults && !s.caught && !s.incomplete && s.results === phonesLeft && s.same
    && s.records.every(r => r.outcome === 'Reproduced' && r.checkers === JUDGES - out && r.asked === JUDGES - out)
    && s.quicks.every(q => q.agreed && (q.by ?? JUDGES) === JUDGES - out + counted && (counted || (q.of === JUDGES && q.without.includes(LAST))) && q.outcomes.every(o => o === 'Reproduced'))
    && s.checks.every(c => String(c.totals) === String(s.full));
  // A winner is named with sheets still shut: marked as partial on every phone and on the record.
  const decided = (s, shut, marks = 10, open = JUDGES - shut) => { const left = ALL - shut; return s.quicks.length === left && s.results === left && s.same && !s.faults && !s.caught && !s.noResult.length
    && s.records.length === left && s.records.every(r => r.outcome === 'PartiallyReproduced' && r.checkers === JUDGES - shut)
    && s.quicks.every(q => q.agreed && q.outcomes.every(o => o === 'PartiallyReproduced'))
    && s.checks.length === JUDGES - shut && s.checks.every(c => c.totals[0] === open * marks); };
  const lateShown = (s, outcome, agrees) => finished(s, ALL) && s.late.length === ALL && s.late.every(l => l.name === LAST && l.outcome === outcome && l.agrees === agrees);
  // Every phone still there ends up showing the same count, and its saved file passes with no network at all.
  const signedBy = (s, n, phonesLeft = ALL, bad = []) => s.signed.length === phonesLeft && s.signed.every(e => e.n === n && e.of === JUDGES && String(e.bad) === String(bad)
    // The share page, given this phone's link, must add up every score; and must refuse a result nobody would sign.
    && (n ? e.page === `${n} signed, scores added up` : !/added up/.test(e.page)))
    && s.signedFiles.length >= phonesLeft && s.signedFiles.filter(f => f.signed?.length === n && f.of === JUDGES).length >= phonesLeft;
  // What each game must end in. Anything else is a failure.
  const expected = {
    honest: s => s.results === ALL && s.quick === ALL && s.same && !s.caught && !s.refused && !s.missed.length && !s.buttons && signedBy(s, JUDGES),
    // Its engine still records what its check really found, so every phone also catches it saying two things.
    'one disagrees': s => s.results === ALL && s.same && s.caught === ALL && s.why.every(w => /differs.* by Judge 1$/.test(w)) && !s.faults && s.quicks.every(q => !q.agreed) && signedBy(s, JUDGES - 1) && s.signed.every(e => e.missing.join() === 'Judge 1'),
    'signs something else': s => s.results === ALL && s.same && !s.faults && signedBy(s, JUDGES - 1, ALL, ['Judge 1']),
    'slow but here': s => expected.honest(s) && s.waiting.length >= JUDGES,
    'wrong winner': s => s.results === ALL && s.quick === ALL && s.same && s.outcomes.every(o => o === 'FailedToReproduce') && signedBy(s, 0),
    'swap a judge': s => s.refused === JUDGES && s.results === 0 && s.quick === 0,
    'two stories': s => s.caught >= JUDGES && s.results === 0 && s.quick === 0,
    'changes mind': s => s.caught >= ALL - 1 && s.quick <= 1,
    'two answers': s => s.results === ALL && s.caught === 1,
    'phone dies': s => s.quick === 0 && s.incomplete === JUDGES && s.missed.every(n => n === 1)
      && s.waiting.length === JUDGES && s.waiting.every(w => w === LAST),
    'goes quiet': s => countedAnyway(s),
    'dies locked': s => countedAnyway(s) && s.missed.length >= JUDGES && s.missed.every(n => n === 1),
    'peek and vanish': s => countedAnyway(s),
    'quiet then finish': s => finished(s, JUDGES) && signedBy(s, JUDGES - 1, JUDGES) && !s.late.length,
    'dies then finish': s => finished(s, JUDGES) && !s.late.length,
    'seals and stops, finish': s => finished(s, JUDGES) && !s.late.length,
    'opens and stops, finish': s => finished(s, JUDGES, 1, 1) && !s.late.length,
    'saves and stops, finish': s => finished(s, JUDGES, 1, 1) && !s.late.length,
    'half heard, finish': s => finished(s, JUDGES) && s.late.length === 1,
    'one then another, finish': s => finished(s, JUDGES - 1, 2, 1) && !s.late.length,
    'stops before saving': s => s.results === JUDGES && s.same && !s.caught && !s.faults && !s.buttons && s.records.every(r => r.checkers === JUDGES),
    'comes back late': s => lateShown(s, 'Reproduced', true),
    'late and different': s => lateShown(s, 'UnableToAssess', false),
    'quiet, one will not tap': s => s.quick === 0 && s.incomplete === JUDGES && s.taps.length === 1 && s.taps[0].stillToTap.length === JUDGES - 2 && !s.results,
    'two go quiet, decided, finish': s => decided(s, 2) && signedBy(s, JUDGES - 2, ALL - 2),
    'wrong piece, decided, finish': s => decided(s, 1),
    'two go quiet, weights, decided, finish': s => decided(s, 2, 1000),
    'two go quiet, decided, last second, finish': s => s.results === JUDGES - 1 && s.same && !s.faults && !s.caught
      && s.quicks.length === JUDGES - 1 && s.quicks.every(q => q.agreed && !q.outcomes.includes('FailedToReproduce'))
      && s.checks.length === JUDGES - 2 && new Set(s.checks.map(c => `${c.outcome} ${c.totals}`)).size === 1,
    'two go quiet, decided, wait': s => s.decided === JUDGES - 1 && !s.checks.length && !s.results && !s.quick && !s.faults && !s.noResult.length,
    'two go quiet, decided, come back': s => s.results === ALL && s.quick === ALL && s.same && !s.faults && !s.caught && s.decided === JUDGES - 1
      && s.outcomes.every(o => o === 'Reproduced') && s.records.every(r => r.outcome === 'Reproduced' && r.checkers === JUDGES),
    'sits out': s => expected.honest(s) && s.checks.length === JUDGES && s.checks.every(c => c.outcome === 'Reproduced' && c.winner === 0
      && String(c.totals) === String([9 * (JUDGES - 1), 7 * JUDGES, 3 * JUDGES, JUDGES])),
    'sits out, drops it': s => expected['weights, changes a weight'](s),
    'sits out, wrong winner': s => expected['wrong winner'](s),
    'sits out, too few left': s => s.refused === ALL && s.opened === 0 && !s.faults && !s.results && !s.quick,
    'two go quiet, sits out, decided, finish': s => decided(s, 2) && s.checks.every(c => c.winner === 0),
    places: s => expected.weights(s) && s.checks.every(c => c.order.length === 3 && c.order.every((e, i) => !i || c.totals[c.order[i - 1]] >= c.totals[e])),
    // All but Judge 1 pick Carrot, Lemon, Ginger; Judge 1 picks Lemon, Carrot, Ginger.
    picks: s => expected.honest(s) && s.checks.length === JUDGES && s.checks.every(c => c.outcome === 'Reproduced'
      && String(c.totals) === String([3 + 2 * (JUDGES - 1), 2 + 3 * (JUDGES - 1), 0, JUDGES]) && String(c.order) === '1,0,3'),
    'picks, own points': s => expected.honest(s) && s.checks.length === JUDGES && s.checks.every(c => c.outcome === 'Reproduced'
      && String(c.totals) === String([5 + 3 * (JUDGES - 1), 3 + 5 * (JUDGES - 1), 0, JUDGES]) && String(c.order) === '1,0,3'),
    'picks, changes the points': s => expected['weights, changes a weight'](s),
    'picks, wrong order': s => expected['wrong winner'](s),
    'picks, fewer places': s => expected['weights, changes a weight'](s),
    'wrong piece, picks, decided, finish': s => decided(s, 1, 3) && s.checks.every(c => String(c.order) === '0') && s.certain === '1 of 3',
    weights: s => expected.honest(s) && s.outcomes.every(o => o === 'Reproduced') && s.checks.length === JUDGES && s.checks.every(c => String(c.totals) === String(s.full)),
    'weights, changes a weight': s => s.refused === JUDGES && s.results === 0 && s.quick === 0,
    'weights, drops them': s => expected['weights, changes a weight'](s),
    'shuffles entries': s => expected['weights, changes a weight'](s),
    'weights, wrong sums': s => expected['wrong winner'](s),
    // Marks out of 20, shown halved. Lemon and Carrot are level without their ends; Lemon has a 20.
    olympic: s => expected.honest(s) && s.checks.length === JUDGES && s.checks.every(c => c.outcome === 'Reproduced' && String(c.order) === '0,1,2'
      && c.totals[0] === c.totals[1] && c.totals[0] === 15 * (JUDGES - 2)) && s.comments === JUDGES,
    'olympic, drops nothing': s => expected['wrong winner'](s),
    'olympic, forgets the tie-break': s => expected['wrong winner'](s),
    'hides a sheet': s => s.results === ALL && s.quick === ALL && s.outcomes.every(o => o === 'FailedToReproduce'),
    'two go quiet': s => s.noResult.length === JUDGES - 1 && s.noResult.every(e => e.shut.length === 2 && !e.blamed.length) && !s.checks.length,
    'wrong piece': s => s.noResult.length === JUDGES && s.noResult.every(e => e.shut.join() === LAST && e.blamed.join() === 'Judge 1') && !s.checks.length,
  };
  let failed = 0;
  for (const game of games) {
    const dying = /dies/.test(game);
    const cid = `c-${crypto.randomBytes(4).toString('hex')}`;
    phones.forEach((_, i) => press(i, { trick: game }));
    if (dying) press(JUDGES, { dies: 1 });
    press(0, { cid, start: ['Lemon', 'Carrot', 'Plum', 'Ginger'], rules: { ...(/weights/.test(game) && { criteria: CRITERIA }), ...(/picks/.test(game) && { picks: /own points/.test(game) ? [5, 3, 1] : [3, 2, 1] }), ...(/picks|places/.test(game) && { places: 3 }), ...(/sits out/.test(game) && { sitOut: true }), ...(/^olympic/.test(game) && { places: 3, scale: { top: 20, per: 2 }, drop: true, tieBreak: 'countback', notes: true }) } });
    const of = ev => seen.filter(e => e.cid === cid && e.ev === ev);
    // A phone that stopped may have shown a result before it did. Only the others are marked.
    const stillOn = e => !of('goes quiet').some(q => q.who === e.who);
    const silent = /quiet|vanish|wrong piece/.test(game);
    const taps = /finish|late|tap/.test(game), tapped = new Set();
    const pressButtons = () => of('button').filter(e => !tapped.has(e.who + e.finishWithout) && (game !== 'quiet, one will not tap' || e.who === 'Judge 1'))
      .forEach(e => { tapped.add(e.who + e.finishWithout); press(Number(e.who.split(' ')[1]), { tap: 1, cid }); });
    const left = /late/.test(game) ? ALL : /^one then|^two go quiet, [dsw]/.test(game) ? JUDGES - 1 : JUDGES;
    const choose = () => of('already decided').filter(e => e.choice && !tapped.has('choice')).forEach(() => { tapped.add('choice'); press(0, { finishNow: 1, cid }); });
    const settled = () => (taps && (pressButtons(), choose()), (taps || game === 'stops before saving') && of('has the result').length >= left && (left < ALL || of('late check').length >= ALL)) || (silent ? of('quick result INCOMPLETE').length >= JUDGES || of('NO RESULT').length >= (game === 'two go quiet' ? JUDGES - 1 : JUDGES) : false)
      || (!silent && !dying && of('FAULT').length) || of('has the result').length === ALL || of('REFUSED').length === ALL || (!silent && of('STOPPED').length)
      || (/decided, wait/.test(game) && of('already decided').length >= left && Date.now() - of('already decided').at(-1).at > 12000)
      || (game === 'two stories' && of('CAUGHT').length === ALL)
      || (of('quick result INCOMPLETE').length >= JUDGES && (game === 'phone dies' || of('could not reach').length >= JUDGES));
    await wait(settled, 100000 * SLOW);
    await new Promise(r => setTimeout(r, 300));
    const start = of('announces')[0]?.at, last = ev => (start && of(ev).length === ALL ? ((of(ev).at(-1).at - start) / 1000).toFixed(1) : null);
    const files = phones.map((_, i) => { try { return fs.readFileSync(`${RUN}/p${i}/result-${cid}.json`, 'utf8'); } catch { return null; } }).filter(Boolean);
    const signedFiles = await Promise.all(phones.map(async (_, i) => { try { return await checkSigned(JSON.parse(fs.readFileSync(`${RUN}/p${i}/signed-${cid}.json`, 'utf8'))); } catch { return null; } }));
    const s = { signedFiles: signedFiles.filter(Boolean), signed: [...new Map(of('signed').filter(stillOn).map(e => [e.who, e])).values()], opened: of('checks').length + of('announces').length, full: fullTotals(cid, /weights/.test(game)), decided: of('already decided').length, certain: of('already decided').map(e => `${e.certain} of ${e.places}`)[0], checks: of('checks'), noResult: of('NO RESULT'), quick: of('quick result').length, results: files.length, same: new Set(files).size === 1, caught: of('CAUGHT').length, why: of('CAUGHT').map(e => e.why),
      quicks: [...new Map(seen.filter(e => e.cid === cid && stillOn(e) && /^quick result( changed)?$/.test(e.ev)).map(e => [e.who, e])).values()], records: of('has the record'), late: of('late check').filter(stillOn), taps: of('taps finish'), buttons: of('button').length, faults: of('FAULT').length,
      comments: of('checks').filter(e => e.comments === JUDGES).length, refused: of('REFUSED').length, incomplete: of('quick result INCOMPLETE').length, waiting: of('waiting for').map(e => e.names.join('+')), missed: of('could not reach').map(e => e.n), outcomes: of('quick result').flatMap(e => e.outcomes) };
    const ok = expected[game]?.(s) && !(of('FAULT').length && !(silent || dying || game === 'two stories'));
    if (!ok) failed++;
    console.log(`=== ${ok ? 'PASS' : 'FAIL'} ${game}: ${JSON.stringify({ ...s, outcomes: undefined, signedFiles: undefined, signed: s.signed.map(e => `${e.n} of ${e.of}`).join(', '), checks: s.checks.length, quicks: undefined, records: undefined, late: s.late.length, taps: s.taps.length, noResult: s.noResult.map(({ shut, blamed }) => ({ shut, blamed })) })} quick ${last('quick result') ?? '-'}s, record ${last('has the record') ?? '-'}s after the announcement`);
  }
  end(failed ? 1 : 0);
}
