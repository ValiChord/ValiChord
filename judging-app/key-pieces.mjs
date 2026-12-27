/**
 * key-pieces.mjs: a locked copy of a scoresheet that everybody else, together,
 * can open. It is why a judge's scores still count if their phone goes quiet.
 *
 * The copy is encrypted with a key used once. The key is cut into as many pieces
 * as there are other people in the contest. All the pieces give the key; any
 * fewer give nothing at all, not even a hint.
 */
const KEY_BYTES = 32, IV_BYTES = 12;
const PAGE = 4096; // copies are padded to whole pages, so size does not hint at scores
const { subtle } = globalThis.crypto;

const random = n => globalThis.crypto.getRandomValues(new Uint8Array(n));
const mix = (a, b) => a.map((x, i) => x ^ b[i]);
const toHex = b => [...b].map(x => x.toString(16).padStart(2, '0')).join('');
const fromHex = h => Uint8Array.from(h.match(/../g) ?? [], x => parseInt(x, 16));
const aes = (key, use) => subtle.importKey('raw', key, 'AES-GCM', false, [use]);

/** Returns the locked copy as text, and one piece of its key per holder. */
export async function lockCopy(sheet, holders) {
  if (holders.length < 2) throw new Error('a locked copy needs at least two holders');
  const key = random(KEY_BYTES), iv = random(IV_BYTES);
  const text = new TextEncoder().encode(JSON.stringify(sheet));
  const page = new Uint8Array(Math.ceil((text.length + 1) / PAGE) * PAGE).fill(32); // spaces: harmless in JSON
  page.set(text);
  const locked = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, await aes(key, 'encrypt'), page));
  const pieces = holders.slice(1).map(() => random(KEY_BYTES));
  pieces.unshift(pieces.reduce(mix, key));
  return { copy: toHex(iv) + toHex(locked), pieces: Object.fromEntries(holders.map((h, i) => [h, toHex(pieces[i])])) };
}

export const isPiece = p => typeof p === 'string' && /^[0-9a-f]{64}$/.test(p);

/** Opens a locked copy with every piece of its key. Returns null if it will not open. */
export async function openCopy(copy, pieces) {
  try {
    if (!pieces.length || !pieces.every(isPiece)) return null;
    const all = fromHex(copy), key = pieces.map(fromHex).reduce(mix);
    const page = await subtle.decrypt({ name: 'AES-GCM', iv: all.slice(0, IV_BYTES) }, await aes(key, 'decrypt'), all.slice(IV_BYTES));
    return JSON.parse(new TextDecoder().decode(page));
  } catch { return null; }
}
