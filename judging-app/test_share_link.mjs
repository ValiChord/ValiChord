// Run: node --test judging-app/test_share_link.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fingerprint, judgedBy, newSecret, placesOf, tieKeys, totals } from '../demo/contest-check.mjs';
import { cardProblem } from './contest-notes.mjs';
import { resultStatement, toBase64 } from './signed-result.mjs';
import { fromLink, readShared, shareable, toLink, toQrLink } from './share-link.mjs';
import { qr } from './qr.mjs';
import { panel, placeName, tieNote } from './result-words.mjs';

const { subtle } = globalThis.crypto, PAGE = 'https://example.org/result.html';
async function phone() {
  const { privateKey, publicKey } = await subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const agent = `u${toBase64([0x84, 0x20, 0x24, ...new Uint8Array(await subtle.exportKey('raw', publicKey)), 0, 0, 0, 0])}`;
  return { agent, sign: async s => toBase64(new Uint8Array(await subtle.sign({ name: 'Ed25519' }, privateKey, new TextEncoder().encode(`ValiChord judging result v1\n${await fingerprint(s)}`)))) };
}
const phones = await Promise.all(Array.from({ length: 10 }, phone));

/** A real contest, signed. `change` is what a cheat does to the announcement before the phones sign. */
async function contest({ n = 3, rules = {}, score = (j, e) => (j * 3 + e * 2) % 6 + 4, entries = ['Lemon', 'Carrot', 'Plum', 'Ginger'], out, shut = [], change = {}, signers = n, look, notes, instead } = {}) {
  const sheets = phones.slice(0, n).map((_, j) => ({ judge: `Judge ${j + 1}`, scores: Object.fromEntries(entries.map((e, k) => [e, score(j, k)])), secret: newSecret(), ...(notes && { notes: { [entries[j % entries.length]]: `${notes} ${j}` } }) }));
  const list = { contest: 'c1', entries, ...rules, ...(out && { out }), locks: Object.fromEntries(await Promise.all(sheets.map(async s => [s.judge, await fingerprint(s)]))) };
  const opened = sheets.filter(s => !shut.includes(s.judge)), sums = totals(opened, entries, rules.criteria, rules.drop), order = placesOf(sums, rules.places ?? 1, rules.sitOut && judgedBy(list), tieKeys(list, opened));
  const said = { totals: sums, winner: order[0], ...(rules.places && { order }), ...(shut.length && { unopened: shut }), ...change };
  const statement = await resultStatement({ list, said, card: { cid: 'c1', title: 'Village bake off', ...(instead && { instead }), judges: phones.slice(0, n).map(p => ({ key: p.agent })) } });
  const signatures = Object.fromEntries(await Promise.all(phones.slice(0, signers).map(async p => [p.agent, await p.sign(statement)])));
  return { short: await shareable({ statement, signatures }, undefined, look), full: await shareable({ statement, signatures }, { list, opened }, look) };
}
const round = async x => readShared(await fromLink(await toLink(PAGE, x)));

test('short and full links come back whole and check out', async () => {
  const { short, full } = await contest(), a = await round(short), b = await round(full);
  assert.deepEqual(a.signatures, { of: 3, signed: 3, bad: 0, missing: 0 });
  assert.equal(a.statement.title, 'Village bake off');
  assert.equal(a.scores, undefined);
  assert.equal(b.scores.opened.length, 3);
});

test('the short link names no judge and shows no score', async () => {
  const { short } = await contest(), back = await fromLink(await toLink(PAGE, short));
  assert.doesNotMatch(JSON.stringify(back), /Judge|scores|secret/);
});

