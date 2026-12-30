import test from 'node:test';
import assert from 'node:assert/strict';
import { hello, makeCode, nameProblem, newSecret, readCode } from './joining.mjs';
import { cardProblem, hear, newContest } from './contest-notes.mjs';
import { qr } from './qr.mjs';

const KEY = `uhCAk${'a'.repeat(48)}`;

test('a code carries the secret and the organiser, and nothing else is taken for one', () => {
  const invite = { secret: newSecret(), organiser: KEY }, code = makeCode(invite);
  assert.deepEqual(readCode(` ${code}\n`), invite);
  assert.notEqual(newSecret(), newSecret());
  assert.ok(qr(code).length <= 41, 'small enough to scan off a phone');
  for (const x of ['', null, undefined, 'https://example.com', code.slice(0, -1), `${code}x`, code.replace(':1:', ':2:'), code.replace('uhCAk', 'uhC0k'), code.toUpperCase(), { secret: 'x' }]) assert.equal(readCode(x), null, String(x));
});

test('names people really have are fine, and names that could fool somebody are not', () => {
  for (const n of ['Ceri', 'Mary-Ann O’Neil', 'José', '李雷', 'Siân Jones 2', 'أحمد', 'J']) assert.equal(nameProblem(n), null, n);
  for (const n of ['', ' ', ' Ann', 'Ann  B', 'x'.repeat(41), 'An\u200Bn', 'Ann\u202E', '\u3164', '...', 'Organiser', 'The organiser', 'A\nB', null, 7, undefined, {}]) assert.ok(nameProblem(n), JSON.stringify(n));
});

test('the organiser lists each judge once, and says why not', () => {
  let js = [];
  const ask = (from, name, max = 10) => { const r = hello(js, from, { t: 'hello', name }, max); js = r.judges; return r.answer; };
  assert.deepEqual(ask('k1', 'Ann'), { t: 'welcome', name: 'Ann', ok: true });
  const was = js;
  assert.equal(ask('k1', 'Ann').ok, true);
  assert.equal(js, was, 'asking twice changes nothing');
  assert.match(ask('k2', 'ANN').why, /already joined/);
  assert.match(ask('k2', ' Ann ').why, /Type your name/);
  assert.equal(ask('k2', 'Ann B').ok, true);
  assert.equal(ask('k1', 'Anna').ok, true);
  assert.deepEqual(js, [{ name: 'Anna', key: 'k1' }, { name: 'Ann B', key: 'k2' }]);
  assert.match(ask('k3', 'Cat', 2).why, /already 2 judges/);
  assert.equal(ask('k1', 'Ann', 2).ok, true, 'somebody already in can still change their name');
  assert.equal(ask('k3', undefined).ok, false);
});

test('a phone believes a contest only from the organiser whose code it scanned', () => {
  const g = Object.assign(newContest(), { organiser: 'boss' });
  hear(g, 'stranger', { t: 'roster', card: { cid: 'x' } });
  assert.equal(g.card, null);
  hear(g, 'boss', { t: 'roster', card: { cid: 'x' } });
  assert.deepEqual(g.card, { cid: 'x' });
});

test('a phone refuses a list with names that could fool somebody', () => {
  const card = names => cardProblem({ entries: ['a', 'b'], judges: names.map((name, i) => ({ name, key: `k${i}` })) });
  assert.equal(card(['Ann', 'Bob', 'Cat']), null);
  assert.equal(card(['Ann', 'ANN', 'Cat']), 'a judge is listed twice');
  assert.equal(card(['Ann', 'An\u200Bn', 'Cat']), 'the name of a judge is not allowed');
});
