import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonical, checkContest, criteriaOk, decidedPlaces, decidedWinner, fingerprint, fullMarks, judgedBy, leaders, newSecret, picksOk, placesOf, surePlaces, tieKeys, totals, usualPicks } from './contest-check.mjs';

const entries = ['Lemon', 'Carrot', 'Plum'];
async function contest() {
  const opened = [[9, 5, 7], [8, 6, 7], [3, 9, 6]].map((row, i) => ({
    judge: `Ada ${i}`, scores: Object.fromEntries(entries.map((e, j) => [e, row[j]])), secret: newSecret(),
  }));
  const locks = {};
  for (const s of opened) locks[s.judge] = await fingerprint(s);
  const list = { contest: newSecret(), entries, locks };
  const sums = totals(opened, entries);
  return { c: { list, opened, announced: { totals: sums, winner: leaders(sums)[0] } }, hash: await fingerprint(list) };
}

test('fingerprints do not depend on key order, and match a known SHA-256', async () => {
  assert.equal(canonical({ b: 1, a: [2, { d: 3, c: 'é' }] }), '{"a":[2,{"c":"é","d":3}],"b":1}');
  assert.equal(await fingerprint({}), '44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a');
});

test('an honest contest reproduces', async () => {
  const { c, hash } = await contest();
  const r = await checkContest(c, hash);
  assert.equal(r.outcome, 'Reproduced');
  assert.ok(r.metrics.every(m => m.within_tolerance));
});

test('a tie: either top entry may be announced, a lower one may not', async () => {
  const { c, hash } = await contest();          // totals 20, 20, 20
  assert.deepEqual(c.announced.totals, [20, 20, 20]);
  for (const winner of [0, 1, 2]) assert.equal((await checkContest({ ...c, announced: { ...c.announced, winner } }, hash)).outcome, 'Reproduced');
  assert.equal((await checkContest({ ...c, announced: { ...c.announced, winner: 3 } }, hash)).outcome, 'FailedToReproduce');
});

const cheats = {
  'a changed score, even with totals to match': [c => { c.opened[0].scores.Lemon = 2; c.announced.totals[0] = 13; c.announced.winner = 1; }, /1 scoresheet did not match/],
  'two changed scores':        [c => { c.opened[0].scores.Lemon = 1; c.opened[1].scores.Lemon = 1; }, /2 scoresheets did not match/],
  'a sheet left out':          [c => { c.opened.pop(); }, /1 scoresheet locked but never opened/],
  'a judge dropped from the list': [c => { delete c.list.locks['Ada 2']; c.opened.pop(); }, /not the one that was locked/],
  'an extra judge':            [c => { c.opened.push({ judge: 'Friend', scores: {}, secret: '' }); }, /not from the locked judges/],
  'one judge counted twice':   [c => { c.opened[2] = c.opened[0]; }, /not from the locked judges/],
  'wrong totals':              [c => { c.announced.totals[1] = 25; }, /announced totals/],
  'no announcement':           [c => { delete c.announced; }, /announced totals/],
  'no list':                   [c => { delete c.list; }, /malformed/],
  'an inherited name as judge': [c => { c.opened[0].judge = 'constructor'; }, /not from the locked judges/],
};
for (const [name, [cheat, says]] of Object.entries(cheats)) {
  test(`caught: ${name}`, async () => {
    const { c, hash } = await contest();
    cheat(c);
    const r = await checkContest(c, hash);
    assert.equal(r.outcome, 'FailedToReproduce');
    assert.match(r.reasoning, says);
  });
}

test('caught: a winner without the top total', async () => {
  const { c } = await contest();
  c.opened[0].scores.Lemon = 10; c.list.locks['Ada 0'] = await fingerprint(c.opened[0]);
  c.announced = { totals: totals(c.opened, entries), winner: 1 };
  assert.match((await checkContest(c, await fingerprint(c.list))).reasoning, /winner does not have the top/);
});

test('caught: a judge locked a score that is not allowed', async () => {
  const { c } = await contest();
  c.opened[0].scores.Lemon = 1000; c.list.locks['Ada 0'] = await fingerprint(c.opened[0]);
  assert.match((await checkContest(c, await fingerprint(c.list))).reasoning, /not allowed/);
});

test('nothing bound for the permanent record names a judge or an entry', async () => {
  for (const cheat of [() => {}, ...Object.values(cheats).map(x => x[0])]) {
    const { c, hash } = await contest();
    cheat(c);
    assert.doesNotMatch(JSON.stringify(await checkContest(c, hash)), /Ada|Friend|Lemon|Carrot|Plum/);
  }
});

test('hostile input is a failed contest, never a crash', async () => {
  const { c, hash } = await contest();
  let deep = {}; for (let i = 0; i < 50000; i++) deep = { a: deep };
  const bad = [null, undefined, 7, [], { list: 3 }, { ...c, opened: [null] }, { ...c, opened: 'x' }, { ...c, list: { ...c.list, deep } }];
  for (const x of bad) assert.equal((await checkContest(x, hash)).outcome, 'FailedToReproduce');
});

