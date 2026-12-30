/**
 * signed-result.mjs: the result, signed by the judges' phones.
 *
 * Each judge's phone signs only a result it has checked and agrees with. Anyone
 * can test the signatures later, with no network and no Holochain, using the
 * browser's own Ed25519. The signed text has no judges' names and no scores.
 *
 * It proves that the holders of these keys approved exactly this result. It does
 * NOT prove who held the phones: say "signed by 5 judges' phones", never "signed
 * by these 5 people". Somebody could invent a contest with phones of their own.
 *
 * The keys of ALL the judges are inside the signed text, so nobody can drop a
 * missing judge to make "4 of 5 signed" look like "4 of 4".
 */
import { fingerprint, judgedBy } from '../demo/contest-check.mjs';

/** Written into the courier module too, so that it can never be made to sign anything else. */
const LABEL = 'ValiChord judging result v1\n';
const AGREES = ['Reproduced', 'PartiallyReproduced'];
const isObj = x => !!x && typeof x === 'object' && !Array.isArray(x);

/** What every phone signs. Each phone works it out for itself, from what it holds. */
export async function resultStatement(g) {
  const { list, said, card } = g;
  return {
    v: 1, contest: card.cid, ...(card.title && { title: card.title }), list: await fingerprint(list), entries: list.entries,
    totals: said.totals, winner: said.winner, ...(said.order && { order: said.order }),
    // Needed to follow the averages when judges sat out.
    ...(list.sitOut && { judgedBy: judgedBy(list) }),
    // How to read the points: shown divided by `per`, highest and lowest left out, ties settled by an agreed rule.
    ...(list.scale?.per > 1 && { per: list.scale.per }), ...(list.drop && { drop: true }), ...(list.tieBreak && { tieBreak: true }),
    // How many judges the contest went on without. A number, not names. Phones only score in such a contest if they agreed to it.
    ...(card.instead && { without: card.instead.left.length }),
    unopened: said.unopened?.length ?? 0, judges: card.judges.map(j => j.key),
  };
}

/** The fingerprint this judge's phone should sign, or null if its own check did not agree. */
export const toSign = async (g, outcome) => (AGREES.includes(outcome) ? fingerprint(await resultStatement(g)) : null);

export const fromBase64 = s => Uint8Array.from(atob(s.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
export const toBase64 = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');

/** The 32-byte Ed25519 key inside a Holochain agent key ("uhCAk..."), or null. */
export function rawKey(agent) {
  if (typeof agent !== 'string' || !/^u[\w-]{52}$/.test(agent)) return null;
  const b = fromBase64(agent.slice(1));
  return b[0] === 0x84 && b[1] === 0x20 && b[2] === 0x24 ? b.slice(3, 35) : null;
}

/** Did this key sign this statement? Never throws: anything unreadable is a no. */
export async function signatureOk(statement, agent, signature) {
  try {
    const raw = rawKey(agent), sig = fromBase64(signature);
    if (!raw || sig.length !== 64) return false;
    const key = await globalThis.crypto.subtle.importKey('raw', raw, { name: 'Ed25519' }, false, ['verify']);
    return await globalThis.crypto.subtle.verify({ name: 'Ed25519' }, key, sig, new TextEncoder().encode(LABEL + await fingerprint(statement)));
  } catch { return false; }
}

/** Is this phone or browser able to test signatures at all? If not, say so: never show "not signed". */
export async function canCheckSignatures() {
  try { await globalThis.crypto.subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify']); return true; } catch { return false; }
}

/**
 * Test a signed result with nothing but the file itself.
 *   file: { statement, signatures: { judgeKey: signature } }
 * Returns { of, signed: [keys], bad: [keys], missing: [keys] }, or { problem }.
 * `bad` came with a signature that is not for this result: treat as not signed.
 */
export async function checkSigned(file) {
  const s = file?.statement, signatures = file?.signatures;
  if (!isObj(s) || !isObj(signatures) || s.v !== 1 || !Array.isArray(s.judges) || !s.judges.length || s.judges.length > 20) return { problem: 'this is not a signed judging result' };
  const raw = s.judges.map(rawKey);
  if (raw.includes(null) || new Set(raw.map(String)).size !== raw.length) return { problem: 'the list of judges\' phones is malformed' };
  const has = k => Object.hasOwn(signatures, k), good = await Promise.all(s.judges.map(k => has(k) && signatureOk(s, k, signatures[k])));
  const those = f => s.judges.filter((k, i) => f(k, i));
  return { of: s.judges.length, signed: those((_, i) => good[i]), bad: those((k, i) => has(k) && !good[i]), missing: those(k => !has(k)) };
}

/** The file a phone can save or share, with every signature it has heard. */
export const signedFile = async g => ({ statement: await resultStatement(g), signatures: Object.fromEntries(g.card.judges.filter(j => g.signatures[j.key]).map(j => [j.key, g.signatures[j.key]])) });
