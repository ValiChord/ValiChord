// Run: node --test judging-app/test_signed_result.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fingerprint } from '../demo/contest-check.mjs';
import { hear, newContest } from './contest-notes.mjs';
import { canCheckSignatures, checkSigned, rawKey, resultStatement, signatureOk, signedFile, toBase64, toSign } from './signed-result.mjs';

const { subtle } = globalThis.crypto;
/** A pretend phone key in Holochain's shape: 3 bytes of type, the Ed25519 key, 4 of location. */
async function phone() {
  const { privateKey, publicKey } = await subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const raw = new Uint8Array(await subtle.exportKey('raw', publicKey));
  const agent = `u${toBase64([0x84, 0x20, 0x24, ...raw, 0, 0, 0, 0])}`;
  const signText = async t => toBase64(new Uint8Array(await subtle.sign({ name: 'Ed25519' }, privateKey, new TextEncoder().encode(t))));
  return { agent, signText, sign: f => signText(`ValiChord judging result v1\n${f}`) };
}
const phones = await Promise.all([1, 2, 3].map(phone));
function contest(said = { totals: [21, 20], winner: 0 }) {
  const g = newContest();
  hear(g, 'org', { t: 'roster', card: { cid: 'c', entries: ['x', 'y'], judges: phones.map((p, i) => ({ key: p.agent, name: `Secret Name ${i}` })) } });
  hear(g, 'org', { t: 'list', list: { contest: 'c', entries: ['x', 'y'], locks: {} } });
  hear(g, 'org', { t: 'announce', said });
  return g;
}
async function signedContest(who = phones) {
  const g = contest();
  for (const p of who) hear(g, p.agent, { t: 'signed', signature: await p.sign(await toSign(g, 'Reproduced')) });
  return signedFile(g);
}

test('all three signatures check out, from the file alone', async () => {
  const r = await checkSigned(JSON.parse(JSON.stringify(await signedContest())));
  assert.deepEqual([r.signed.length, r.of, r.bad, r.missing], [3, 3, [], []]);
  assert.equal(await canCheckSignatures(), true);
});

test('changing anything at all breaks every signature', async () => {
  const file = await signedContest();
  const change = { v: null, contest: 'd', list: 'x', entries: ['y', 'x'], totals: [22, 20], winner: 1, unopened: 1 };
  assert.deepEqual([...Object.keys(change), 'judges'].sort(), Object.keys(file.statement).sort());
  for (const [k, v] of Object.entries(change).filter(([k]) => k !== 'v')) {
    const r = await checkSigned({ ...file, statement: { ...file.statement, [k]: v } });
    assert.deepEqual([r.signed.length, r.bad.length], [0, 3], k);
  }
  assert.deepEqual((await checkSigned({ ...file, statement: { ...file.statement, extra: 1 } })).signed, []);
});

test('the result says how many judges it went on without, by number and never by name', async () => {
  const g = contest();
  assert.ok(!('without' in await resultStatement(g)));
  g.card = { ...g.card, instead: { cid: 'b', left: ['Secret Name 8', 'Secret Name 9'] } };
  const statement = await resultStatement(g), f = await fingerprint(statement);
  assert.equal(statement.without, 2);
  assert.doesNotMatch(JSON.stringify(statement), /Secret/);
  const signatures = Object.fromEntries(await Promise.all(phones.map(async p => [p.agent, await p.sign(f)])));
  assert.equal((await checkSigned({ statement, signatures })).signed.length, 3);
  const { without, ...hidden } = statement;
  for (const s of [hidden, { ...statement, without: 1 }]) assert.deepEqual((await checkSigned({ statement: s, signatures })).signed, []);
});

test('a missing signature shows, and dropping the judge does not hide it', async () => {
  const file = await signedContest(phones.slice(0, 2));
  const r = await checkSigned(file);
  assert.deepEqual([r.signed.length, r.of, r.missing], [2, 3, [phones[2].agent]]);
  const dropped = await checkSigned({ ...file, statement: { ...file.statement, judges: file.statement.judges.slice(0, 2) } });
  assert.deepEqual([dropped.signed.length, dropped.of], [0, 2]);
});