/** Three judges, one sheet shut. Lemon leads the open ones by `lead`. */
async function oneShut(lead) {
  const { c } = await contest();
  c.opened = [[10, 0, 0], [lead - 5, 5, 0], [3, 3, 3]].map((row, i) => ({ judge: `Ada ${i}`, scores: Object.fromEntries(entries.map((e, j) => [e, row[j]])), secret: newSecret() }));
  for (const s of c.opened) c.list.locks[s.judge] = await fingerprint(s);
  c.opened.pop();
  c.announced = { totals: totals(c.opened, entries), winner: 0, unopened: ['Ada 2'] };
  return { c, hash: await fingerprint(c.list) };
}

test('a shut sheet that cannot change the winner: partial, never a full match', async () => {
  const { c, hash } = await oneShut(11);
  assert.deepEqual(c.announced.totals, [16, 5, 0]);
  const r = await checkContest(c, hash);
  assert.equal(r.outcome, 'PartiallyReproduced');
  assert.match(r.reasoning, /1 scoresheet never opened/);
  assert.doesNotMatch(JSON.stringify(r), /Ada|Lemon/);
});

test('a lead the shut sheet could equal is not decided', async () => {
  const { c, hash } = await oneShut(10);
  assert.match((await checkContest(c, hash)).reasoning, /could change the winner/);
});

test('caught: lies about which sheets stayed shut', async () => {
  for (const lie of [undefined, [], ['Ada 1'], ['Ada 1', 'Ada 2'], ['Stranger'], 'Ada 2', ['Ada 2', 'Ada 2']]) {
    const { c, hash } = await oneShut(12);
    if (lie === undefined) delete c.announced.unopened; else c.announced.unopened = lie;
    assert.equal((await checkContest(c, hash)).outcome, 'FailedToReproduce', JSON.stringify(lie));
  }
  const { c, hash } = await contest();
  c.announced.unopened = ['Ada 2']; // but it was opened
  assert.match((await checkContest(c, hash)).reasoning, /wrong about which/);
});

test('a decided winner survives every score the shut sheets could hold', () => {
  let named = 0;
  for (let a = 0; a <= 40; a++) for (let b = 0; b <= 40; b++) for (const shut of [1, 2]) {
    const w = decidedWinner([a, b], shut), worst = [], span = shut * 10;
    for (const x of [0, span]) for (const y of [0, span]) worst.push(leaders([a + x, b + y]));
    const certain = worst.every(l => l.length === 1 && l[0] === worst[0][0]) ? worst[0][0] : null;
    assert.equal(w, certain, `${a} ${b} ${shut}`);
    if (w !== null) named++;
  }
  assert.ok(named > 0);
  assert.equal(decidedWinner([50, 50, 0], 1), null);
});

// ── Weighted criteria ───────────────────────────────────────────────────────
const criteria = [{ name: 'Taste', weight: 50 }, { name: 'Looks', weight: 30 }, { name: 'Originality', weight: 20 }];
/** rows: [judge][entry][criterion] */
async function weighted(rows, cs = criteria) {
  const opened = rows.map((row, i) => ({ judge: `Ada ${i}`, scores: Object.fromEntries(entries.map((e, j) => [e, row[j]])), secret: newSecret() }));
  const locks = {};
  for (const s of opened) locks[s.judge] = await fingerprint(s);
  const list = { contest: newSecret(), entries, criteria: cs, locks }, sums = totals(opened, entries, cs);
  return { c: { list, opened, announced: { totals: sums, winner: leaders(sums)[0] } }, hash: await fingerprint(list) };
}
const rows = [[[9, 2, 3], [5, 10, 10], [1, 1, 1]], [[8, 4, 5], [6, 9, 9], [0, 10, 0]]];

test('weighted criteria: points worked out by hand', async () => {
  const { c, hash } = await weighted(rows), r = await checkContest(c, hash);
  // Lemon 9x50+2x30+3x20=570 and 8x50+4x30+5x20=620. Carrot 750 and 750. Plum 100 and 300.
  assert.deepEqual(c.announced.totals, [1190, 1500, 400]);
  assert.equal(r.outcome, 'Reproduced');
  assert.doesNotMatch(JSON.stringify(r), /Taste|Looks|Originality|Ada|Lemon/);
});

test('one criterion at 100 gives the same order as no criteria', () => {
  const plain = [[9, 5, 7], [8, 6, 2]].map(r => ({ scores: Object.fromEntries(entries.map((e, j) => [e, r[j]])) }));
  const one = plain.map(s => ({ scores: Object.fromEntries(Object.entries(s.scores).map(([e, v]) => [e, [v]])) }));
  assert.deepEqual(totals(one, entries, [{ name: 'All', weight: 100 }]), totals(plain, entries).map(x => x * 100));
});

test('caught: weights changed after locking, even when the totals are made to match', async () => {
  const { c, hash } = await weighted(rows);
  c.list.criteria = [{ name: 'Taste', weight: 90 }, { name: 'Looks', weight: 5 }, { name: 'Originality', weight: 5 }];
  const sums = totals(c.opened, entries, c.list.criteria);
  c.announced = { totals: sums, winner: leaders(sums)[0] };
  assert.equal(c.announced.winner, 0); // the cheat would have changed who won
  assert.match((await checkContest(c, hash)).reasoning, /not the one that was locked/);
});

