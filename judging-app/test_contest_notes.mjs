// Run: node --test judging-app/test_contest_notes.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fingerprint, checkContest } from '../demo/contest-check.mjs';
import { newContest, hear, sealAnswer, allAnswersSealed, quickResult, waitingFor, differsFromRecord,
  finishedWithout, canFinishWithout, finishNote, stillToTap, stillThere, QUIET_MS, STALL_MS, secondList, checkers, announceWithout, passOnNotes, rebuildSheets,
  allClosed, announceAll, cardProblem, closeSheets, listIsAsAgreed, lockSheet, sheetsToCheck, sittingOut, tooFewJudges, sayAgain, inContest,
  holdingNote, leaveAnswer, leaveProblem, moveProblem, mustWait, nextCard, stillToAgree } from './contest-notes.mjs';

const card = { cid: 'c', entries: ['x', 'y'], judges: ['a', 'b', 'c'].map(k => ({ key: k, name: `Judge ${k}` })) };
const said = { totals: [3, 2], winner: 0 };

/** Three phones that have all heard the contest, and each judge's notes. */
async function setUp({ saidTo = {}, outcomes = {} } = {}) {
  const phones = {}, notes = {};
  for (const k of ['a', 'b', 'c']) {
    const g = phones[k] = newContest();
    hear(g, 'org', { t: 'roster', card });
    hear(g, 'org', { t: 'list', list: { entries: ['x', 'y'] } });
    hear(g, 'org', { t: 'announce', said: saidTo[k] ?? said });
    notes[k] = await sealAnswer(g, 'c', k, outcomes[k] ?? 'Reproduced');
  }
  return { phones, notes, g: phones.a };
}
const sealAll = (g, notes) => Object.entries(notes).forEach(([k, n]) => hear(g, k, n.lockNote));
const saved = (g, keys, step, round = 0) => keys.forEach(k => hear(g, k, { t: 'saved', round, step }));
const openAll = (g, notes) => Object.entries(notes).forEach(([k, n]) => hear(g, k, n.openNote));

test('all sealed, all opened, all the same', async () => {
  const { g, notes } = await setUp();
  sealAll(g, notes); openAll(g, notes);
  assert.deepEqual(await quickResult(g, 'c'), { state: 'checked', agreed: true, outcomes: Array(3).fill('Reproduced') });
});

test('an answer may not be opened until every seal is held', async () => {
  const { g, notes } = await setUp();
  hear(g, 'a', notes.a.lockNote); hear(g, 'b', notes.b.lockNote);
  assert.equal(allAnswersSealed(g), false);
  hear(g, 'c', notes.c.lockNote);
  assert.equal(allAnswersSealed(g), true);
});

test('a missing judge is never papered over', async () => {
  const { g, notes } = await setUp();
  sealAll(g, notes); hear(g, 'a', notes.a.openNote); hear(g, 'b', notes.b.openNote);
  assert.deepEqual(await quickResult(g, 'c'), { state: 'waiting', sealed: 3, opened: 2, of: 3 });
});

test('a phone names who it is waiting for, step by step', async () => {
  const { notes } = await setUp(), g = newContest(), all = ['a', 'b', 'c'];
  assert.equal(waitingFor(g), null);
  hear(g, 'org', { t: 'roster', card });
  assert.deepEqual(waitingFor(g).names, ['Judge a', 'Judge b', 'Judge c']);
  for (const k of ['a', 'b']) hear(g, k, { t: 'lock', f: 'f' });
  hear(g, 'stranger', { t: 'lock', f: 'f' });
  assert.deepEqual(waitingFor(g), { names: ['Judge c'], step: 'to lock their scores' });
  hear(g, 'c', { t: 'lock', f: 'f' });
  for (const k of ['a', 'c', 'org']) hear(g, k, { t: 'holding', seen: 's' });
  assert.deepEqual(waitingFor(g), { names: ['Judge b'], step: 'to confirm the locks' });
  hear(g, 'b', { t: 'holding', seen: 's' });
  assert.deepEqual(waitingFor(g), { names: ['the organiser'], step: 'to publish the locked list' });
  hear(g, 'org', { t: 'list', list: { entries: ['x', 'y'] } });
  for (const k of ['a', 'c']) hear(g, k, { t: 'sheet', sheet: {} });
  assert.deepEqual(waitingFor(g), { names: ['Judge b'], step: 'to open their scores' });
  hear(g, 'b', { t: 'sheet', sheet: {} });
  assert.deepEqual(waitingFor(g), { names: ['the organiser'], step: 'to announce the result' });
  hear(g, 'org', { t: 'announce', said });
  for (const k of ['a', 'b']) hear(g, k, notes[k].lockNote);
  assert.deepEqual(waitingFor(g), { names: ['Judge c'], step: 'to check the result' });
  hear(g, 'c', notes.c.lockNote); for (const k of ['b', 'c']) hear(g, k, notes[k].openNote);
  assert.deepEqual(waitingFor(g), { names: ['Judge a'], step: 'to open their check' });
  hear(g, 'a', notes.a.openNote);
  saved(g, ['a', 'c'], 'sealed');
  assert.deepEqual(waitingFor(g), { names: ['Judge b'], step: 'to save their check' });
  saved(g, ['b'], 'sealed'); saved(g, ['a', 'b'], 'opened');
  assert.deepEqual(waitingFor(g), { names: ['Judge c'], step: 'to finish the record' });
  saved(g, ['c'], 'opened');
  assert.equal(waitingFor(g), null);
});

