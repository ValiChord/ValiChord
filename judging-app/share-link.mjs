/**
 * share-link.mjs: a judging result inside a link, and what a reader may believe of it.
 *
 *   https://some.page/#r=...
 *
 * Browsers do not send the part after # to whoever hosts the page.
 *
 *   shared = { statement, signatures, full?, look? }
 *     statement, signatures  from signed-result.mjs: what the judges' phones signed
 *     full   { list, opened }: every score, only if the contest's card said so
 *     look   { date, message, colour, logo }: decoration, NOT signed by anybody
 *
 * Everything here can come from a stranger, so readShared trusts none of it.
 */
import { canonical, checkContest, fingerprint, judgedBy, leaders, placesOf } from '../demo/contest-check.mjs';
import { canCheckSignatures, checkSigned } from './signed-result.mjs';

const MAX_BYTES = 200000, MAX_LOGO = 300000;
const isObj = x => !!x && typeof x === 'object' && !Array.isArray(x);
const count = x => Number.isSafeInteger(x) && x >= 0;
const text = (x, max) => typeof x === 'string' && x.length > 0 && x.length <= max;

/** Leaves out the locks of opened sheets: the reader works them out, and the list's fingerprint proves them. */
export async function shareable({ statement, signatures }, { list, opened } = {}, look) {
  const shared = { statement, signatures, ...(look && { look }) };
  if (!list) return shared;
  const locks = Object.fromEntries(Object.entries(list.locks).filter(([j]) => !opened.some(s => s.judge === j)));
  return { ...shared, full: { list: { ...list, locks }, opened } };
}

async function through(stream, bytes, max = Infinity) {
  const out = [], reader = new Blob([bytes]).stream().pipeThrough(stream).getReader();
  let size = 0;
  for (let r; !(r = await reader.read()).done;) {
    size += r.value.length;
    if (size > max) { await reader.cancel(); throw new Error('too big'); }
    out.push(r.value);
  }
  return new Uint8Array(await new Blob(out).arrayBuffer());
}

/** The logo is left out: it is far too big for a link. */
export async function toLink(page, shared) {
  const { logo, ...look } = shared.look ?? {}, { look: _, ...rest } = shared;
  const json = JSON.stringify({ ...rest, ...(Object.keys(look).length && { look }) });
  const packed = await through(new CompressionStream('deflate-raw'), new TextEncoder().encode(json));
  return `${page.split('#')[0]}#r=${btoa(Array.from(packed, b => String.fromCharCode(b)).join('')).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')}`;
}

/** What a link holds, or null if there is nothing readable in it. */
export async function fromLink(link) {
  const packed = /#r=([\w-]+)$/.exec(link)?.[1];
  if (!packed || packed.length > MAX_BYTES) return null;
  try {
    const bytes = Uint8Array.from(atob(packed.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(await through(new DecompressionStream('deflate-raw'), bytes, MAX_BYTES)));
  } catch { return null; }
}

/** Only decoration that is safe to show. Anything odd is dropped. */
function safeLook(look) {
  if (!isObj(look)) return {};
  const { date, message, colour, logo } = look;
  return {
    ...(text(date, 40) && { date }), ...(text(message, 300) && { message }),
    ...(typeof colour === 'string' && /^#[0-9a-f]{6}$/i.test(colour) && { colour }),
    ...(text(logo, MAX_LOGO) && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(logo) && { logo }),
  };
}

/** Can this statement be shown at all, and does it agree with itself? */
function statementProblem(s) {
  const n = Array.isArray(s?.entries) ? s.entries.length : 0;
  const readable = isObj(s) && s.v === 1 && n >= 2 && n <= 30 && s.entries.every(e => text(e, 200)) && new Set(s.entries).size === n
    && text(s.contest, 200) && (s.title === undefined || text(s.title, 80)) && typeof s.list === 'string'
    && [s.totals, ...(s.judgedBy === undefined ? [] : [s.judgedBy])].every(a => Array.isArray(a) && a.length === n && Array.from(a).every(count))
    && (s.judgedBy ?? []).every(c => c > 0) && count(s.unopened) && Array.isArray(s.judges) && s.unopened < s.judges.length
    && (s.order === undefined || (Array.isArray(s.order) && s.order.length > 0 && s.order.length <= n && new Set(s.order).size === s.order.length));
  if (!readable) return 'this is not a judging result, or it is damaged';
  const order = s.order ?? [s.winner], best = placesOf(s.totals, order.length, s.judgedBy), per = i => s.judgedBy?.[i] ?? 1;
  // Tied entries may be placed either way round.
  const ok = order[0] === s.winner && leaders(s.totals, s.judgedBy).includes(s.winner)
    && order.every((e, i) => e in s.totals && s.totals[e] * per(best[i]) === s.totals[best[i]] * per(e));
  return ok ? null : 'the winners named are not the ones with the best points';
}

/** Do these scores belong to this result, and do they add up to it? */
async function fullProblem(s, full) {
  if (!isObj(full.list) || !isObj(full.list.locks) || !Array.isArray(full.opened) || !full.opened.every(isObj)) return 'the scores are damaged';
  const { opened } = full, shut = Object.keys(full.list.locks);
  const list = { ...full.list, locks: { ...full.list.locks } };
  for (const sheet of opened) list.locks[sheet.judge] = await fingerprint(sheet);
  if (await fingerprint(list) !== s.list) return 'the scores are not the ones the judges locked';
  const same = canonical([list.entries, list.contest, Object.keys(list.locks).length, shut.length, list.sitOut ? judgedBy(list) : null])
    === canonical([s.entries, s.contest, s.judges.length, s.unopened, s.judgedBy ?? null]);
  if (!same) return 'the scores are not from this contest';
  const announced = { totals: s.totals, winner: s.winner, ...(s.order && { order: s.order }), ...(shut.length && { unopened: shut }) };
  const { outcome, reasoning } = await checkContest({ list, opened, announced }, s.list);
  return ['Reproduced', 'PartiallyReproduced'].includes(outcome) ? null : reasoning;
}

/**
 * Everything the page may show:
 *   { problem }                                  do not show a winner at all
 *   { statement, order, signatures, scores?, look }
 *       signatures  { of, signed, bad, missing } as counts, or null: this browser cannot check them
 *       scores      { list, opened }: present only when every sum was redone here and agreed
 */
export async function readShared(shared) {
  try {
    const s = shared?.statement, problem = statementProblem(s);
    if (problem) return { problem };
    // Malformed judges' keys are a problem in any browser, so look before asking what it can do.
    const c = await checkSigned(shared);
    if (c.problem) return { problem: c.problem };
    const wrong = shared.full === undefined ? null : isObj(shared.full) ? await fullProblem(s, shared.full) : 'the scores are damaged';
    if (wrong) return { problem: wrong };
    const signatures = await canCheckSignatures() ? { of: c.of, signed: c.signed.length, bad: c.bad.length, missing: c.missing.length } : null;
    return { statement: s, order: s.order ?? [s.winner], signatures, look: safeLook(shared.look),
      ...(shared.full && { scores: { list: shared.full.list, opened: shared.full.opened } }) };
  } catch { return { problem: 'this result could not be read' }; }
}