test('caught: totals worked out with other weights', async () => {
  const { c, hash } = await weighted(rows);
  c.announced = { totals: totals(c.opened, entries, [{ weight: 90 }, { weight: 5 }, { weight: 5 }]), winner: 0 };
  assert.match((await checkContest(c, hash)).reasoning, /not what the locked scores add up to/);
});

test('criteria that are not allowed', async () => {
  const w = (...ws) => ws.map((weight, i) => ({ name: `c${i}`, weight }));
  for (const bad of [null, [], {}, 'x', w(100, 0), w(110, -10), w(50, 49), w(33.5, 66.5), w('50', '50'), w(20, 20, 20, 10, 10, 10, 10),
    [{ name: 'a', weight: 50 }, { name: 'a', weight: 50 }], [{ name: '', weight: 100 }], [null]]) {
    assert.equal(criteriaOk(bad), false, JSON.stringify(bad));
    const { c } = await weighted(rows);
    c.list.criteria = bad;
    assert.match((await checkContest(c, await fingerprint(c.list))).reasoning, /criteria or their weights/, JSON.stringify(bad));
  }
  assert.ok(criteriaOk(w(100)) && criteriaOk(w(20, 20, 20, 20, 10, 10)));
});

test('a sheet must have one allowed mark for every criterion, and none without criteria', async () => {
  for (const bad of [7, [7], [7, 7, 7, 7], [11, 0, 0], [1.5, 0, 0], ['7', 0, 0], [, 1, 1], null, { 0: 1, 1: 1, 2: 1, length: 3 }]) {
    const { c } = await weighted(rows);
    c.opened[0].scores.Lemon = bad;
    c.list.locks['Ada 0'] = await fingerprint(c.opened[0]);
    assert.match((await checkContest(c, await fingerprint(c.list))).reasoning, /not allowed/, JSON.stringify(bad));
  }
  const { c } = await contest();
  c.opened[0].scores.Lemon = [9];
  c.list.locks['Ada 0'] = await fingerprint(c.opened[0]);
  assert.match((await checkContest(c, await fingerprint(c.list))).reasoning, /not allowed/);
});

test('with criteria, a shut sheet can move 1000 points: a lead of 1000 is not decided, a little more is', async () => {
  assert.equal(fullMarks({ criteria }), 1000);
  for (const [extra, outcome] of [[0, 'FailedToReproduce'], [1, 'PartiallyReproduced']]) {
    const { c } = await weighted([[[10, 10, 10], [0, 0, 0], [0, 0, 0]], [[0, 0, extra], [0, 0, 0], [0, 0, 0]], [[5, 5, 5], [5, 5, 5], [5, 5, 5]]]);
    c.opened.pop();
    c.announced = { totals: totals(c.opened, entries, criteria), winner: 0, unopened: ['Ada 2'] };
    assert.equal((await checkContest(c, await fingerprint(c.list))).outcome, outcome);
  }
});

// ── Places, and picking instead of scoring ──────────────────────────────────
const food = ['Lemon', 'Carrot', 'Plum', 'Ginger'];
/** ballots: each judge's favourites, best first, as entry positions. */
const ballot = (b, points = [3, 2, 1]) => Object.fromEntries(food.map((e, i) => [e, b.includes(i) ? points[b.indexOf(i)] : 0]));
async function picked(ballots, rules = { picks: [3, 2, 1], places: 3 }, shut = 0) {
  const opened = ballots.map((b, i) => ({ judge: `Ada ${i}`, scores: ballot(b, rules.picks), secret: newSecret() })), locks = {};
  for (const s of opened) locks[s.judge] = await fingerprint(s);
  const list = { contest: newSecret(), entries: food, ...rules, locks }, gone = opened.splice(opened.length - shut).map(s => s.judge);
  const sums = totals(opened, food), order = shut ? decidedPlaces(sums, shut, fullMarks(list), rules.places) : placesOf(sums, rules.places);
  return { c: { list, opened, announced: { totals: sums, winner: order[0], order, ...(shut && { unopened: gone }) } }, hash: await fingerprint(list) };
}
const ballots = [[1, 0, 3], [1, 0, 3], [0, 1, 2]];

test('judges pick 1st, 2nd and 3rd: points worked out by hand', async () => {
  const { c, hash } = await picked(ballots), r = await checkContest(c, hash);
  assert.deepEqual([c.announced.totals, c.announced.order], [[7, 8, 1, 2], [1, 0, 3]]);
  assert.equal(r.outcome, 'Reproduced');
  assert.match(r.reasoning, /same places/);
  assert.doesNotMatch(JSON.stringify(r), /Ada|Lemon|Carrot/);
});