test('changing an answer after seeing the others is caught', async () => {
  const { g, notes } = await setUp();
  sealAll(g, notes); hear(g, 'a', notes.a.openNote); hear(g, 'b', notes.b.openNote);
  hear(g, 'c', { t: 'answer', answer: { ...notes.c.openNote.answer, outcome: 'FailedToReproduce' } });
  const r = await quickResult(g, 'c');
  assert.equal(r.state, 'caught'); assert.match(r.why, /Judge c opened a different answer/);
});

test('one judge cannot copy another judge\'s seal and answer', async () => {
  const { g, notes } = await setUp();
  hear(g, 'a', notes.a.lockNote); hear(g, 'b', notes.b.lockNote); hear(g, 'c', notes.b.lockNote);
  hear(g, 'a', notes.a.openNote); hear(g, 'b', notes.b.openNote); hear(g, 'c', notes.b.openNote);
  assert.equal((await quickResult(g, 'c')).state, 'caught');
});

test('an organiser who tells judges different results is caught before any answer opens', async () => {
  const { g, notes } = await setUp({ saidTo: { c: { totals: [2, 3], winner: 1 } } });
  sealAll(g, notes);
  const r = await quickResult(g, 'c');
  assert.equal(r.state, 'caught'); assert.match(r.why, /different results/);
});

test('disagreement is shown, not hidden', async () => {
  const { g, notes } = await setUp({ outcomes: { b: 'FailedToReproduce' } });
  sealAll(g, notes); openAll(g, notes);
  const r = await quickResult(g, 'c');
  assert.equal(r.state, 'checked'); assert.equal(r.agreed, false);
});

test('first word counts, and strangers and impostors are ignored', async () => {
  const { g, notes } = await setUp();
  hear(g, 'stranger', { t: 'announce', said: { totals: [0, 9], winner: 1 } });
  hear(g, 'stranger', { t: 'list', list: { entries: ['z'] } });
  hear(g, 'org', { t: 'announce', said: { totals: [0, 9], winner: 1 } });
  hear(g, 'stranger', notes.a.lockNote); hear(g, 'stranger', notes.a.openNote);
  assert.deepEqual(g.said, said);
  sealAll(g, notes); openAll(g, notes);
  assert.equal((await quickResult(g, 'c')).state, 'checked');
  hear(g, 'c', { t: 'answer', answer: { outcome: 'FailedToReproduce' } });
  assert.equal((await quickResult(g, 'c')).agreed, true);
});

test('junk notes do not crash a phone', async () => {
  const { g, notes } = await setUp();
  for (const junk of [null, 7, {}, { t: 'nonsense' }, { t: 'answer' }, { t: 'answer-lock' }]) hear(g, 'c', junk);
  hear(g, 'a', notes.a.lockNote); hear(g, 'b', notes.b.lockNote);
  assert.notEqual((await quickResult(g, 'c')).state, 'checked');
});

test('the permanent record is compared with the quick answers', async () => {
  const { g, notes } = await setUp();
  sealAll(g, notes); openAll(g, notes);
  assert.deepEqual(differsFromRecord(g, { a: 'Reproduced', b: 'Reproduced', c: 'Reproduced' }), []);
  assert.deepEqual(differsFromRecord(g, { a: 'Reproduced', b: 'FailedToReproduce' }), ['Judge b', 'Judge c']);
});

// ── Finishing without a quiet phone ─────────────────────────────────────────

/** Phone a, with judges a and b sealed and c quiet. */
async function cQuiet(options) {
  const x = await setUp(options);
  for (const k of ['a', 'b']) hear(x.g, k, x.notes[k].lockNote);
  return { ...x, tap: (k, without = ['c'], n = 1) => hear(x.g, k, { t: 'finish', without, n }) };
}

