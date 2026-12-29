import test from 'node:test';
import assert from 'node:assert/strict';
import { blocked, buildContest, evenWeights, explain, fillSheet, newForm } from './app/contest-form.mjs';
import { cardProblem } from './contest-notes.mjs';
import { checkContest, fingerprint, newSecret, totals, placesOf, tieKeys, judgedBy } from '../demo/contest-check.mjs';

const form = x => ({ ...newForm(), title: 'Village show', entries: ['Lemon', 'Carrot', 'Plum', 'Ginger'], ...x });
const card = x => { const { card: c, problems } = buildContest(form(x)); assert.deepEqual(problems, []); return c; };
const at = x => buildContest(form(x)).problems.map(p => p.at);
const JUDGES = ['Ann', 'Bob', 'Cat', 'Dee', 'Eve'];

/** Fills in one sheet per judge and runs the real check on the lot. */
async function play(c, answers) {
  assert.equal(cardProblem({ ...c, judges: JUDGES.map(name => ({ name, key: `k${name}` })) }), null);
  const sheets = JUDGES.map((judge, i) => {
    const { scores, notes, problems } = fillSheet(c, answers(i));
    assert.deepEqual(problems, []);
    return { judge, scores, ...(notes && { notes }), secret: newSecret() };
  });
  const { title, share, ...rules } = c;
  const out = Object.fromEntries(sheets.map(s => [s.judge, c.entries.filter(e => s.scores[e] === 'out')]).filter(([, es]) => es.length));
  const list = { contest: 'c', ...rules, ...(c.sitOut && { out }), locks: Object.fromEntries(await Promise.all(sheets.map(async s => [s.judge, await fingerprint(s)]))) };
  const sums = totals(sheets, c.entries, c.criteria, c.drop), order = placesOf(sums, c.places ?? 1, c.sitOut && judgedBy(list), tieKeys(list, sheets));
  const said = { totals: sums, winner: order[0], ...(c.places && { order }) };
  assert.equal((await checkContest({ list, opened: sheets, announced: said }, await fingerprint(list))).outcome, 'Reproduced');
  return sheets;
}

test('the simplest contest needs only a name and entries', async () => {
  const c = card({});
  assert.deepEqual(c, { title: 'Village show', entries: ['Lemon', 'Carrot', 'Plum', 'Ginger'], places: 3 });
  await play(c, i => ({ marks: { Lemon: ['9'], Carrot: [String(i)], Plum: ['0'], Ginger: ['10'] } }));
});

test('every combination the page allows is one every phone accepts', async () => {
  let n = 0;
  for (const way of ['score', 'pick']) for (const criteria of [[], [{ name: 'Taste', weight: 60 }, { name: 'Looks', weight: 40 }]]) for (const per of [1, 2, 10])
    for (let bits = 0; bits < 64; bits++) {
      const on = b => !!(bits & (1 << b)), f = form({ way, criteria, per, places: on(5) ? 1 : 3, drop: on(0), sitOut: on(1), tieBreak: on(2), notes: on(3), showScores: on(4) });
      const no = blocked(f);
      for (const k of Object.keys(no)) f[k] = false;
      const c = card(f), says = explain(c).join(' ');
      // Whatever is on the card is said to the judges.
      for (const [k, words] of [['drop', 'left out'], ['sitOut', 'sit that entry out'], ['notes', 'comment'], ['criteria', 'Taste (60%)']]) assert.equal(says.includes(words), !!c[k], `${k}: ${says}`);
      assert.equal(says.includes('it stays a tie'), !c.tieBreak);
      await play(c, i => ({ marks: Object.fromEntries(c.entries.map((e, j) => [e, (c.criteria ?? [0]).map((_, k) => String(((i + j + k) % 5) + (per > 1 ? 0.5 : 0)))])),
        picks: [c.entries[i % 2], c.entries[1 - i % 2], c.entries[2]], out: c.sitOut && i === 4 ? ['Ginger'] : [], notes: c.notes ? { Lemon: ' Lovely ' } : {} }));
      n++;
    }
  assert.equal(n, 768);
});

test('clashing choices are blocked with a reason, and never reach the card', () => {
  assert.ok(blocked(form({ way: 'pick' })).drop);
  assert.ok(blocked(form({ sitOut: true })).drop);
  assert.ok(blocked(form({ drop: true })).sitOut);
  assert.ok(blocked(form({ sitOut: true })).tieBreak);
  assert.equal(blocked(form({ sitOut: true, criteria: [{ name: 'Taste', weight: 100 }] })).tieBreak, undefined);
  // Criteria left over from scoring do not count once judges pick instead.
  assert.ok(blocked(form({ way: 'pick', sitOut: true, criteria: [{ name: 'Taste', weight: 100 }] })).tieBreak);
  assert.equal(card({ way: 'pick', criteria: [{ name: 'Taste', weight: 100 }], drop: true }).criteria, undefined);
});

