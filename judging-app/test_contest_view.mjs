import test from 'node:test';
import assert from 'node:assert/strict';
import { holds, newView, notYet, status, step, winners } from './app/contest-view.mjs';

const card = { entries: ['Lemon', 'Carrot', 'Plum'], places: 2, judges: [1, 2, 3].map(i => ({ name: `Judge ${i}`, key: `k${i}` })) };
const said = { totals: [20, 25, 3], order: [1, 0], winner: 1 }, all = o => Array(3).fill(o);
const play = (organiser, ...es) => es.reduce((v, e) => step(v, { cid: 'a', ...e }), newView(organiser));
const judge = (...es) => play(false, { ev: 'joined' }, { ev: 'card', card }, { ev: 'sheet taken' }, { ev: 'locks', names: ['Judge 1', 'Judge 2', 'Judge 3'], of: 3 }, { ev: 'locked' }, ...es);
const words = v => { const s = status(v); return `${s.head} | ${s.lines.join(' ')}`; };

test('a judge scores, locks, waits and sees the result', () => {
  assert.equal(play(false, { ev: 'joined' }).stage, 'ready');
  assert.equal(play(false, { ev: 'card', card }).stage, 'scoring');
  const locked = play(false, { ev: 'card', card }, { ev: 'sheet taken' }, { ev: 'locks', names: ['Judge 1'], of: 3 });
  assert.match(words(locked), /1 of 3 judges have locked \| Still to lock: Judge 2 and Judge 3\. Nobody can see/);
  const v = judge({ ev: 'checks', ...said }, { ev: 'quick result', agreed: true, outcomes: all('Reproduced') });
  assert.deepEqual(winners(v), [1, 0]);
  assert.match(words(v), /All the judges’ phones agree \| .*not final until then/);
  step(v, { cid: 'a', ev: 'has the result', matches: true });
  assert.match(words(v), /Saved on the permanent record/);
});

test('no winner is shown before the phones have checked, or when they find it wrong', () => {
  assert.equal(holds(judge({ ev: 'checks', ...said })), false);
  const bad = o => judge({ ev: 'checks', ...said }, { ev: 'quick result', agreed: new Set(o).size === 1, outcomes: o });
  assert.equal(holds(bad(all('FailedToReproduce'))), false);
  assert.match(words(bad(all('FailedToReproduce'))), /announced result is wrong/);
  assert.match(words(bad(['Reproduced', 'Reproduced', 'UnableToAssess'])), /do not agree/);
  assert.match(words(bad(all('UnableToAssess'))), /could not check/);
  const caught = judge({ ev: 'checks', ...said }, { ev: 'quick result', agreed: true, outcomes: all('Reproduced') }, { ev: 'CAUGHT', why: 'the record differs' });
  assert.equal(holds(caught), false);
  assert.match(words(caught), /does not add up/);
});

test('a different permanent record is never called good', () => {
  const v = judge({ ev: 'checks', ...said }, { ev: 'quick result', agreed: true, outcomes: all('Reproduced') }, { ev: 'has the result', matches: false });
  assert.equal(status(v).kind, 'bad');
  assert.doesNotMatch(words(v), /Saved/);
});

test('silence is named, never explained, and the tap to finish comes and goes', () => {
  const v = judge({ ev: 'checks', ...said }, { ev: 'waiting for', names: ['Judge 3'], step: 'to check the result' });
  assert.match(words(v), /Waiting for Judge 3 to check the result/);
  step(v, { cid: 'a', ev: 'button', finishWithout: ['Judge 3'] });
  assert.deepEqual(status(v).buttons, [{ text: 'Finish without Judge 3', press: { tap: true } }]);
  step(v, { cid: 'a', ev: 'taps finish', stillToTap: ['Judge 2'] });
  assert.match(words(v), /Waiting for Judge 2 to agree/);
  assert.equal(status(v).buttons.length, 0);
  assert.doesNotMatch(words(v), /left|gone|died/);
  step(v, { cid: 'a', ev: 'quick result', agreed: true, outcomes: ['Reproduced', 'Reproduced'], without: ['Judge 3'] });
  assert.match(words(v), /^The phones that checked agree \| Finished without a check from Judge 3/);
});

test('only the organiser is offered "finish now", and only once', () => {
  const decided = { ev: 'already decided', shut: ['Judge 2', 'Judge 3'], certain: 1, places: 2 };
  assert.equal(status(judge({ ...decided, choice: false })).buttons.length, 0);
  const v = play(true, { ev: 'starts contest', card }, { ev: 'locks', names: ['Judge 1', 'Judge 2', 'Judge 3'], of: 3 }, { ...decided, choice: true });
  assert.deepEqual(status(v).buttons.map(b => b.press), [{ finishNow: true }]);
  assert.match(words(v), /could change the rest/);
  step(v, { cid: 'a', ev: 'finishing' });
  assert.equal(status(v).buttons.length, 0);
});

test('events about an older contest change nothing, and a new one starts clean', () => {
  const v = judge({ ev: 'checks', ...said }, { ev: 'quick result', agreed: true, outcomes: all('Reproduced') });
  step(v, { cid: 'b', ev: 'card', card });
  assert.equal(v.stage, 'scoring');
  assert.equal(v.quick, null);
  step(v, { cid: 'a', ev: 'CAUGHT', why: 'old' });
  assert.equal(v.caught, null);
});

test('a judge joins, is refused, is taken off, and asks again', () => {
  const v = newView(false);
  assert.equal(v.stage, 'new');
  assert.equal(step(v, { ev: 'joining', name: 'Ann' }).stage, 'joining');
  step(v, { ev: 'join refused', why: 'Somebody called Ann has already joined.' });
  assert.deepEqual([v.stage, v.joinProblem], ['new', 'Somebody called Ann has already joined.']);
  step(step(v, { ev: 'joining', name: 'Ann B' }), { ev: 'joined', name: 'Ann B' });
  assert.deepEqual([v.stage, v.name, v.joinProblem], ['ready', 'Ann B', null]);
  step(v, { ev: 'taken off' });
  assert.match(words(v), /not on the list \| The organiser took you off/);
  assert.deepEqual(status(v).buttons.map(b => b.press), [{ again: true }]);
  assert.match(words(step(v, { ev: 'joined', name: 'Ann B' })), /You have joined/);
});

test('being taken off, or a late refusal, does not hide a result', () => {
  const v = judge({ ev: 'checks', ...said }, { ev: 'quick result', agreed: true, outcomes: all('Reproduced') });
  step(step(v, { ev: 'taken off' }), { ev: 'join refused', why: 'The list is full.' });
  assert.equal(v.stage, 'result');
  assert.match(words(v), /All the judges’ phones agree \| The organiser took you off the list of judges\. The list is full\./);
});

test('too few judges to start is said in numbers', () => {
  const v = play(true, { ev: 'judges', names: ['Judge 1'] });
  assert.match(notYet(v, card), /^3 judges are needed\. 1 has joined/);
  step(v, { ev: 'judges', names: ['Judge 1', 'Judge 2', 'Judge 3'] });
  assert.equal(notYet(v, card), null);
  assert.match(notYet(v, { ...card, drop: true }), /^5 judges are needed/);
});