test('finishing without a judge takes a tap from every remaining judge', async () => {
  const { g, notes, tap } = await cQuiet();
  assert.deepEqual(canFinishWithout(g, 'a').names, ['Judge c']);
  hear(g, 'a', finishNote(g, 'a'));
  assert.deepEqual(finishedWithout(g), []); assert.equal(allAnswersSealed(g), false);
  assert.deepEqual(stillToTap(g, 'a'), ['Judge b']);
  tap('org'); tap('stranger'); tap('c');
  assert.deepEqual(finishedWithout(g), []);
  tap('b');
  assert.deepEqual(finishedWithout(g), ['c']); assert.equal(allAnswersSealed(g), true); assert.deepEqual(stillToTap(g, 'a'), []);
  for (const k of ['a', 'b']) hear(g, k, notes[k].openNote);
  assert.deepEqual(await quickResult(g, 'c'), { state: 'checked', agreed: true, outcomes: Array(2).fill('Reproduced'), without: ['Judge c'], by: 2, of: 3, late: [] });
  for (const k of ['a', 'b', 'c', 'org']) for (const t of ['lock', 'holding', 'sheet']) hear(g, k, { t, f: 'f', seen: 's', sheet: {} });
  for (const step of ['sealed', 'opened']) saved(g, ['a', 'b'], step, 1);
  assert.equal(waitingFor(g), null); assert.equal(canFinishWithout(g, 'a'), null);
});

test('there is no button while nobody is missing, or before my own check is sealed', async () => {
  const { g, notes } = await setUp();
  hear(g, 'b', notes.b.lockNote);
  assert.equal(canFinishWithout(g, 'a'), null); assert.equal(finishNote(g, 'a'), null);
  sealAll(g, notes); openAll(g, notes);
  for (const step of ['sealed', 'opened']) saved(g, ['a', 'b', 'c'], step);
  assert.equal(canFinishWithout(g, 'a'), null);
});

test('a judge who sealed but never opened can also be left out', async () => {
  const { g, notes, tap } = await cQuiet();
  hear(g, 'c', notes.c.lockNote);
  for (const k of ['a', 'b']) hear(g, k, notes[k].openNote);
  assert.deepEqual(canFinishWithout(g, 'a').names, ['Judge c']);
  tap('a'); tap('b');
  assert.equal((await quickResult(g, 'c')).by, 2);
});

test('a late check is shown but cannot change the result', async () => {
  const { g, notes, tap } = await cQuiet({ outcomes: { c: 'FailedToReproduce' } });
  tap('a'); tap('b');
  for (const k of ['a', 'b', 'c']) { hear(g, k, notes[k].lockNote); hear(g, k, notes[k].openNote); }
  const r = await quickResult(g, 'c');
  assert.equal(r.agreed, true); assert.equal(r.by, 2);
  assert.deepEqual(r.late, [{ name: 'Judge c', outcome: 'FailedToReproduce', agrees: false }]);
});

test('a late judge who was told a different result says so', async () => {
  const { g, notes, tap } = await cQuiet({ saidTo: { c: { totals: [2, 3], winner: 1 } } });
  tap('a'); tap('b'); openAll(g, notes); hear(g, 'c', notes.c.lockNote);
  const r = await quickResult(g, 'c');
  assert.equal(r.state, 'checked'); assert.match(r.late[0].problem, /told a different result/);
});

test('disagreement among those who remain still shows', async () => {
  const { g, notes, tap } = await cQuiet({ outcomes: { b: 'FailedToReproduce' } });
  tap('a'); tap('b'); for (const k of ['a', 'b']) hear(g, k, notes[k].openNote);
  assert.equal((await quickResult(g, 'c')).agreed, false);
});

test('junk taps are ignored', async () => {
  const { g, tap } = await cQuiet();
  for (const w of [null, 'c', [], ['b'], ['c', 'nobody'], ['c', 'c'], ['a', 'b', 'c']]) { tap('a', w, 1); tap('b', w, 1); assert.deepEqual(finishedWithout(g), []); g.taps = {}; }
  hear(g, 'a', { t: 'finish', without: ['c'] });
  assert.deepEqual(g.taps, {});
});

/** Five judges; `quiet` have not sealed. */
function five(quiet) {
  const g = newContest(), keys = ['a', 'b', 'c', 'd', 'e'];
  hear(g, 'org', { t: 'roster', card: { cid: 'c', judges: keys.map(k => ({ key: k, name: k })) } });
  hear(g, 'org', { t: 'announce', said });
  for (const k of keys) if (!quiet.includes(k)) hear(g, k, { t: 'answer-lock', f: k });
  return g;
}

test('more than half the judges must remain', () => {
  assert.deepEqual(canFinishWithout(five(['d', 'e']), 'a').without, ['d', 'e']);
  const g = five(['c', 'd', 'e']);
  assert.equal(canFinishWithout(g, 'a'), null);
  for (const k of ['a', 'b']) hear(g, k, { t: 'finish', without: ['c', 'd', 'e'], n: 1 });
  assert.deepEqual(finishedWithout(g), []);
});