test('one judge\'s signature is no good for another', async () => {
  const file = await signedContest(phones.slice(0, 1)), [a, b] = phones.map(p => p.agent);
  const r = await checkSigned({ ...file, signatures: { [a]: file.signatures[a], [b]: file.signatures[a], stranger: 'x' } });
  assert.deepEqual([r.signed, r.bad], [[a], [b]]);
});

test('listing one phone twice is refused, even spelled differently', async () => {
  const file = await signedContest(), [a, b] = file.statement.judges;
  const twin = `${a.slice(0, -2)}${a.endsWith('AB') ? 'AC' : 'AB'}`;
  for (const judges of [[a, a, b], [a, twin, b]]) assert.match((await checkSigned({ ...file, statement: { ...file.statement, judges } })).problem, /malformed/);
});

test('a phone signs only a result its own check agreed with', async () => {
  const g = contest();
  assert.match(await toSign(g, 'Reproduced'), /^[0-9a-f]{64}$/);
  assert.match(await toSign(g, 'PartiallyReproduced'), /^[0-9a-f]{64}$/);
  for (const o of ['FailedToReproduce', 'UnableToAssess', undefined]) assert.equal(await toSign(g, o), null);
});

test('phones told different results do not sign the same thing', async () => {
  assert.notEqual(await toSign(contest(), 'Reproduced'), await toSign(contest({ totals: [21, 20], winner: 1 }), 'Reproduced'));
});

test('the signed text has no judges\' names, and says what is missing', async () => {
  const s = await resultStatement(contest({ totals: [21, 20], winner: 0, order: [0, 1], unopened: ['Secret Name 2'] }));
  assert.equal(s.unopened, 1);
  assert.deepEqual(s.order, [0, 1]);
  assert.doesNotMatch(JSON.stringify(s), /Secret/);
});

test('with sitting out, the text says how many judged each entry, not who', async () => {
  const g = contest();
  Object.assign(g.list, { sitOut: true, out: { 'Secret Name 1': ['x'] }, locks: { 'Secret Name 0': '', 'Secret Name 1': '', 'Secret Name 2': '' } });
  const s = await resultStatement(g);
  assert.deepEqual(s.judgedBy, [2, 3]);
  assert.doesNotMatch(JSON.stringify(s), /Secret/);
});

test('a signature without the label does not count', async () => {
  const s = await resultStatement(contest()), f = await fingerprint(s), [p] = phones;
  assert.equal(await signatureOk(s, p.agent, await p.sign(f)), true);
  assert.equal(await signatureOk(s, p.agent, await p.signText(f)), false);
});

test('the first signature heard counts', () => {
  const g = contest();
  hear(g, 'a', { t: 'signed', signature: 'one' }); hear(g, 'a', { t: 'signed', signature: 'two' }); hear(g, 'b', { t: 'signed', signature: 5 });
  assert.deepEqual(g.signatures, { a: 'one' });
});

test('rubbish never throws', async () => {
  const file = await signedContest();
  for (const bad of [null, 5, {}, { statement: {}, signatures: {} }, { ...file, signatures: null }, { ...file, statement: { ...file.statement, judges: ['x'] } }]) assert.ok((await checkSigned(bad)).problem);
  const [a, b, c] = file.statement.judges;
  assert.equal((await checkSigned({ ...file, signatures: { [a]: '', [b]: null, [c]: '%%%' } })).bad.length, 3);
  assert.equal(rawKey(`uhC8k${a.slice(5)}`), null);
});

test('the phone module and this file use the same label', () => {
  const rust = fs.readFileSync(new URL('./courier/src/lib.rs', import.meta.url), 'utf8');
  assert.match(rust, /RESULT_LABEL: &str = "ValiChord judging result v1\\n"/);
});