test('the organiser sets the points, and they can change who wins', async () => {
  // Lemon has three 1sts and nothing else. Carrot has two 1sts and three 2nds.
  const votes = [[0, 1, 2], [0, 1, 3], [0, 1, 2], [1, 2, 3], [1, 3, 2]];
  for (const [picks, sums, winner] of [[[3, 2, 1], [9, 12, 5, 4], 1], [[10, 2, 1], [30, 26, 5, 4], 0], [[1, 1, 1], [3, 5, 4, 3], 1], [[7], [21, 14, 0, 0], 0], [[4, 3, 2, 1], null, 1]]) {
    const full = picks.length === 4 ? votes.map(b => [...b, [0, 1, 2, 3].find(i => !b.includes(i))]) : votes;
    const { c, hash } = await picked(full.map(b => b.slice(0, picks.length)), { picks, places: 1 });
    if (sums) assert.deepEqual(c.announced.totals, sums, String(picks));
    assert.equal(c.announced.winner, winner, String(picks));
    assert.equal((await checkContest(c, hash)).outcome, 'Reproduced');
  }
  assert.deepEqual(usualPicks(3), [3, 2, 1]);
  assert.ok(picksOk([25, 18, 15, 12], food) && picksOk([1, 1, 1], food));
});

test('caught: points changed after locking', async () => {
  const { c, hash } = await picked([[0, 1, 2], [0, 1, 3], [0, 1, 2], [1, 2, 3], [1, 3, 2]], { picks: [3, 2, 1], places: 1 });
  c.list.picks = [10, 2, 1];
  assert.match((await checkContest(c, hash)).reasoning, /not the one that was locked/);
});

test('caught: wrong places', async () => {
  for (const order of [[1, 3, 0], [0, 1, 3], [1, 0], [1, 0, 3, 2], [1, 0, 0], [1, 0, 9], [1, '0', 3], [1, 0, null], '1,0,3', undefined, null]) {
    const { c, hash } = await picked(ballots);
    c.announced.order = order;
    if (Array.isArray(order)) c.announced.winner = order[0];
    assert.equal((await checkContest(c, hash)).outcome, 'FailedToReproduce', JSON.stringify(order));
  }
  const { c, hash } = await contest();
  c.announced.order = [0, 1, 2]; // places nobody agreed to award
  assert.equal((await checkContest(c, hash)).outcome, 'FailedToReproduce');
});

test('tied entries may be placed either way round, but nobody else may take their place', async () => {
  const tie = [[0, 1, 2], [0, 2, 1]]; // 6, 3, 3, 0
  for (const [order, outcome] of [[[0, 1, 2], 'Reproduced'], [[0, 2, 1], 'Reproduced'], [[0, 1, 3], 'FailedToReproduce'], [[0, 3, 1], 'FailedToReproduce']]) {
    const { c, hash } = await picked(tie);
    c.announced.order = order;
    assert.equal((await checkContest(c, hash)).outcome, outcome, String(order));
  }
});

test('picks must be exactly one of each: no doubles, no extras, no gaps', async () => {
  for (const scores of [[3, 3, 0, 0], [3, 2, 0, 0], [3, 2, 1, 1], [4, 2, 1, 0], [3, 2, '1', 0], [10, 10, 10, 10], [[3], 2, 1, 0], [null, 3, 2, 1]]) {
    const { c } = await picked(ballots);
    c.opened[0].scores = Object.fromEntries(food.map((e, i) => [e, scores[i]]));
    c.list.locks['Ada 0'] = await fingerprint(c.opened[0]);
    assert.match((await checkContest(c, await fingerprint(c.list))).reasoning, /not allowed/, JSON.stringify(scores));
  }
});

test('numbers of picks and places that are not allowed', async () => {
  for (const bad of [{ picks: 3 }, { picks: null }, { picks: [] }, { picks: [5, 4, 3, 2, 1] }, { picks: [1, 2, 3] }, { picks: [3, 2, 0] }, { picks: [3, 1.5] },
    { picks: ['3', '2'] }, { picks: [101, 1] }, { picks: [3, -1] }, { picks: [, 1] }, { picks: { 0: 3, length: 1 } }, { picks: [3, 2, 1], criteria }, { places: 0 }, { places: 5 }, { places: null }]) {
    const { c } = await picked(ballots);
    delete c.list.picks; delete c.list.places;
    Object.assign(c.list, bad);
    assert.match((await checkContest(c, await fingerprint(c.list))).reasoning, /not allowed/, JSON.stringify(bad));
  }
});

test('1st can be certain while 2nd and 3rd are not, and only the certain ones may be named', async () => {
  const some = [[0, 1, 2], [0, 2, 3], [0, 3, 1], [0, 1, 2], [2, 1, 0]]; // 12, 5, 4, 3 with the last one shut
  const { c, hash } = await picked(some, undefined, 1), r = await checkContest(c, hash);
  assert.deepEqual(c.announced.order, [0]);
  assert.equal(r.outcome, 'PartiallyReproduced');
  assert.match(r.reasoning, /1 of 3 places named/);
  c.announced.order = [0, 1, 2];
  const over = await checkContest(c, hash);
  assert.equal(over.outcome, 'FailedToReproduce');
  assert.match(over.reasoning, /not the ones that are certain/);
});

