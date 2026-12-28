// Run: node --test judging-app/test_key_pieces.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newSecret } from '../demo/contest-check.mjs';
import { lockCopy, openCopy } from './key-pieces.mjs';
import { newContest, hear, lockSheet, holdingNote, allHolding, sawSameLocks, piecesToHandIn, rebuildSheets, cardProblem, MAX_JUDGES } from './contest-notes.mjs';

const J = ['a', 'b', 'c'], ALL = [...J, 'org'];
const card = { cid: 'c', entries: ['x', 'y'], judges: J.map(k => ({ key: k, name: `Judge ${k}` })) };
const sheetOf = k => ({ judge: `Judge ${k}`, scores: { x: 7, y: J.indexOf(k) }, secret: newSecret() });

/** Four phones that have locked, confirmed and are ready to open. `meddle` may alter a lock note on its way. */
async function locked(meddle = n => n) {
  const phones = {}, sheets = {};
  for (const k of ALL) hear(phones[k] = newContest(), 'org', { t: 'roster', card });
  for (const k of J) {
    sheets[k] = sheetOf(k);
    const { note, pieces } = await lockSheet(phones[k], k, sheets[k]);
    for (const to of ALL) hear(phones[to], k, meddle({ ...note, piece: pieces[to] }, k, to));
  }
  const held = {};
  for (const k of ALL) held[k] = await holdingNote(phones[k], k);
  for (const k of ALL) for (const to of ALL) if (held[k].note) hear(phones[to], k, held[k].note);
  return { phones, sheets, held };
}
const open = (g, phones, sheets, who, change = p => p) => who.forEach(k => hear(g, k,
  { t: k === 'org' ? 'pieces' : 'sheet', sheet: sheets[k], pieces: change(piecesToHandIn(phones[k], k), k) }));

test('all the pieces open the copy, and any fewer do not', async () => {
  const sheet = { judge: 'Zoë', scores: { x: 10 }, secret: newSecret() };
  const { copy, pieces } = await lockCopy(sheet, ALL), all = Object.values(pieces);
  assert.deepEqual(await openCopy(copy, all), sheet);
  for (let i = 0; i < all.length; i++) assert.equal(await openCopy(copy, all.filter((_, n) => n !== i)), null);
  assert.equal(await openCopy(copy, []), null);
});

test('the size of a copy does not hint at the scores', async () => {
  const size = async n => (await lockCopy({ scores: { x: n } }, ALL)).copy.length;
  assert.equal(await size(1), await size(10));
});

test('a quiet judge\'s locked scores still open', async () => {
  const { phones, sheets } = await locked(), g = phones.a;
  assert.ok(allHolding(g) && sawSameLocks(g));
  open(g, phones, sheets, ['a', 'b', 'org']);
  assert.deepEqual(await rebuildSheets(g), []);
  assert.deepEqual(g.sheets.c, sheets.c);
});

test('nothing opens while somebody still has a piece to hand in', async () => {
  const { phones, sheets } = await locked(), g = phones.a;
  open(g, phones, sheets, ['a', 'b']);
  await rebuildSheets(g);
  assert.equal(g.sheets.c, undefined);
});

test('two quiet judges stay shut, and nobody is blamed', async () => {
  const { phones, sheets } = await locked(), g = phones.a;
  open(g, phones, sheets, ['a', 'org']);
  assert.deepEqual(await rebuildSheets(g), []);
  assert.deepEqual(Object.keys(g.sheets), ['a']);
});

test('whoever hands in a wrong piece is named', async () => {
  const { phones, sheets } = await locked(), g = phones.a;
  open(g, phones, sheets, ['a', 'b', 'org'], (p, k) => (k === 'b' ? { ...p, c: 'ab'.repeat(32) } : p));
  assert.deepEqual(await rebuildSheets(g), ['Judge b']);
  assert.equal(g.sheets.c, undefined);
});

test('a different sheet from the one locked is replaced by the locked one', async () => {
  const { phones, sheets } = await locked(), g = phones.a;
  open(g, phones, { ...sheets, c: { ...sheets.c, scores: { x: 0, y: 10 } } }, ALL);
  assert.deepEqual(await rebuildSheets(g), []);
  assert.deepEqual(g.sheets.c, sheets.c);
});

test('a judge whose piece is bad is caught before anything is locked', async () => {
  const { held } = await locked((n, from, to) => (from === 'c' && to === 'b' ? { ...n, piece: 'cd'.repeat(32) } : n));
  assert.deepEqual(held.b, { bad: ['Judge c'] });
  assert.ok(held.a.note);
});

test('a judge who sends phones different locks is caught before anything opens', async () => {
  const { phones } = await locked((n, from, to) => (from === 'c' && to === 'b' ? { ...n, copy: 'ff' + n.copy.slice(2) } : n));
  assert.equal(sawSameLocks(phones.a), false);
});

test('a copy that is not the locked sheet blames its owner', async () => {
  const other = await lockCopy(sheetOf('c'), ['a', 'b', 'org']);
  const { phones, sheets } = await locked((n, from) => (from === 'c' ? { ...n, copy: other.copy } : n)), g = phones.a;
  open(g, phones, sheets, ['a', 'b', 'org']);
  assert.deepEqual(await rebuildSheets(g), ['Judge c']);
});

test('too few, too many or repeated judges are refused', () => {
  const of = n => ({ entries: ['x', 'y'], judges: Array.from({ length: n }, (_, i) => ({ key: `k${i}`, name: `n${i}` })) });
  assert.equal(cardProblem(of(3)), null); assert.equal(cardProblem(of(MAX_JUDGES)), null);
  for (const bad of [of(2), of(MAX_JUDGES + 1), {}, null, { ...of(3), judges: [...of(3).judges, of(1).judges[0]] }]) assert.ok(cardProblem(bad));
});
