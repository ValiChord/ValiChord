// Run: node --test judging-app/test_contest_notes.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newContest, hear, sealAnswer, allAnswersSealed, quickResult, waitingFor, differsFromRecord } from './contest-notes.mjs';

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