test('judges can tap again when somebody else goes quiet, in any arrival order', () => {
  const g = five(['e']);
  for (const k of ['a', 'b', 'c', 'd']) hear(g, k, { t: 'finish', without: ['e'], n: 1 });
  assert.deepEqual(finishedWithout(g), ['e']);
  for (const k of ['a', 'b', 'c']) hear(g, k, { t: 'answer', answer: {} });
  const note = finishNote(g, 'a');
  assert.deepEqual(note.without, ['e', 'd']); assert.equal(note.n, 2);
  for (const k of ['a', 'b', 'c']) hear(g, k, note);
  hear(g, 'b', { t: 'finish', without: ['e'], n: 1 });
  assert.deepEqual(finishedWithout(g).sort(), ['d', 'e']);
});

test('taps that name different people do not add up', () => {
  const g = five(['d', 'e']);
  for (const k of ['a', 'b']) hear(g, k, { t: 'finish', without: ['d', 'e'], n: 1 });
  for (const k of ['c', 'd']) hear(g, k, { t: 'finish', without: ['e'], n: 1 });
  assert.deepEqual(finishedWithout(g), []);
  assert.deepEqual(stillToTap(g, 'a'), ['c']);
});

test('a slow phone that says it is still here is not left out, but cannot stall for ever', async () => {
  const { g } = await cQuiet();
  const offer = (lastHeard, now) => canFinishWithout(g, 'a', stillThere({ c: lastHeard }, 0, now))?.names ?? null;
  assert.equal(offer(0, QUIET_MS - 1), null);
  assert.deepEqual(offer(0, QUIET_MS), ['Judge c']);
  assert.equal(offer(QUIET_MS, QUIET_MS + 5000), null);
  assert.deepEqual(offer(STALL_MS, STALL_MS), ['Judge c']);
});

test('only the silent phone is offered when another is merely slow', () => {
  const g = five(['d', 'e']);
  assert.deepEqual(canFinishWithout(g, 'a', k => k === 'd').without, ['e']);
});

// ── The second, smaller round ───────────────────────────────────────────────

test('the smaller round passes the real check and says who is missing', async () => {
  const { g, tap } = await cQuiet();
  const sheets = ['a', 'b', 'c'].map((k, i) => ({ judge: `Judge ${k}`, scores: { x: 5 + i, y: 3 }, secret: 's'.repeat(64) }));
  g.list = { contest: 'c', entries: ['x', 'y'], locks: {} };
  for (const s of sheets) g.list.locks[s.judge] = await fingerprint(s);
  assert.equal(await secondList(g), null);
  tap('a'); tap('b');
  const list = await secondList(g), announced = { totals: [18, 9], winner: 0 };
  assert.deepEqual(list.second, { first: await fingerprint(g.list), checkers: ['Judge a', 'Judge b'], missing: ['Judge c'] });
  assert.deepEqual(checkers(g), ['a', 'b']);
  const check = async (l, opened = sheets) => checkContest({ list: l, opened, announced }, await fingerprint(l));
  const r = await check(list);
  assert.equal(r.outcome, 'Reproduced');
  const row = r.metrics.find(m => m.metric_name === "judges' phones checking");
  assert.deepEqual([row.produced_value, row.expected_value], ['2', '3']);
  assert.doesNotMatch(JSON.stringify(r), /Judge/);
  // The missing judge's scores must still be there.
  assert.equal((await check(list, sheets.slice(0, 2))).outcome, 'FailedToReproduce');
  // A second round that hides somebody, names another contest or has too few judges is refused.
  for (const bad of [{ missing: [] }, { first: 'f'.repeat(64) }, { checkers: ['Judge a'], missing: ['Judge b', 'Judge c'] }, { checkers: ['Judge a', 'Nobody'] }]) {
    assert.match((await check({ ...list, second: { ...list.second, ...bad } })).reasoning, /second round/);
  }
  assert.match((await check({ ...list, second: null })).reasoning, /second round/);
});

test('the record is only compared for the judges who checked', async () => {
  const { g, notes, tap } = await cQuiet();
  tap('a'); tap('b'); for (const k of ['a', 'b']) hear(g, k, notes[k].openNote);
  assert.deepEqual(differsFromRecord(g, { a: 'Reproduced', b: 'Reproduced' }), []);
  assert.deepEqual(differsFromRecord(g, { a: 'Reproduced' }), ['Judge b']);
});