test('every way of judging survives the trip', async () => {
  const cases = [
    { rules: { criteria: [{ name: 'taste', weight: 70 }, { name: 'looks', weight: 30 }], places: 2 }, score: (j, e) => [(j + e) % 10, (e * 3) % 10] },
    { rules: { picks: [5, 3], places: 3 }, score: (_, e) => [5, 3, 0, 0][e] },
    { rules: { sitOut: true, places: 2 }, out: { 'Judge 1': ['Lemon'] }, score: (j, e) => (j === 0 && e === 0 ? 'out' : 9 - e) },
    { n: 5, shut: ['Judge 5'], score: (_, e) => (e ? 1 : 10) },
  ];
  cases.push({ n: 5, rules: { drop: true, scale: { top: 20, per: 2 }, tieBreak: 'countback', notes: true, places: 2 }, notes: 'Good' });
  for (const c of cases) {
    const { full, short } = await contest(c);
    assert.equal((await round(full)).problem, undefined, JSON.stringify(c.rules));
    assert.deepEqual(await fromLink(await toQrLink(PAGE, full)), short);
    assert.match(await toQrLink(PAGE, full), /#n=/);
  }
});

test('changing one score, one total, the name or the winner is caught', async () => {
  const { full, short } = await contest(), edit = (x, f) => { const y = structuredClone(x); f(y); return y; };
  assert.match((await round(edit(full, x => { x.full.opened[0].scores.Lemon = 0; }))).problem, /not the ones the judges locked/);
  assert.match((await round(edit(full, x => { x.statement.totals[0] += 1; }))).problem, /./);
  assert.match((await round(edit(short, x => { x.statement.winner = 0; }))).problem, /best points/);
  for (const f of [x => { x.statement.title = 'National final'; }, x => { x.statement.totals[x.statement.winner] += 1; }]) {
    assert.deepEqual((await round(edit(short, f))).signatures, { of: 3, signed: 0, bad: 3, missing: 0 });
  }
});

test('even if every phone signed, a wrong winner or wrong sums are refused', async () => {
  const wrong = await contest({ change: { totals: [30, 1, 1, 1], winner: 0 } });
  assert.match((await round(wrong.full)).problem, /do not|not what/);
  // The short form has no scores, so it can only catch a result that contradicts itself.
  assert.equal((await round(wrong.short)).problem, undefined);
  assert.match((await round((await contest({ change: { totals: [1, 30, 1, 1], winner: 0 } })).short)).problem, /best points/);
});

test('scores from another contest cannot be pinned to this one', async () => {
  const a = await contest(), b = await contest();
  assert.match((await round({ ...a.full, full: b.full.full })).problem, /not the ones/);
});

test('comments travel only with the scores, and how points are worked out is signed', async () => {
  const { full, short } = await contest({ n: 5, rules: { drop: true, scale: { top: 20, per: 2 }, notes: true }, notes: 'Lovely crumb' });
  assert.doesNotMatch(JSON.stringify(short), /crumb/);
  assert.equal((await round(full)).scores.opened[0].notes.Lemon, 'Lovely crumb 0');
  assert.deepEqual([short.statement.per, short.statement.drop], [2, true]);
  for (const change of [{ per: 10 }, { per: undefined }, { drop: undefined }, { tieBreak: true }]) {
    const x = structuredClone(full), y = structuredClone(short);
    Object.assign(x.statement, change); Object.assign(y.statement, change);
    assert.match((await round(x)).problem, /not from this contest/, JSON.stringify(change));
    assert.equal((await round(y)).signatures.signed, 0);
  }
  for (const change of [{ per: 3 }, { per: '2' }, { drop: 1 }, { tieBreak: 'countback' }]) assert.ok((await round({ ...short, statement: { ...short.statement, ...change } })).problem);
});

test('a judge the contest went on without is shown in every form, and cannot be hidden', async () => {
  const { short, full } = await contest({ n: 4, instead: { cid: 'c0', left: ['Bob'] } });
  for (const x of [short, full, await fromLink(await toQrLink(PAGE, full))]) {
    const view = await round(x);
    assert.equal(view.signatures.signed, 4);
    assert.match(panel(view).lines.join(' '), /went on without 1 judge\. No locked scores from that judge/);
    assert.doesNotMatch(JSON.stringify(view), /Bob/);
  }
  assert.match(await toQrLink(PAGE, short), /#n=/);
  const { without, ...hidden } = short.statement;
  assert.equal((await round({ ...short, statement: hidden })).signatures.signed, 0);
  assert.doesNotMatch(panel(await round((await contest()).short)).lines.join(' '), /went on without/);
  for (const bad of [0, -1, 1.5, '1', 21, null, true]) assert.ok((await round({ ...short, statement: { ...short.statement, without: bad } })).problem, String(bad));
});

test('a missing signature is counted, never hidden', async () => {
  assert.deepEqual((await round((await contest({ n: 5, signers: 4 })).short)).signatures, { of: 5, signed: 4, bad: 0, missing: 1 });
});

test('decoration is only decoration, and the logo stays out of the link', async () => {
  const logo = 'data:image/png;base64,AAAA', good = { date: '28 December 2026', message: 'Thank you', colour: '#aa3300' };
  const { short } = await contest({ look: { ...good, logo } });
  assert.deepEqual((await round(short)).look, good);
  assert.deepEqual((await readShared(short)).look, { ...good, logo });
  const odd = { date: 5, message: 'x'.repeat(301), colour: 'red;background:url(//x)', logo: 'data:image/svg+xml;base64,AAAA' };
  assert.deepEqual((await readShared({ ...short, look: odd })).look, {});
});

test('rubbish never throws', async () => {
  for (const l of ['', PAGE, `${PAGE}#r=`, `${PAGE}#r=%%%`, `${PAGE}#r=AAAA`, `${PAGE}#r=${'A'.repeat(300000)}`]) assert.equal(await fromLink(l), null);
  const { full } = await contest();
  for (const x of [null, 5, {}, { statement: {} }, { ...full, signatures: null }, { ...full, full: 5 }, { ...full, full: { list: {}, opened: [] } }, { ...full, full: { ...full.full, opened: [null] } }]) assert.ok((await readShared(x)).problem);
  for (const [k, v] of Object.entries({ totals: ['<b>', 1, 1, 1], entries: ['a', 'a', 'b', 'c'], winner: 'constructor', order: [0, 0], title: {}, unopened: 3, judges: [] })) {
    assert.ok((await readShared({ ...full, statement: { ...full.statement, [k]: v } })).problem, k);
  }
});

test('a tiny link that unpacks to something huge is refused', async () => {
  const link = await toLink(PAGE, { statement: 'a'.repeat(5000000) });
  assert.ok(link.length < 20000);
  assert.equal(await fromLink(link), null);
});

test('ten judges and twelve entries still fit in a QR code', async t => {
  const entries = Array.from({ length: 12 }, (_, i) => `Entry number ${i + 1}`);
  for (const n of [3, 5, 10]) {
    const { short, full } = await contest({ n, entries }), [s, f, q] = [await toLink(PAGE, short), await toLink(PAGE, full), await toQrLink(PAGE, full)], code = qr(q);
    t.diagnostic(`${n} judges: short ${s.length}, full ${f.length}, QR ${code.length} squares across (was ${qr(s).length})`);
    // 117 across was read off a screen by a real phone on 29 Dec 2026; 141 was not.
    assert.ok(code.length <= 117);
  }
});

test('the QR link brings back exactly the short result, whatever the contest', async () => {
  const look = { date: '28 December 2026', message: 'Diolch â phawb', colour: '#aa3300' };
  const cases = [{}, { n: 10 }, { n: 5, signers: 3, look }, { rules: { sitOut: true, places: 2 }, out: { 'Judge 1': ['Lemon'] }, score: (j, e) => (j === 0 && e === 0 ? 'out' : 9 - e) }, { n: 5, shut: ['Judge 5'], score: (_, e) => (e ? 1 : 10) }];
  for (const c of cases) {
    const { short, full } = await contest(c), link = await toQrLink(PAGE, { ...full, look: { ...c.look, logo: 'data:image/png;base64,AAAA' } });
    assert.match(link, /#n=\d+$/);
    assert.deepEqual(await fromLink(link), short);
    assert.deepEqual(await round(short), await readShared(await fromLink(link)));
  }
});

test('an odd result falls back to the usual link, and a damaged QR link never passes', async () => {
  const { short } = await contest(), odd = structuredClone(short);
  odd.statement.extra = 'x';
  assert.match(await toQrLink(PAGE, odd), /#r=/);
  assert.deepEqual(await fromLink(await toQrLink(PAGE, odd)), odd);
  const link = await toQrLink(PAGE, short), start = link.indexOf('#n=') + 3;
  for (let i = start; i < link.length; i += 7) {
    const v = await readShared(await fromLink(link.slice(0, i) + (Number(link[i]) + 1) % 10 + link.slice(i + 1)));
    assert.ok(v.problem || v.signatures.signed < 3, `digit ${i - start}`);
  }
  for (const l of [link.slice(0, -1), link.slice(0, start + 40), `${PAGE}#n=`, `${PAGE}#n=0`, `${PAGE}#n=1`, `${PAGE}#n=${'9'.repeat(8000)}`, `${PAGE}#n=${'9'.repeat(8001)}`]) assert.ok((await readShared(await fromLink(l))).problem);
});

test('the QR code maker: known answers, and text that is too long', async () => {
  const known = m => fingerprint(m.map(r => r.map(Number).join('')));
  assert.equal(await known(qr('https://example.org/#r=abc', 0)), 'a8138eb126d2dace64edad0f21c9bb5826c198500cb089366716292d3dfcc2b0');
  assert.equal(await known(qr('x'.repeat(1700), 3)), 'e423a99847a6f4143ba377c000bcd69607ff3e83269fab3b2a02a5752c2a6178');
  assert.equal(qr('x'.repeat(2954)), null);
});

test('the name and the choice to show scores are on the card judges see', () => {
  const card = { entries: ['a', 'b'], judges: ['1', '2', '3'].map(k => ({ key: k, name: k })) };
  assert.equal(cardProblem({ ...card, title: 'Village bake off', share: 'full' }), null);
  for (const x of [{ title: ' ' }, { title: 5 }, { title: 'x'.repeat(81) }, { share: 'short' }, { share: undefined }]) assert.ok(cardProblem({ ...card, ...x }));
});

test('the check panel never says more than was checked', () => {
  const statement = { entries: ['a', 'b'], totals: [2, 1], unopened: 0 }, say = (signatures, x = {}) => panel({ statement: { ...statement, ...x.s }, signatures, look: {}, ...x });
  const c = (signed, bad, missing) => ({ of: 5, signed, bad, missing });
  assert.deepEqual([say(c(5, 0, 0)).kind, say(c(5, 0, 0)).head], ['good', 'Signed by all 5 judges’ phones']);
  assert.deepEqual([say(c(4, 0, 1)).kind, say(c(4, 0, 1)).head], ['warn', 'Signed by 4 of 5 judges’ phones']);
  for (const x of [c(4, 1, 0), c(0, 5, 0), c(0, 0, 5)]) assert.equal(say(x).kind, 'bad');
  assert.match(say(null).head, /cannot check/);
  assert.match(say(null).lines[0], /not mean it is unsigned/);
  assert.match(say(c(5, 0, 0)).lines.join(), /not who was holding them/);
  assert.match(say(c(5, 0, 0)).lines.join(), /cannot add them up again/);
  assert.match(say(c(5, 0, 0), { scores: {} }).lines.join(), /added up every score again/);
  assert.match(say(c(5, 0, 0), { s: { unopened: 1 } }).lines.join(), /1 scoresheet was never opened/);
});

test('places and ties read properly', () => {
  assert.deepEqual([0, 1, 2, 3, 10, 11, 12, 20, 21].map(placeName), ['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd']);
  const s = { entries: ['Lemon', 'Carrot', 'Plum'], totals: [15, 21, 21] };
  assert.deepEqual(tieNote(s, [1]), ['Tie: Carrot and Plum have the same points.']);
  assert.deepEqual(tieNote({ ...s, judgedBy: [2, 3, 3] }, [0, 1]), ['Tie: Carrot and Plum have the same points.']);
  assert.deepEqual(tieNote({ ...s, totals: [1, 2, 3] }, [2]), []);
});
