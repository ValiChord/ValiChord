import test from 'node:test';
import assert from 'node:assert/strict';
import { bandsNow, blocked, buildContest, evenWeights, explain, fillSheet, guidance, meaning, newForm, startFrom } from './app/contest-form.mjs';
import { TEMPLATES } from './app/templates.mjs';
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

test('every ready-made contest plays as it stands, and says all its guidance', async () => {
  for (const t of TEMPLATES) {
    const f = form({});
    startFrom(f, t.id);
    const c = card(f), g = guidance(c);
    assert.deepEqual(g.lookFor, t.criteria.map(([name, , text]) => ({ name, text })));
    assert.deepEqual(g.bands.map(b => b.range), ['9 to 10', '7 to 8', '5 to 6', '3 to 4', '0 to 2']);
    await play(c, i => ({ marks: Object.fromEntries(c.entries.map((e, j) => [e, c.criteria.map((_, k) => String((i + j * 2 + k) % 11))])) }));
  }
});

test('changing the kind of contest keeps the names, and loses nothing typed', () => {
  const f = form({ showScores: true, places: 2, criteria: [{ name: 'Mine', weight: 100, look: 'This' }], top: 20 });
  startFrom(f, 'cakes');
  assert.deepEqual([f.title, f.entries.length, f.places, f.showScores, f.top], ['Village show', 4, 2, true, 10]);
  f.criteria[0].name = 'Flavour';
  startFrom(f, 'dogs');
  assert.equal(f.criteria[0].name, 'Behaviour');
  startFrom(f, 'cakes');
  assert.equal(f.criteria[0].name, 'Flavour');
  startFrom(f, '');
  assert.deepEqual([f.criteria, f.top, f.guide], [[{ name: 'Mine', weight: 100, look: 'This' }], 20, false]);
  assert.equal(TEMPLATES[0].criteria[0][0], 'Taste');
});

test('meanings fit any range of scores, and every score has one', () => {
  for (const top of [1, 2, 3, 4, 5, 6, 7, 10, 20, 50, 100]) for (const per of [1, 2, 10]) {
    const c = card({ guide: true, top, per });
    for (let m = 0; m <= top * per; m++) assert.ok(meaning(c, String(m / per)), `${m / per} of ${top}`);
  }
  const halves = card({ guide: true, per: 2 });
  assert.deepEqual(guidance(halves).bands.map(b => b.range), ['9 to 10', '7 to 8.5', '5 to 6.5', '3 to 4.5', '0 to 2.5']);
  assert.deepEqual(['8.5', '8,5', '9', '0', '', '11', 'x', '8.3'].map(t => meaning(halves, t)), ['Very good', 'Very good', 'Outstanding', 'Needs work', '', '', '', '']);
  assert.equal(meaning(card({}), '9'), '');
  // Ones the organiser moved stay where they were put.
  const f = form({ guide: true }); f.bands[0] = { from: 10, text: 'Perfect' }; f.top = 20;
  assert.deepEqual(bandsNow(f).map(b => b.from), [10, 14, 6, 0]);
});

test('guidance that makes no sense is said beside the scores', () => {
  const bands = (...bs) => at({ guide: true, bands: bs.map(([from, text]) => ({ from, text })) });
  assert.deepEqual(bands([5, 'Good'], [8, 'Great']), []);
  for (const bs of [[], [[5, ' ']], [[11, 'Good']], [[NaN, 'Good']], [[5, 'Good'], [5, 'Bad']], [[5, 'x'.repeat(41)]], Array.from({ length: 11 }, (_, i) => [i, 'x'])]) assert.deepEqual(bands(...bs), ['guide'], JSON.stringify(bs));
  assert.deepEqual(at({ criteria: [{ name: 'Taste', weight: 100, look: 'x'.repeat(121) }] }), ['criteria']);
  assert.equal(card({ way: 'pick', guide: true }).guide, undefined);
});

test('a phone refuses a card whose guidance is malformed', () => {
  const good = card({ guide: true, criteria: [{ name: 'Taste', weight: 100, look: 'Flavour' }] }), judges = JUDGES.map(name => ({ name, key: `k${name}` }));
  const says = guide => cardProblem({ ...good, judges, guide });
  assert.equal(says(good.guide), null);
  for (const g of [null, [], {}, 'x', { other: 1 }, { bands: [] }, { bands: [null] }, { bands: [{ from: 1, text: 'a', more: 1 }] }, { bands: [{ from: 1, text: 'a' }, { from: 2, text: 'b' }] },
    { bands: [{ from: '1', text: 'a' }] }, { bands: Array(2) }, { lookFor: [] }, { lookFor: [''] }, { lookFor: ['a', 'b'] }, { lookFor: [1] }]) assert.equal(says(g), 'the guidance for judges is not allowed', JSON.stringify(g));
  const { criteria, ...plain } = good;
  assert.ok(cardProblem({ ...plain, judges, guide: { lookFor: ['a'] } }));
  assert.ok(cardProblem({ title: 'x', entries: ['a', 'b'], picks: [1], judges, guide: { bands: [{ from: 0, text: 'a' }] } }));
});