test('a judge who checked but never saved it is left off the record, not out of the count', async () => {
  for (const step of ['sealed', 'opened']) {
    const { g, notes } = await setUp();
    sealAll(g, notes); openAll(g, notes);
    if (step === 'opened') saved(g, ['a', 'b', 'c'], 'sealed');
    saved(g, ['a', 'b'], step);
    const note = finishNote(g, 'a');
    assert.deepEqual([note.without, note.checked], [['c'], ['c']]);
    hear(g, 'a', note); hear(g, 'b', note);
    assert.deepEqual(checkers(g), ['a', 'b']);
    assert.deepEqual(await quickResult(g, 'c'), { state: 'checked', agreed: true, outcomes: Array(3).fill('Reproduced') });
    assert.deepEqual(canFinishWithout(g, 'a'), null); // the smaller round starts afresh
  }
});

test('a check that only reached some phones is counted by none, and shown as late', async () => {
  const { g, notes, tap } = await cQuiet();
  sealAll(g, notes); openAll(g, notes);
  assert.equal((await quickResult(g, 'c')).outcomes.length, 3);
  saved(g, ['a', 'b'], 'sealed');
  hear(g, 'a', finishNote(g, 'a')); tap('b');
  const r = await quickResult(g, 'c');
  assert.equal(r.by, 2); assert.deepEqual(r.late, [{ name: 'Judge c', outcome: 'Reproduced', agrees: true }]);
});

test('a sheet one phone heard reaches the others, and a forged one is refused', async () => {
  const sheet = { judge: 'Judge c', scores: { x: 1, y: 1 }, secret: 's' }, f = await fingerprint(sheet);
  const [a, b] = [0, 1].map(() => { const g = newContest(); hear(g, 'org', { t: 'roster', card }); hear(g, 'c', { t: 'lock', f }); return g; });
  hear(a, 'c', { t: 'sheet', sheet });
  hear(b, 'a', { t: 'pass on', key: 'c', sheet: { ...sheet, scores: { x: 9, y: 1 } } });
  await rebuildSheets(b);
  assert.equal(b.sheets.c, undefined);
  for (const n of passOnNotes(a)) hear(b, 'org', n); // a true copy from somebody else still counts
  await rebuildSheets(b);
  assert.deepEqual(b.sheets.c, sheet);
  hear(b, 'a', { t: 'pass on', key: '__proto__', sheet }); hear(b, 'a', { t: 'pass on' });
  assert.equal({}.a, undefined); // the odd key must not reach every object on the phone
  await rebuildSheets(b);
});

test('a winner is announced with a sheet shut only when it cannot change', () => {
  const g = newContest();
  hear(g, 'org', { t: 'roster', card });
  const sheet = (x, y) => ({ scores: { x, y } });
  hear(g, 'a', { t: 'sheet', sheet: sheet(10, 2) }); hear(g, 'b', { t: 'sheet', sheet: sheet(5, 3) });
  assert.equal(announceWithout(g), null); // 15 to 5: Judge c could make it a tie
  g.sheets.b = sheet(6, 3);
  assert.deepEqual(announceWithout(g), { totals: [16, 5], winner: 0, unopened: ['Judge c'] });
  hear(g, 'c', { t: 'sheet', sheet: sheet(1, 1) });
  assert.equal(announceWithout(g), null); // nothing is shut
});

// ── Finish now, or wait ─────────────────────────────────────────────────────
/** Sheets from a and b are open, c's is shut, and a leads by too much to catch. */
function oneShut() {
  const g = newContest(), sheet = (name, x, y) => ({ judge: `Judge ${name}`, scores: { x, y } });
  hear(g, 'org', { t: 'roster', card });
  hear(g, 'a', { t: 'sheet', sheet: sheet('a', 10, 1) }); hear(g, 'b', { t: 'sheet', sheet: sheet('b', 10, 1) });
  return { g, late: { t: 'sheet', sheet: sheet('c', 3, 4) } };
}
const names = g => sheetsToCheck(g).map(s => s.judge.slice(-1)).join('');

test('a sheet that lands after this phone closed is left out, so an honest organiser is not blamed', () => {
  const { g, late } = oneShut();
  hear(g, 'org', { t: 'closing' });
  assert.deepEqual(closeSheets(g, true).held, ['a', 'b']);
  assert.equal(closeSheets(g, true), null); // answered once
  hear(g, 'c', late);
  assert.equal(names(g), 'abc');            // nothing announced yet: it may still count
  hear(g, 'org', { t: 'announce', said: { unopened: ['Judge c'] } });
  assert.equal(names(g), 'ab');
});

test('a sheet held before closing stays in, so hiding it is caught', () => {
  const { g, late } = oneShut();
  hear(g, 'c', late); hear(g, 'org', { t: 'closing' }); closeSheets(g, true);
  hear(g, 'org', { t: 'announce', said: { unopened: ['Judge c'] } });
  assert.equal(names(g), 'abc');
});

test('an organiser cannot close early, and only the organiser can close', () => {
  const { g, late } = oneShut();
  hear(g, 'b', { t: 'closing' });
  assert.equal(closeSheets(g, true), null);
  hear(g, 'org', { t: 'closing' });
  assert.equal(closeSheets(g, false), null); // this phone has not given up waiting
  hear(g, 'c', late); hear(g, 'org', { t: 'announce', said: { unopened: ['Judge c'] } });
  assert.equal(names(g), 'abc');
});