test('certain places survive every ballot the shut judges could hold', () => {
  const all = [];
  for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) for (let d = 0; d < 4; d++) if (a !== b && b !== d && a !== d) all.push([a, b, d]);
  const add = (x, y) => x.map((v, i) => v + y[i]);
  const named = [0, 0, 0, 0];
  for (let trial = 0; trial < 3000; trial++) {
    const scale = [[3, 2, 1], [5, 3, 1], [10, 2, 1], [1, 1, 1]][trial % 4], points = all.map(b => food.map(e => ballot(b, scale)[e]));
    let sums = [0, 0, 0, 0];
    // Lean towards the first ballots, so that some leads are big enough.
    for (let j = 0; j < 9; j++) sums = add(sums, points[Math.floor(Math.random() ** 3 * points.length)]);
    for (const shut of [1, 2]) {
      const sure = decidedPlaces(sums, shut, scale[0], 3);
      named[sure.length]++;
      for (const x of points) for (const y of shut === 2 ? points : [[0, 0, 0, 0]]) {
        const end = add(add(sums, x), y);
        sure.forEach((e, i) => { if (end.filter(t => t >= end[e]).length !== i + 1) assert.fail(`${sums} shut ${shut}: ${sure} but ${end}`); });
      }
    }
  }
  assert.ok(named[0] && named[1] && named[3], `not every case was tried: ${named}`);
});

// ── Sitting out an entry ────────────────────────────────────────────────────
/** rows: each judge's scores, 'out' where they sit out. */
async function satOut(rows, rules = {}, shut = 0) {
  const opened = rows.map((row, i) => ({ judge: `Ada ${i}`, scores: Object.fromEntries(entries.map((e, j) => [e, row[j]])), secret: newSecret() }));
  const locks = {}, out = {};
  for (const s of opened) {
    locks[s.judge] = await fingerprint(s);
    const es = entries.filter(e => s.scores[e] === 'out');
    if (es.length) out[s.judge] = es;
  }
  const list = { contest: newSecret(), entries, sitOut: true, out, ...rules, locks }, gone = opened.splice(opened.length - shut).map(s => s.judge);
  const sums = totals(opened, entries, rules.criteria), counts = judgedBy(list);
  const order = shut ? decidedPlaces(sums, judgedBy(list, gone), fullMarks(list), rules.places, counts) : placesOf(sums, rules.places ?? 1, counts);
  return { c: { list, opened, announced: { totals: sums, winner: order[0], ...(rules.places && { order }), ...(shut && { unopened: gone }) } }, hash: await fingerprint(list) };
}
const known = [['out', 7, 3], [9, 7, 3], [9, 7, 3]];

test('sitting out: the best average wins, not the biggest total', async () => {
  const { c, hash } = await satOut(known), r = await checkContest(c, hash);
  assert.deepEqual([c.announced.totals, c.announced.winner], [[18, 21, 9], 0]); // 9 each beats 7 each
  assert.equal(r.outcome, 'Reproduced');
  assert.equal(r.metrics.find(m => m.metric_name === 'entry 1 judges').produced_value, '2');
  assert.doesNotMatch(JSON.stringify(r), /Ada|Lemon/);
  c.announced.winner = 1;
  assert.equal((await checkContest(c, hash)).outcome, 'FailedToReproduce');
});

test('nobody sits out: the same places as adding up', () => {
  for (const sums of [[20, 20, 20], [5, 9, 9], [1, 2, 3]]) {
    assert.deepEqual(placesOf(sums, 3, [4, 4, 4]), placesOf(sums, 3));
    assert.deepEqual(leaders(sums, [4, 4, 4]), leaders(sums));
  }
});

test('averages are compared exactly: equal ones tie', async () => {
  const { c, hash } = await satOut([['out', 6, 0], [6, 6, 0], [6, 6, 0]]); // 12 from 2, 18 from 3
  for (const winner of [0, 1]) assert.equal((await checkContest({ ...c, announced: { ...c.announced, winner } }, hash)).outcome, 'Reproduced');
  assert.deepEqual(leaders([1, 333333, 0], [3, 1000000, 1]), [0]); // a third against 0.333333
});

test('caught: lies about who sat out', async () => {
  const outcome = async change => {
    const { c } = await satOut(known);
    await change(c);
    return (await checkContest(c, await fingerprint(c.list))).outcome;
  };
  const bad = {
    'left off the list': c => { c.list.out = {}; },
    'said to sit out, but scored': c => { c.list.out['Ada 1'] = ['Plum']; },
    'not a judge': c => { c.list.out.Stranger = ['Plum']; },
    'not an entry': c => { c.list.out['Ada 0'] = ['Lemon', 'Pear']; },
    'listed twice': c => { c.list.out['Ada 0'] = ['Lemon', 'Lemon']; },
    'empty': c => { c.list.out['Ada 1'] = []; },
    'no list': c => { delete c.list.out; },
    'not a list': c => { c.list.out['Ada 0'] = 'Lemon'; },
    'not allowed in this contest': c => { delete c.list.sitOut; },
    'rule is not true': c => { c.list.sitOut = 1; },
  };
  for (const [name, change] of Object.entries(bad)) assert.equal(await outcome(change), 'FailedToReproduce', name);
  assert.equal(await outcome(() => {}), 'Reproduced');
  const { c } = await contest(); // no such rule: the word is not a score
  c.opened[0].scores.Lemon = 'out';
  c.list.locks['Ada 0'] = await fingerprint(c.opened[0]);
  assert.match((await checkContest(c, await fingerprint(c.list))).reasoning, /not allowed/);
});

