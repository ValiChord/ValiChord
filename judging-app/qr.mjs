/**
 * qr.mjs: text to a QR code, so the share page loads nothing from anywhere else.
 * Lowest error correction (level L), which packs the most in. A long run of digits at
 * the end goes in as digits, three to every 10 bits; everything before it as bytes.
 * Returns rows of true (dark) and false, or null if the text is too long.
 */
const EC_PER_BLOCK = [7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30];
const BLOCKS = [1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25];

const alignCount = v => (v === 1 ? 0 : Math.floor(v / 7) + 2);
function codewords(v) {
  const n = alignCount(v);
  let bits = (16 * v + 128) * v + 64;
  if (n) bits -= (25 * n - 10) * n - 55;
  if (v >= 7) bits -= 36;
  return Math.floor(bits / 8);
}
const dataCodewords = v => codewords(v) - EC_PER_BLOCK[v - 1] * BLOCKS[v - 1];

function times(x, y) {
  let z = 0;
  for (let i = 7; i >= 0; i--) z = ((z << 1) ^ ((z >>> 7) * 0x11d)) ^ (((y >>> i) & 1) * x);
  return z;
}
function divisor(degree) {
  const d = Array(degree).fill(0);
  d[degree - 1] = 1;
  for (let i = 0, root = 1; i < degree; i++, root = times(root, 2)) d.forEach((_, j) => { d[j] = times(d[j], root) ^ (d[j + 1] ?? 0); });
  return d;
}
function remainder(data, div) {
  const r = div.map(() => 0);
  for (const b of data) {
    const f = b ^ r.shift();
    r.push(0);
    div.forEach((c, i) => { r[i] ^= times(c, f); });
  }
  return r;
}

function split(text) {
  const digits = /\d{20,}$/.exec(text)?.[0] ?? '';
  return { bytes: new TextEncoder().encode(text.slice(0, text.length - digits.length)), digits };
}
const digitCount = v => (v < 10 ? 10 : v < 27 ? 12 : 14);
const bitsNeeded = ({ bytes, digits }, v) => 4 + (v < 10 ? 8 : 16) + bytes.length * 8
  + (digits && 4 + digitCount(v) + Math.floor(digits.length / 3) * 10 + [0, 4, 7][digits.length % 3]);

/** The text as codewords: split into blocks, each with its error correction, then interleaved. */
function pack({ bytes, digits }, v) {
  const bits = [], put = (x, n) => { for (let i = n - 1; i >= 0; i--) bits.push((x >>> i) & 1); };
  put(4, 4);
  put(bytes.length, v < 10 ? 8 : 16);
  bytes.forEach(b => put(b, 8));
  if (digits) {
    put(1, 4);
    put(digits.length, digitCount(v));
    for (const [three] of digits.matchAll(/\d{1,3}/g)) put(Number(three), [0, 4, 7, 10][three.length]);
  }
  const room = dataCodewords(v) * 8;
  put(0, Math.min(4, room - bits.length));
  while (bits.length % 8) bits.push(0);
  for (let pad = 0xec; bits.length < room; pad ^= 0xec ^ 0x11) put(pad, 8);
  const data = Array.from({ length: room / 8 }, (_, i) => bits.slice(i * 8, i * 8 + 8).reduce((a, b) => a * 2 + b));

  const n = BLOCKS[v - 1], ec = EC_PER_BLOCK[v - 1], short = Math.floor(data.length / n), shorts = n - data.length % n, div = divisor(ec);
  let at = 0;
  const blocks = Array.from({ length: n }, (_, i) => data.slice(at, at += short + (i >= shorts)));
  const across = (rows, len) => Array.from({ length: len }, (_, i) => rows.flatMap(r => (i < r.length ? [r[i]] : []))).flat();
  return [...across(blocks, short + 1), ...across(blocks.map(b => remainder(b, div)), ec)];
}