test('what is wrong is said beside the part to fix', () => {
  assert.deepEqual(at({ title: '  ' }), ['title']);
  assert.deepEqual(at({ title: 'x'.repeat(500) }), ['title']);
  assert.deepEqual(at({ entries: ['Lemon', ' '], places: 1 }), ['entries']);
  assert.deepEqual(at({ entries: ['Lemon', 'lemon ', 'Plum'] }), ['entries']);
  assert.deepEqual(at({ places: 5 }), ['places']);
  assert.deepEqual(at({ top: 5000 }), ['scale']);
  assert.deepEqual(at({ top: 2.5 }), ['scale']);
  assert.deepEqual(at({ criteria: [{ name: 'Taste', weight: 60 }] }), ['criteria']);
  assert.deepEqual(at({ criteria: [{ name: '', weight: 100 }] }), ['criteria']);
  assert.deepEqual(at({ criteria: [{ name: 'A', weight: 99.5 }, { name: 'B', weight: 0.5 }] }), ['criteria']);
  assert.deepEqual(at({ way: 'pick', pickPoints: [1, 2, 3] }), ['picks']);
  assert.deepEqual(at({ way: 'pick', pickPoints: [5, 4, 3, 2, 1], places: 1 }), ['picks']);
});

test('even shares always add up to 100', () => {
  for (let n = 1; n <= 6; n++) assert.equal(evenWeights(n).reduce((a, b) => a + b), 100);
});

test('the biggest share breaks a tie first', () => {
  assert.deepEqual(card({ tieBreak: true, criteria: [{ name: 'Looks', weight: 20 }, { name: 'Taste', weight: 50 }, { name: 'Smell', weight: 30 }] }).tieBreak, [1, 2, 0]);
});

test('a blank or impossible score is never guessed', () => {
  const c = card({ per: 2 }), one = v => fillSheet(c, { marks: { Lemon: [v], Carrot: ['1'], Plum: ['1'], Ginger: ['1'] } });
  for (const v of ['', ' ', undefined, '11', '-1', '7.3', 'ten', '1e1', '0x5', '1.5.5']) assert.deepEqual(one(v).problems.map(p => p.at), ['Lemon'], String(v));
  for (const [v, inside] of [['7.5', 15], ['7,5', 15], ['0', 0], ['10', 20], [' 3 ', 6]]) {
    assert.deepEqual(one(v).problems, []);
    assert.equal(one(v).scores.Lemon, inside);
  }
  const tenths = card({ per: 10 });
  for (let i = 0; i <= 100; i++) assert.equal(fillSheet(tenths, { marks: { Lemon: [String(i / 10)] } }).scores.Lemon, i);
});

test('picks must all be made, and nobody sat out can be picked', () => {
  const c = card({ way: 'pick', sitOut: true }), ask = (picks, out = []) => fillSheet(c, { picks, out }).problems.map(p => p.text);
  assert.deepEqual(ask(['Lemon', 'Plum', 'Carrot']), []);
  assert.deepEqual(ask(['Lemon']), ['Pick your 2nd.']);
  assert.deepEqual(ask(['Lemon', 'Lemon', 'Plum']), ['Pick your 3rd.']);
  assert.deepEqual(ask(['Lemon', 'Plum', 'Carrot'], ['Plum']), ['Pick your 3rd.']);
  // Never ask for a pick that cannot be made.
  assert.match(ask(['Lemon', 'Carrot'], ['Plum', 'Ginger'])[0], /sitting out too many/);
  assert.deepEqual(at({ way: 'pick', sitOut: true, entries: ['A', 'B', 'C'] }), ['picks']);
});

test('awkward entry names are only names', async () => {
  const c = card({ entries: ['constructor', '__proto__', '<b>x</b>'] });
  assert.deepEqual(Object.keys(fillSheet(c, { marks: { constructor: ['1'] } }).scores).includes('constructor'), true);
  assert.equal(fillSheet(c, {}).problems.length, 3);
  await play(c, i => ({ marks: Object.fromEntries(c.entries.map((e, j) => [e, [String(i + j)]])) }));
});