test('more than half the judges must score every entry', async () => {
  const half = [['out', 1, 1], ['out', 1, 1], [9, 1, 1], [9, 1, 1]];
  const { c, hash } = await satOut(half);
  assert.match((await checkContest(c, hash)).reasoning, /too few judges/);
  const more = await satOut([...half, [9, 1, 1]]);
  assert.equal((await checkContest(more.c, more.hash)).outcome, 'Reproduced');
});

test('sitting out works with weights, places and picks', async () => {
  const w = await satOut([['out', [5, 5, 5], [1, 1, 1]], [[9, 9, 9], [5, 5, 5], [1, 1, 1]], [[9, 9, 9], [5, 5, 5], [1, 1, 1]]], { criteria, places: 3 });
  assert.deepEqual(w.c.announced.order, [0, 1, 2]);
  assert.equal((await checkContest(w.c, w.hash)).outcome, 'Reproduced');
  const p = await satOut([['out', 5, 1], [5, 1, 0], [5, 0, 1]], { picks: [5, 1], places: 2 });
  assert.equal((await checkContest(p.c, p.hash)).outcome, 'Reproduced');
  const few = await satOut([['out', 5, 1], [5, 3, 1], [5, 1, 3]], { picks: [5, 3, 1] }); // two entries left, three picks to make
  assert.equal((await checkContest(few.c, few.hash)).outcome, 'FailedToReproduce');
});

test('a shut sheet with sitting out: partial when certain, refused when not', async () => {
  const sure = await satOut([[10, 'out', 1], [10, 1, 1], [10, 1, 1], [10, 1, 1], [0, 10, 10]], {}, 1);
  assert.equal(sure.c.announced.winner, 0);
  assert.equal((await checkContest(sure.c, sure.hash)).outcome, 'PartiallyReproduced');
  const unsure = await satOut([[6, 'out', 1], [6, 4, 1], [6, 4, 1], [6, 4, 1], [0, 10, 10]], {}, 1);
  assert.equal(unsure.c.announced.winner, undefined);
  unsure.c.announced.winner = 0;
  assert.equal((await checkContest(unsure.c, unsure.hash)).outcome, 'FailedToReproduce');
});

test('with sitting out, places are named exactly when no shut sheet could change them', () => {
  const named = [0, 0, 0, 0], rand = n => Math.floor(Math.random() * n);
  for (let trial = 0; trial < 20000; trial++) {
    const judges = 3 + rand(5), shut = 1 + rand(2), counts = [0, 0, 0], shutFor = [0, 0, 0], sums = [0, 0, 0];
    for (let j = 0; j < judges; j++) for (let e = 0; e < 3; e++) {
      if (Math.random() < 0.15) continue;
      counts[e]++;
      if (j < shut) shutFor[e]++; else sums[e] += Math.max(0, Math.min(10, [9, 5, 1][e] + rand(3) - 1));
    }
    if (counts.some(n => n * 2 <= judges)) continue;
    const sure = decidedPlaces(sums, shutFor, 10, 3, counts);
    named[sure.length]++;
    // Only the extremes matter: each entry gets nothing or full marks from every shut sheet that scores it.
    const ends = [0, 1, 2, 3, 4, 5, 6, 7].map(b => sums.map((t, e) => (t + (b >> e & 1 ? shutFor[e] * 10 : 0)) / counts[e]));
    const holds = (e, i) => ends.every(end => end.filter(t => t >= end[e] - 1e-9).length === i + 1);
    sure.forEach((e, i) => assert.ok(holds(e, i), `${sums} ${counts} ${shutFor}: ${sure}`));
    if (!sure.length) assert.ok(![0, 1, 2].some(e => holds(e, 0)), `too timid: ${sums} ${counts} ${shutFor}`);
  }
  assert.ok(named[0] && named[1] && named[3], `not every case was tried: ${named}`);
});

// ── Finer scores, dropping the ends, tie-breaks and comments ────────────────
/** rows: each judge's marks, in entry order. */
async function ruled(rows, rules, { shut = 0, edit } = {}) {
  const names = ['Lemon', 'Carrot', 'Plum', 'Ginger'].slice(0, rows[0].length);
  const sheets = rows.map((row, i) => ({ judge: `Ada ${i}`, scores: Object.fromEntries(names.map((e, j) => [e, row[j]])), secret: newSecret() }));
  sheets.forEach((s, i) => edit?.(s, i));
  const list = { contest: newSecret(), entries: names, ...rules, locks: Object.fromEntries(await Promise.all(sheets.map(async s => [s.judge, await fingerprint(s)]))) };
  const opened = sheets.slice(0, rows.length - shut), gone = sheets.slice(rows.length - shut).map(s => s.judge), sums = totals(opened, names, rules.criteria, rules.drop);
  const order = shut ? surePlaces(list, opened, gone) : placesOf(sums, rules.places ?? 1, undefined, tieKeys(list, opened));
  const c = { list, opened, announced: { totals: sums, winner: order[0] ?? 0, ...(rules.places && { order }), ...(shut && { unopened: gone }) } };
  return { c, check: async () => checkContest(c, await fingerprint(list)) };
}