test('a late sheet that is not declared shut is always counted', () => {
  const { g, late } = oneShut();
  hear(g, 'org', { t: 'closing' }); closeSheets(g, true); hear(g, 'c', late);
  hear(g, 'org', { t: 'announce', said: { totals: [23, 6] } });
  assert.equal(names(g), 'abc');
});

test('the organiser waits for every open judge, and for any sheet one of them held', () => {
  const { g, late } = oneShut();
  hear(g, 'a', { t: 'closed', held: ['a', 'b', 'c'] });
  assert.equal(allClosed(g), false);
  hear(g, 'b', { t: 'closed', held: ['a', 'b', '__proto__', 7] });
  assert.equal(allClosed(g), false); // a holds c's sheet and I do not
  hear(g, 'c', late); hear(g, 'c', { t: 'closed', held: 'junk' });
  assert.equal(allClosed(g), false);
  hear(g, 'c', { t: 'closed', held: ['c'] });
  assert.equal(allClosed(g), true);
});

test('the locked list must have the entries, criteria and weights every judge was shown', () => {
  const criteria = [{ name: 'Taste', weight: 60 }, { name: 'Looks', weight: 40 }];
  const g = newContest(), locks = { 'Judge a': 'fa', 'Judge b': 'fb', 'Judge c': 'fc' };
  hear(g, 'org', { t: 'roster', card: { ...card, criteria } });
  for (const k of ['a', 'b', 'c']) hear(g, k, { t: 'lock', f: `f${k}` });
  const agreed = list => listIsAsAgreed({ ...g, list });
  const list = { entries: ['x', 'y'], criteria, locks };
  assert.ok(agreed(list));
  assert.ok(!agreed({ ...list, criteria: [{ name: 'Taste', weight: 40 }, { name: 'Looks', weight: 60 }] }));
  assert.ok(!agreed({ ...list, criteria: [...criteria].reverse() }));
  assert.ok(!agreed({ entries: ['x', 'y'], locks }));
  assert.ok(!agreed({ ...list, entries: ['y', 'x'] }));
  assert.ok(!agreed({ ...list, locks: { ...locks, 'Judge c': 'zz' } }));
  assert.ok(!agreed({ ...list, locks: { ...locks, Extra: 'f' } }));
  assert.equal(cardProblem({ ...card, criteria }), null);
  assert.match(cardProblem({ ...card, criteria: [{ name: 'Taste', weight: 99 }] }), /weights/);
});

test('with criteria, the winner is certain only with a lead of more than 1000 points for each shut sheet', () => {
  const g = newContest();
  hear(g, 'org', { t: 'roster', card: { ...card, criteria: [{ name: 'All', weight: 100 }] } });
  hear(g, 'a', { t: 'sheet', sheet: { scores: { x: [10], y: [0] } } }); hear(g, 'b', { t: 'sheet', sheet: { scores: { x: [5], y: [5] } } });
  assert.equal(announceWithout(g), null);
  g.sheets.b = { scores: { x: [5], y: [4] } };
  assert.deepEqual(announceWithout(g), { totals: [1500, 400], winner: 0, unopened: ['Judge c'] });
});

test('places and picks are part of what the judges agreed to', () => {
  const g = newContest(), locks = { 'Judge a': 'fa', 'Judge b': 'fb', 'Judge c': 'fc' };
  hear(g, 'org', { t: 'roster', card: { ...card, picks: [2, 1], places: 2 } });
  for (const k of ['a', 'b', 'c']) hear(g, k, { t: 'lock', f: `f${k}` });
  const agreed = x => listIsAsAgreed({ ...g, list: { entries: ['x', 'y'], locks, ...x } });
  assert.ok(agreed({ picks: [2, 1], places: 2 }));
  for (const bad of [{ picks: [2, 1], places: 1 }, { picks: [5, 1], places: 2 }, { picks: [2], places: 2 }, { places: 2 }, { picks: [2, 1] }, {}]) assert.ok(!agreed(bad), JSON.stringify(bad));
  assert.equal(cardProblem(g.card), null);
  assert.match(cardProblem({ ...card, places: 3 }), /places/); // only two entries
  assert.match(cardProblem({ ...card, entries: undefined }), /entries/);
});

test('with a sheet shut, only the places that are certain are announced', () => {
  const g = newContest();
  hear(g, 'org', { t: 'roster', card: { ...card, entries: ['x', 'y', 'z'], places: 2 } });
  hear(g, 'a', { t: 'sheet', sheet: { scores: { x: 10, y: 3, z: 2 } } }); hear(g, 'b', { t: 'sheet', sheet: { scores: { x: 10, y: 3, z: 1 } } });
  assert.deepEqual(announceWithout(g), { totals: [20, 6, 3], winner: 0, order: [0], unopened: ['Judge c'] });
});

