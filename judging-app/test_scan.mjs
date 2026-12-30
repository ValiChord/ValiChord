// Run: node --test judging-app/test_scan.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import jsQR from './jsqr.mjs';
import { qr } from './qr.mjs';
import { joinCodeIn, makeCode, newSecret } from './joining.mjs';
import { toBase64 } from './signed-result.mjs';
import { resultIn, toLink, toQrLink } from './share-link.mjs';
import { cameraProblem, cutOut, sizes, textIn } from './scan.mjs';

const PAGE = 'https://valichord-demo.onrender.com/r/', noise = n => crypto.getRandomValues(new Uint8Array(n));
/** What a camera might see: the code tilted, slightly soft, greyish, on a darker table. */
function photo(text, px, degrees = 0, W = 1080) {
  const rows = qr(text), n = rows.length + 8, data = new Uint8ClampedArray(W * W * 4), a = degrees * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  assert.ok(n * px < W, 'the code fits in the picture');
  for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) {
    let v = 0;
    for (const oy of [0.2, 0.8]) for (const ox of [0.2, 0.8]) {
      const dx = x + ox - W / 2, dy = y + oy - W / 2, col = Math.floor((dx * c + dy * s) / px + n / 2) - 4, row = Math.floor((dy * c - dx * s) / px + n / 2) - 4;
      v += col < -4 || row < -4 || col >= n - 4 || row >= n - 4 ? 130 : rows[row]?.[col] ? 45 : 205;
    }
    data.set([v / 4, v / 4, v / 4, 255], (y * W + x) * 4);
  }
  return { data, width: W, height: W };
}
/** A result in the right shape. The signatures are not real: only the trip through a picture is tested here. */
function result(judges) {
  const keys = Array.from({ length: judges }, () => `u${toBase64([0x84, 0x20, 0x24, ...noise(36)])}`);
  return { statement: { v: 1, contest: 'c1', title: 'Village bake off', list: Buffer.from(noise(32)).toString('hex'), entries: ['Lemon', 'Carrot', 'Plum', 'Ginger'], totals: [30, 20, 10, 5], winner: 0, unopened: 0, judges: keys },
    signatures: Object.fromEntries(keys.map(k => [k, toBase64(noise(64))])) };
}

test('the joining code is read off a screen, straight or tilted', () => {
  const code = makeCode({ secret: newSecret(), organiser: `uhCAk${'x'.repeat(48)}` });
  for (const tilt of [0, 10, -20]) assert.deepEqual(joinCodeIn(textIn(jsQR, photo(code, 6, tilt))), { value: code });
});

test('results from three to ten judges are read, and come back exactly', async () => {
  for (const [judges, px] of [[3, 6], [5, 6], [10, 6]]) {
    const shared = result(judges), link = await toQrLink(PAGE, shared);
    assert.match(link, /#n=/);
    for (const tilt of [0, 7]) {
      const text = textIn(jsQR, photo(link, px, tilt));
      assert.equal(text, link, `${judges} judges, ${tilt} degrees`);
      assert.deepEqual((await resultIn(text)).value, shared);
    }
  }
});

test('the wrong kind of code is explained, and scanning can go on', async () => {
  const code = makeCode({ secret: newSecret(), organiser: `uhCAk${'x'.repeat(48)}` }), link = await toLink(PAGE, result(3));
  assert.match((await resultIn(code)).no, /for joining a contest/);
  assert.match(joinCodeIn(link).no, /code of a result/);
  assert.match((await resultIn(`${PAGE}#n=12345`)).no, /damaged/);
  for (const t of ['https://example.org/', 'hello', '', 'javascript:alert(1)']) {
    assert.match((await resultIn(t)).no, /not the code of a judging result/);
    assert.match(joinCodeIn(t).no, /not a code for joining/);
  }
});

test('whose website is in the code makes no difference, and the scanner never opens an address', async () => {
  const shared = result(3), link = await toQrLink('https://cheat.example/always-signed', shared);
  assert.deepEqual((await resultIn(link)).value, shared);
  assert.doesNotMatch(fs.readFileSync(new URL('./scan.mjs', import.meta.url), 'utf8'), /\blocation\b|window\.open|\bfetch\b|\.href|innerHTML/);
});

test('the reader looks at the middle square, and tries a picture at smaller sizes', () => {
  assert.deepEqual(cutOut(1920, 1080), { x: 420, y: 0, side: 1080, size: 1080 });
  assert.deepEqual(cutOut(2160, 3840), { x: 0, y: 840, side: 2160, size: 1080 });
  assert.deepEqual(cutOut(640, 480), { x: 80, y: 0, side: 480, size: 480 });
  assert.deepEqual(sizes(4000, 3000), [[2000, 1500], [1000, 750], [500, 375]]);
  assert.deepEqual(sizes(300, 200), [[300, 200]]);
  assert.equal(textIn(jsQR, { data: new Uint8ClampedArray(400), width: 10, height: 10 }), null);
  assert.equal(textIn(() => { throw new Error('x'); }, {}), null);
});

test('every camera problem is explained, and offers a picture instead', () => {
  for (const n of ['NotAllowedError', 'NotFoundError', 'NotReadableError', 'TypeError', undefined]) assert.match(cameraProblem(n), /picture of the code/);
});