test('half points: 7.5 is kept as 15 of 20, and nothing above the top or between steps is allowed', async () => {
  const scale = { top: 20, per: 2 }, { c, check } = await ruled([[15, 14], [20, 13], [0, 9]], { scale });
  assert.deepEqual(c.announced, { totals: [35, 36], winner: 1 });
  assert.equal((await check()).outcome, 'Reproduced');
  for (const bad of [21, 7.5, -1, '15']) assert.match((await (await ruled([[bad, 1], [1, 1], [1, 1]], { scale })).check()).reasoning, /not allowed/);
  assert.equal(fullMarks({ scale }), 20);
  assert.equal(fullMarks({ scale: { top: 100, per: 1 }, criteria }), 10000);
  assert.equal((await (await ruled([[11, 1], [1, 1], [1, 1]], {})).check()).outcome, 'FailedToReproduce'); // still 0 to 10 without it
});

test('the highest and lowest are left out, and that can change who wins', async () => {
  const rows = [[10, 8], [7, 8], [7, 8], [7, 7], [10, 0]]; // all marks: 41 to 31. Without the ends: 24 to 23.
  const { c, check } = await ruled(rows, { drop: true });
  assert.deepEqual(c.announced, { totals: [24, 23], winner: 0 });
  assert.equal((await check()).outcome, 'Reproduced');
  // One judge trying to sink Lemon cannot: with everything counted Carrot would win.
  const sink = [[8, 7], [8, 7], [8, 7], [8, 8], [0, 10]];
  assert.deepEqual((await ruled(sink, {})).c.announced, { totals: [32, 39], winner: 1 });
  assert.deepEqual((await ruled(sink, { drop: true })).c.announced, { totals: [24, 22], winner: 0 });
  c.announced = { totals: [41, 31], winner: 0 };
  assert.match((await check()).reasoning, /announced totals/);
});

test('with the ends left out, certain places survive every pair of marks the shut sheets could hold', () => {
  const names = ['a', 'b', 'c'], tried = [0, 0, 0, 0], full = 4, one = [];
  for (let a = 0; a <= full; a++) for (let b = 0; b <= full; b++) for (let d = 0; d <= full; d++) one.push([a, b, d]);
  const sheet = row => ({ scores: Object.fromEntries(names.map((e, i) => [e, row[i]])) }), list = { entries: names, drop: true, places: 3, scale: { top: full, per: 1 } };
  for (let trial = 0; trial < 700; trial++) {
    const shut = 1 + trial % 2, rows = Array.from({ length: 6 - shut }, () => names.map((_, i) => Math.round(Math.random() ** [0.1, 1, 6][i] * full))), opened = rows.map(sheet);
    const sure = surePlaces(list, opened, Array(shut).fill('x'));
    tried[sure.length]++;
    for (const x of one) for (const y of shut === 2 ? one.filter((_, k) => (k + trial) % 9 === 0 || k === 0 || k === one.length - 1) : [null]) {
      const end = totals([...opened, sheet(x), ...(y ? [sheet(y)] : [])], names, undefined, true);
      sure.forEach((e, i) => { if (end.filter(t => t >= end[e]).length !== i + 1) assert.fail(`${JSON.stringify(rows)} + ${x} ${y}: ${sure} but ${end}`); });
    }
  }
  assert.ok(tried[0] && tried[1] && tried[3], `not every case was tried: ${tried}`);
});

test('a decided contest with the ends left out is partial, and an undecided one names nobody', async () => {
  const sure = await ruled([[9, 1], [9, 1], [9, 1], [9, 1], [9, 1]], { drop: true }, { shut: 1 });
  assert.equal((await sure.check()).outcome, 'PartiallyReproduced');
  const close = await ruled([[6, 6], [5, 6], [6, 5], [6, 5], [0, 10]], { drop: true }, { shut: 1 });
  assert.deepEqual(surePlaces(close.c.list, close.c.opened, ['Ada 4']), []);
  assert.match((await close.check()).reasoning, /could change the winner/);
});

test('countback: level on points, most top marks wins, and nobody may announce the other', async () => {
  const rows = [[10, 9], [5, 7], [8, 7]], tieBreak = 'countback'; // 23 each; Lemon has the 10
  const { c, check } = await ruled(rows, { tieBreak });
  assert.deepEqual(c.announced, { totals: [23, 23], winner: 0 });
  assert.equal((await check()).outcome, 'Reproduced');
  c.announced.winner = 1;
  assert.equal((await check()).outcome, 'FailedToReproduce');
  // Without the rule, either may be announced.
  const plain = await ruled(rows, {});
  plain.c.announced.winner = 1;
  assert.equal((await plain.check()).outcome, 'Reproduced');
  // Same top mark: go on to the next one down. 10,6,4 beats 10,5,5.
  assert.equal((await ruled([[10, 10], [5, 6], [5, 4]], { tieBreak })).c.announced.winner, 1);
  // Exactly the same marks: a real tie, either way round.
  const same = await ruled([[10, 5], [5, 10], [6, 6]], { tieBreak, places: 2 });
  for (const order of [[0, 1], [1, 0]]) { same.c.announced = { ...same.c.announced, winner: order[0], order }; assert.equal((await same.check()).outcome, 'Reproduced'); }
});

