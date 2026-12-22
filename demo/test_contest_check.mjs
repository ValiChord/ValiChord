import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonical, checkContest, fingerprint, leaders, newSecret, totals } from './contest-check.mjs';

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