const MASKS = [(x, y) => (x + y) % 2, (x, y) => y % 2, x => x % 3, (x, y) => (x + y) % 3, (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2,
  (x, y) => (x * y) % 2 + (x * y) % 3, (x, y) => ((x * y) % 2 + (x * y) % 3) % 2, (x, y) => ((x + y) % 2 + (x * y) % 3) % 2];

function draw(words, v, mask) {
  const size = v * 4 + 17, m = Array.from({ length: size }, () => Array(size)), set = (x, y, dark) => { if (x >= 0 && y >= 0 && x < size && y < size) m[y][x] = !!dark; };
  for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) { const d = Math.max(Math.abs(dx), Math.abs(dy)); set(cx + dx, cy + dy, d !== 2 && d !== 4); }
  }
  const n = alignCount(v), step = v === 32 ? 26 : Math.ceil((v * 4 + 4) / (n * 2 - 2)) * 2, spots = n ? [6, ...Array.from({ length: n - 1 }, (_, i) => size - 7 - i * step).reverse()] : [];
  spots.forEach((cx, i) => spots.forEach((cy, j) => {
    if ((!i && !j) || (!i && j === n - 1) || (i === n - 1 && !j)) return;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }));
  // Format: level L is 01. Both copies.
  let f = 8 + mask;
  for (let i = 0; i < 10; i++) f = (f << 1) ^ ((f >>> 9) * 0x537);
  f = (((8 + mask) << 10) | f) ^ 0x5412;
  const bit = (x, i) => (x >>> i) & 1;
  for (let i = 0; i < 15; i++) {
    set(8, i < 6 ? i : i < 8 ? i + 1 : size - 15 + i, bit(f, i));
    set(i < 8 ? size - 1 - i : i === 8 ? 7 : 14 - i, 8, bit(f, i));
  }
  set(8, size - 8, true);
  if (v >= 7) {
    let r = v;
    for (let i = 0; i < 12; i++) r = (r << 1) ^ ((r >>> 11) * 0x1f25);
    r |= v << 12;
    for (let i = 0; i < 18; i++) { const a = size - 11 + i % 3, b = Math.floor(i / 3); set(a, b, bit(r, i)); set(b, a, bit(r, i)); }
  }
  let i = 0;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right = 5;
    const up = ((right + 1) & 2) === 0;
    for (let k = 0; k < size; k++) for (const x of [right, right - 1]) {
      const y = up ? size - 1 - k : k;
      if (m[y][x] === undefined) { m[y][x] = ((words[i >>> 3] ?? 0) >>> (7 - (i & 7)) & 1) !== Number(MASKS[mask](x, y) === 0); i++; }
    }
  }
  return m;
}

/** How hard a pattern is for a camera to read: long runs, solid blocks, false corners, too dark or too light. */
function penalty(m) {
  const size = m.length;
  let p = 0, dark = 0;
  for (const rows of [m, m[0].map((_, x) => m.map(r => r[x]))]) for (const r of rows) {
    const s = r.map(Number).join('');
    for (const [run] of s.matchAll(/0{5,}|1{5,}/g)) p += run.length - 2;
    p += 40 * [...s.matchAll(/(?=10111010000|00001011101)/g)].length;
  }
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    dark += m[y][x];
    if (x && y && m[y][x] === m[y - 1][x] && m[y][x] === m[y][x - 1] && m[y][x] === m[y - 1][x - 1]) p += 3;
  }
  return p + 10 * Math.floor(Math.abs(dark / size / size - 0.5) * 20);
}

export function qr(text, mask) {
  const parts = split(text);
  let v = 1;
  while (v <= 40 && bitsNeeded(parts, v) > dataCodewords(v) * 8) v++;
  if (v > 40) return null;
  const words = pack(parts, v), tries = (mask === undefined ? [...MASKS.keys()] : [mask]).map(k => draw(words, v, k));
  return tries.length === 1 ? tries[0] : tries.map(m => [penalty(m), m]).reduce((a, b) => (b[0] < a[0] ? b : a))[1];
}