test('sitting out is said before scoring, and the locked list must show it', () => {
  const g = newContest(), locks = { 'Judge a': 'fa', 'Judge b': 'fb', 'Judge c': 'fc' };
  hear(g, 'org', { t: 'roster', card: { ...card, sitOut: true } });
  hear(g, 'a', { t: 'lock', f: 'fa', out: ['x', 'junk', 7] }); hear(g, 'b', { t: 'lock', f: 'fb', out: [] }); hear(g, 'c', { t: 'lock', f: 'fc', out: 'x' });
  assert.deepEqual(sittingOut(g), { out: { 'Judge a': ['x'] } });
  assert.deepEqual(tooFewJudges(g), []);
  const agreed = out => listIsAsAgreed({ ...g, list: { entries: ['x', 'y'], sitOut: true, out, locks } });
  assert.ok(agreed({ 'Judge a': ['x'] }));
  for (const lie of [{}, undefined, { 'Judge a': ['y'] }, { 'Judge a': ['x'], 'Judge b': ['x'] }]) assert.ok(!agreed(lie), JSON.stringify(lie));
  g.locks.b.out = ['x'];
  assert.deepEqual(tooFewJudges(g), ['x']);
});

test('a contest without the rule ignores anybody who says they sit out', () => {
  const g = newContest();
  hear(g, 'org', { t: 'roster', card });
  for (const k of ['a', 'b', 'c']) hear(g, k, { t: 'lock', f: `f${k}`, out: ['x'] });
  assert.deepEqual(sittingOut(g), {});
  assert.deepEqual(tooFewJudges(g), []);
});

test('the lock note says what a judge sits out, and the winner is by average', async () => {
  const g = newContest();
  g.organiser = 'org'; g.card = { ...card, sitOut: true };
  const sheets = { a: { x: 'out', y: 7 }, b: { x: 9, y: 7 }, c: { x: 9, y: 7 } };
  for (const [k, scores] of Object.entries(sheets)) {
    const { note } = await lockSheet(g, k, { judge: `Judge ${k}`, scores, secret: 's' });
    assert.deepEqual(note.out, k === 'a' ? ['x'] : []);
    hear(g, k, note);
  }
  const list = { entries: ['x', 'y'], sitOut: true, ...sittingOut(g), locks: Object.fromEntries(['a', 'b', 'c'].map(k => [`Judge ${k}`, g.locks[k].f])) };
  assert.ok(listIsAsAgreed({ ...g, list }));
  assert.deepEqual(announceAll([18, 21], list), { totals: [18, 21], winner: 0 });
});

test('a finished phone that is asked repeats what a lost note said, and nobody is dropped', async () => {
  const { phones, notes } = await setUp();
  for (const g of Object.values(phones)) { sealAll(g, notes); openAll(g, notes); saved(g, ['a', 'b', 'c'], 'sealed'); saved(g, ['a', 'b'], 'opened'); }
  hear(phones.c, 'c', { t: 'saved', round: 0, step: 'opened' }); // c finished, but its note never reached a
  assert.deepEqual(canFinishWithout(phones.a, 'a').names, ['Judge c']);
  for (const note of sayAgain(phones.c, 'c')) hear(phones.a, 'c', note);
  assert.equal(canFinishWithout(phones.a, 'a'), null);
});

test('a phone repeats only its own steps, and only to somebody in the contest', async () => {
  const { g } = await setUp();
  saved(g, ['b', 'c'], 'sealed');
  assert.deepEqual(sayAgain(g, 'a'), [{ t: 'here', cid: 'c' }]);
  assert.equal(inContest(g, 'b') && inContest(g, 'org'), true);
  assert.equal(inContest(g, 'stranger') || inContest(newContest(), 'b'), false);
});

// ── A judge who never locks ─────────────────────────────────────────────────
const four = { cid: 'c', title: 'Show', entries: ['x', 'y'], judges: ['a', 'b', 'c', 'd'].map(k => ({ key: k, name: `Judge ${k}` })) };
const started = (c = four) => { const g = newContest(); hear(g, 'org', { t: 'roster', card: c }); return g; };
const ask = (g, keys, n = 1, from = 'org') => hear(g, from, { t: 'leave out', n, keys });
const lockOf = async (g, k) => (await lockSheet(g, k, { judge: `Judge ${k}`, scores: { x: 1, y: 2 }, secret: 's' })).note;