test('countback works for picks too: most 1sts', async () => {
  // Lemon: 3 + 1. Carrot: 2 + 2. Level on 4.
  const { c, check } = await ruled([[3, 2, 1, 0], [1, 2, 0, 3], [0, 0, 2, 3]].map(r => r), { picks: [3, 2, 1], places: 3, tieBreak: 'countback' }, { edit: (s, i) => { if (i === 2) s.scores = { Lemon: 0, Carrot: 0, Plum: 3, Ginger: 2 }; } });
  assert.equal((await check()).outcome, 'FailedToReproduce'); // that last ballot has only two picks
  const ok = await ruled([[3, 2, 1, 0], [1, 2, 0, 3], [0, 1, 2, 3], [2, 1, 3, 0]], { picks: [3, 2, 1], places: 4, tieBreak: 'countback' });
  assert.deepEqual(ok.c.announced.totals, [6, 6, 6, 6]);
  assert.deepEqual(ok.c.announced.order, [3, 0, 2, 1]); // Ginger two 1sts; Lemon 3,2,1; Plum 3,2,1; Carrot none
  assert.equal((await ok.check()).outcome, 'Reproduced');
  assert.ok(c);
});

test('tie-break by criteria, in the order agreed', async () => {
  const cs = [{ name: 'Taste', weight: 50 }, { name: 'Looks', weight: 50 }], rows = [[[9, 5], [5, 9]], [[8, 6], [6, 8]], [[7, 7], [7, 7]]];
  for (const [tieBreak, winner] of [[[0], 0], [[1], 1], [[1, 0], 1]]) {
    const { c, check } = await ruled(rows, { criteria: cs, tieBreak });
    assert.deepEqual(c.announced.totals, [2100, 2100]);
    assert.equal(c.announced.winner, winner);
    assert.equal((await check()).outcome, 'Reproduced');
    c.announced.winner = 1 - winner;
    assert.equal((await check()).outcome, 'FailedToReproduce');
  }
});

test('caught: any of these rules changed after locking', async () => {
  const rows = [[10, 9], [5, 7], [8, 7], [1, 1], [1, 1]];
  for (const [rules, change] of [[{ tieBreak: 'countback' }, l => { delete l.tieBreak; }], [{ drop: true }, l => { delete l.drop; }], [{}, l => { l.drop = true; }], [{ scale: { top: 20, per: 2 } }, l => { l.scale.per = 1; }], [{ notes: true }, l => { delete l.notes; }]]) {
    const { c } = await ruled(rows, rules), was = await fingerprint(c.list);
    change(c.list);
    assert.match((await checkContest(c, was)).reasoning, /not the one that was locked/);
  }
});

test('a comment is sealed with the scores, and only where the contest allows it', async () => {
  const rows = [[9, 1], [9, 1], [9, 1]], say = notes => ({ edit: (s, i) => { if (!i) s.notes = notes; } });
  const { c, check } = await ruled(rows, { notes: true }, say({ Lemon: 'Lovely crumb' })), r = await check();
  assert.equal(r.outcome, 'Reproduced');
  assert.doesNotMatch(JSON.stringify(r), /crumb/); // never on the permanent record
  c.opened[0].notes.Lemon = 'Soggy';
  assert.match((await check()).reasoning, /did not match what was locked/);
  for (const [rules, notes] of [[{}, { Lemon: 'x' }], [{ notes: true }, { Nobody: 'x' }], [{ notes: true }, { Lemon: 5 }], [{ notes: true }, { Lemon: ' ' }], [{ notes: true }, { Lemon: 'x'.repeat(301) }], [{ notes: true }, 'x'], [{ notes: true }, null]]) {
    assert.match((await (await ruled(rows, rules, say(notes))).check()).reasoning, /comment that is not allowed/, JSON.stringify([rules, notes])?.slice(0, 60));
  }
});

test('settings of these rules that are not allowed', async () => {
  const five = Array(5).fill([1, 1]), three = five.slice(2), marks = Array(3).fill([[1, 1, 1], [1, 1, 1]]);
  const bad = [[five, { drop: false }], [five, { drop: 1 }], [three, { drop: true }], [five, { drop: true, sitOut: true, out: {} }], [five, { drop: true, picks: [1] }],
    [three, { scale: { top: 0, per: 1 } }], [three, { scale: { top: 1001, per: 1 } }], [three, { scale: { top: 10, per: 3 } }], [three, { scale: { top: 5, per: 2 } }], [three, { scale: { top: 10 } }], [three, { scale: { top: 10, per: 1, x: 1 } }], [three, { scale: null }], [three, { scale: { top: 10, per: 1 }, picks: [1] }],
    [three, { tieBreak: 'coin' }], [three, { tieBreak: [0] }], [three, { tieBreak: null }], [three, { tieBreak: 'countback', sitOut: true, out: {} }], [three, { notes: false }],
    ...[[], [3], [0, 0], [-1], ['0'], [, 1], 'countback'].map(tieBreak => [marks, { criteria, tieBreak }])];
  for (const [rows, rules] of bad) {
    const { c } = await ruled(rows, {});
    Object.assign(c.list, rules);
    assert.match((await checkContest(c, await fingerprint(c.list))).reasoning, /not allowed/, JSON.stringify(rules));
  }
});
