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

const five = { ...card, judges: [...card.judges, { name: 'Ann', key: 'k4' }, { name: 'Bob', key: 'k5' }] };
const smaller = { ...five, judges: five.judges.slice(0, 4), instead: { cid: 'a', left: ['Bob'] } };
test('the organiser can carry on without a judge who has not locked', () => {
  const v = play(true, { ev: 'starts contest', card: five }, { ev: 'locks', names: ['Judge 1', 'Judge 2', 'Judge 3'], of: 5 });
  assert.deepEqual(status(v).lid.buttons.map(b => b.press.leaveOut), [['Ann'], ['Bob']]);
  step(v, { cid: 'a', ev: 'leaving', names: ['Bob'] });
  assert.match(words(v), /carry on without Bob…/);
  assert.deepEqual(status(v).buttons.map(b => b.press.leaveOut), [[]]);
  assert.deepEqual(status(v).lid.buttons.map(b => b.press.leaveOut), [['Bob', 'Ann']]);
  step(v, { cid: 'a', ev: 'leaving', names: [], why: 'Bob locked after all' });
  assert.match(words(v), /Not possible: Bob locked after all\./);
  step(v, { cid: 'b', ev: 'starts contest', card: smaller });
  assert.match(words(v), /is going on without Bob, who had not locked/);
  for (const e of [{ ev: 'locks', names: smaller.judges.map(j => j.name) }, { ev: 'announces', said }, { ev: 'quick result', agreed: true, outcomes: all('Reproduced') }]) step(v, { cid: 'b', ...e });
  assert.match(words(v), /went on without Bob/);
});

test('with three judges nobody can be left out, and a judge has no such button', () => {
  const three = play(true, { ev: 'starts contest', card });
  assert.deepEqual(status(three).lid.buttons, []);
  assert.match(status(three).lid.text, /needs 3 judges/);
  assert.equal(status(play(false, { ev: 'card', card: five }, { ev: 'sheet taken' })).lid, undefined);
});

test('a judge still scoring keeps the same sheet; one who has locked stays locked; the one left out is told', () => {
  const scoring = step(play(false, { ev: 'card', card: five }), { cid: 'b', ev: 'card', card: smaller });
  assert.deepEqual([scoring.stage, scoring.sheet, scoring.cid], ['scoring', 'a', 'b']);
  assert.equal(step(scoring, { cid: 'c', ev: 'card', card }).sheet, 'c'); // a new contest is a new sheet
  assert.equal(step(play(false, { ev: 'card', card: five }, { ev: 'sheet taken' }), { cid: 'b', ev: 'card', card: smaller }).stage, 'locked');
  assert.match(words(play(false, { ev: 'card', card: five }, { ev: 'left out' })), /went on without you \| .*were not locked in\. Nobody has seen them/);
  assert.match(words(play(false, { ev: 'card', card: five }, { ev: 'sheet taken' }, { ev: 'left out', locked: true })), /although this phone had locked them/);
});