test('a phone agrees to carry on without a judge who has not locked, and moves only to that contest', () => {
  const g = started();
  assert.equal(leaveAnswer(g, 'a'), null);
  ask(g, ['d']);
  assert.equal(leaveAnswer(g, 'd'), null);
  assert.deepEqual(leaveAnswer(g, 'a'), { t: 'agrees', cid: 'c', n: 1 });
  const next = nextCard(g, 'c2');
  assert.deepEqual(next.judges.map(j => j.key), ['a', 'b', 'c']);
  assert.deepEqual(next.instead, { cid: 'c', left: ['Judge d'] });
  assert.equal(cardProblem(next), null);
  assert.equal(moveProblem(g, next), null);
  for (const change of [{ entries: ['y', 'x'] }, { title: 'Other' }, { judges: next.judges.slice(1) }, { judges: four.judges }, { places: 2 }, { share: 'full' },
    { instead: { cid: 'c', left: ['Judge a'] } }]) assert.match(moveProblem(g, { ...next, ...change }), /changed the contest/);
});

test('a phone that never agreed does not move, nor one whose organiser took it back', () => {
  const g = started();
  ask(g, ['d']);
  const next = nextCard(g, 'c2');
  assert.match(moveProblem(g, next), /did not agree/);
  assert.match(moveProblem(undefined, next), /did not agree/);
  leaveAnswer(g, 'a');
  ask(g, [], 2);
  assert.match(moveProblem(g, next), /did not agree/);
  ask(g, ['d'], 1); // an old note arriving late
  assert.deepEqual(g.leaving, { n: 2, keys: [] });
});

test('only the organiser can ask, and never without a judge who has locked', async () => {
  const g = started();
  ask(g, ['d'], 1, 'b');
  assert.equal(g.leaving, null);
  hear(g, 'd', { ...await lockOf(g, 'd'), piece: 'p' });
  ask(g, ['d']);
  assert.deepEqual(leaveAnswer(g, 'a'), { t: 'objects', cid: 'c', n: 1 });
  assert.match(moveProblem(g, nextCard(g, 'c2')), /did not agree/);
  assert.match(leaveProblem(g, ['d']), /Judge d locked after all/);
  assert.match(leaveProblem(g, ['z']), /not a judge/);
  assert.match(leaveProblem(g, ['a', 'a']), /not a judge/);
});

test('enough judges must be left', () => {
  assert.match(leaveProblem(started(), ['c', 'd']), /too few/);
  assert.match(leaveProblem(started(card), ['c']), /too few/);
  assert.match(leaveProblem(started({ ...four, drop: true }), ['d']), /too few/);
});

test('a phone that has said yes will not help open the old contest, until the request is taken back', async () => {
  const g = started(), notes = {};
  for (const { key: k } of four.judges) { const { note, pieces } = await lockSheet(g, k, { judge: `Judge ${k}`, scores: { x: 1, y: 2 }, secret: k }); notes[k] = { ...note, piece: pieces.a }; }
  for (const k of ['a', 'b', 'c']) hear(g, k, notes[k]);
  ask(g, ['d']);
  assert.equal(leaveAnswer(g, 'a').t, 'agrees');
  hear(g, 'd', notes.d); // the lock lands just after
  assert.equal(await holdingNote(g, 'a'), null);
  assert.equal(leaveAnswer(g, 'a').t, 'agrees'); // a promise is not broken by asking again
  ask(g, [], 2);
  assert.equal((await holdingNote(g, 'a')).note.t, 'holding');
});

test('a phone already holding every piece says no', () => {
  const g = started();
  hear(g, 'a', { t: 'holding', seen: 'x' });
  ask(g, ['d']);
  assert.equal(leaveAnswer(g, 'a').t, 'objects');
});

test('the organiser needs a yes from every remaining judge, to this very request', () => {
  const g = started();
  ask(g, ['d']);
  hear(g, 'a', { t: 'agrees', n: 1 }); hear(g, 'b', { t: 'agrees', n: 1 });
  assert.deepEqual(stillToAgree(g), ['Judge c']);
  hear(g, 'c', { t: 'agrees', n: 1 });
  assert.deepEqual(stillToAgree(g), []);
  assert.equal(mustWait(g), null);
  ask(g, ['c'], 2);
  assert.deepEqual(stillToAgree(g), ['Judge a', 'Judge b', 'Judge d']);
  hear(g, 'b', { t: 'objects', n: 1 }); // about the old request
  assert.equal(mustWait(g), null);
  hear(g, 'b', { t: 'objects', n: 2 });
  assert.match(mustWait(g), /already has/);
});

test('a made-up note of who was left out is refused', () => {
  for (const instead of [null, {}, { cid: 'c', left: ['Ann'] }, { cid: 'b', left: [] }, { cid: 'b', left: [1] }, { cid: 'b', left: 'Ann' }, { cid: 'b', left: [' '] }]) assert.match(cardProblem({ ...four, instead }), /left out/);
});
