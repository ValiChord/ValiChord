/**
 * contest-notes.mjs: what a phone may believe from notes sent straight to it.
 *
 * Notes arrive in a fraction of a second; the permanent record takes seconds.
 * This file turns the judges' notes into a QUICK result to show meanwhile, and
 * later checks that result against the record. The record always wins.
 *
 * The same order as ValiChord itself, by note: every judge first sends a sealed
 * fingerprint of their answer, and only opens the answer once they hold a
 * fingerprint from every other judge.
 *
 * No network code here, so every rule can be tested on its own.
 */
import { fingerprint, newSecret } from '../demo/contest-check.mjs';
import { isPiece, lockCopy, openCopy } from './key-pieces.mjs';

/** Fewest and most judges the app allows. Ten is a choice, not a technical wall: see README. */
export const MIN_JUDGES = 3, MAX_JUDGES = 10;

export const newContest = () => ({
  card: null, organiser: null, list: null, said: null,
  locks: {}, myPieces: {}, holding: {}, sheets: {}, handedIn: {}, rebuilt: {}, answerLocks: {}, answers: {},
  taps: {}, without: [],
});

const judgeKeys = g => g.card.judges.map(j => j.key);
const nameOf = (g, key) => (key === g.organiser ? 'the organiser' : g.card.judges.find(j => j.key === key)?.name ?? 'someone');
/** Why this phone should refuse a contest's list of judges, or null if it is fine. */
export function cardProblem(card) {
  const js = card?.judges;
  if (!Array.isArray(js) || !js.every(j => typeof j?.key === 'string' && typeof j?.name === 'string')) return 'the list of judges is malformed';
  if (js.length < MIN_JUDGES || js.length > MAX_JUDGES) return `a contest needs ${MIN_JUDGES} to ${MAX_JUDGES} judges`;
  if (new Set(js.map(j => j.key)).size !== js.length || new Set(js.map(j => j.name)).size !== js.length) return 'a judge is listed twice';
  return null;
}
/** Everyone who holds a piece of this judge's key: the other judges and the organiser. */
const holdersOf = (g, key) => [...judgeKeys(g).filter(k => k !== key), g.organiser];

/**
 * File one note. `from` is the sender's key as reported by Holochain.
 * First word counts: a second, different note of the same kind is ignored.
 */
export function hear(g, from, m) {
  switch (m?.t) {
    case 'roster':
      if (!g.card) { g.card = m.card; g.organiser = from; }
      break;
    case 'lock':
      if (!g.locks[from]) { g.locks[from] = { f: m.f, card: m.card, copy: m.copy, marks: m.marks }; g.myPieces[from] = m.piece; }
      break;
    case 'holding': g.holding[from] ??= m.seen; break;
    case 'sheet': g.sheets[from] ??= m.sheet; g.handedIn[from] ??= m.pieces; break;
    case 'pieces': g.handedIn[from] ??= m.pieces; break;
    case 'answer-lock': g.answerLocks[from] ??= { f: m.f, said: m.said }; break;
    case 'answer': g.answers[from] ??= m.answer; break;
    case 'finish':
      // A judge may tap again when somebody else goes quiet. Notes can arrive out of order: highest number wins.
      if (Array.isArray(m.without) && Number.isSafeInteger(m.n) && !(g.taps[from]?.n >= m.n)) g.taps[from] = { without: m.without, n: m.n };
      break;
    case 'list': if (from === g.organiser) g.list ??= m.list; break;
    case 'announce': if (from === g.organiser) g.said ??= m.said; break;
  }
}

/**
 * Who this phone has not heard from yet, at the earliest unfinished step:
 *   { names: ['Judge 3'], step: 'to check the result' }, or null if nobody.
 *
 * Silence is all a phone can see. A flat battery, no signal, a sleeping phone
 * and a closed app look the same, so screens must say "we have not heard from
 * Judge 3's phone", never that the judge has left.
 */
export function waitingFor(g) {
  if (!g.card) return null;
  const missing = (notes, but = []) => judgeKeys(g).filter(k => !notes[k] && !but.includes(k)).map(k => nameOf(g, k));
  const without = finishedWithout(g);
  const steps = [
    [missing(g.locks), 'to lock their scores'],
    [[...judgeKeys(g), g.organiser].filter(k => !g.holding[k]).map(k => nameOf(g, k)), 'to confirm the locks'],
    [g.list ? [] : ['the organiser'], 'to publish the locked list'],
    [missing(g.sheets), 'to open their scores'],
    [g.said ? [] : ['the organiser'], 'to announce the result'],
    [missing(g.answerLocks, without), 'to check the result'],
    [missing(g.answers, without), 'to open their check'],
  ];
  const [names, step] = steps.find(([n]) => n.length) ?? [];
  return names ? { names, step } : null;
}

/**
 * Lock a scoresheet. Everyone gets the same `note`, plus their own piece:
 * send each holder { ...note, piece: pieces[holder] }.
 */
export async function lockSheet(g, key, sheet) {
  const { copy, pieces } = await lockCopy(sheet, holdersOf(g, key));
  const marks = {};
  for (const [h, p] of Object.entries(pieces)) marks[h] = await fingerprint(p);
  return { note: { t: 'lock', cid: g.card.cid, f: await fingerprint(sheet), card: await fingerprint(g.card), copy, marks }, pieces };
}

/**
 * Do I hold a good piece for every judge?
 *   null                 some locks have not arrived
 *   { bad: [names] }     judges who sent me a piece that is not the one they listed
 *   { note }             the note that tells everyone I hold them all
 * `seen` covers every lock, so phones that were sent different locks find out.
 */
export async function holdingNote(g, me) {
  const keys = judgeKeys(g);
  if (!keys.every(k => g.locks[k])) return null;
  const bad = [];
  for (const k of keys) {
    if (k !== me && (!isPiece(g.myPieces[k]) || await fingerprint(g.myPieces[k]) !== g.locks[k].marks?.[me])) bad.push(nameOf(g, k));
  }
  if (bad.length) return { bad };
  const locks = Object.fromEntries(keys.map(k => [k, g.locks[k]]));
  return { note: { t: 'holding', cid: g.card.cid, seen: await fingerprint(locks) } };
}

/** True once everybody holds their pieces. Scores are not locked before this. */
export const allHolding = g => !!g.card && [...judgeKeys(g), g.organiser].every(k => g.holding[k]);
export const sawSameLocks = g => new Set(Object.values(g.holding)).size === 1;

/** The pieces I hold, to hand in once the locked list is fixed. */
export const piecesToHandIn = (g, me) => Object.fromEntries(judgeKeys(g).filter(k => k !== me).map(k => [k, g.myPieces[k]]));

/**
 * Open the locked copy of any sheet that did not arrive, or that is not the one
 * locked. Safe to call again and again. Returns names of people whose piece or
 * copy was wrong; that sheet stays shut.
 */
export async function rebuildSheets(g) {
  const blamed = new Set();
  for (const k of judgeKeys(g)) {
    const lock = g.locks[k];
    if (!lock || g.rebuilt[k] || (g.sheets[k] && await fingerprint(g.sheets[k]) === lock.f)) continue;
    const holders = holdersOf(g, k);
    if (!holders.every(h => g.handedIn[h])) continue;
    const pieces = holders.map(h => g.handedIn[h][k]), wrong = [];
    for (const [i, h] of holders.entries()) if (!isPiece(pieces[i]) || await fingerprint(pieces[i]) !== lock.marks?.[h]) wrong.push(h);
    if (wrong.length) { wrong.forEach(h => blamed.add(nameOf(g, h))); continue; }
    const sheet = await openCopy(lock.copy, pieces);
    if (sheet && await fingerprint(sheet) === lock.f) { g.rebuilt[k] = { arrived: !!g.sheets[k] }; g.sheets[k] = sheet; } else blamed.add(nameOf(g, k));
  }
  return [...blamed];
}

/** This judge's own answer, and the two notes that seal and then open it. */
export async function sealAnswer(g, contest, key, outcome) {
  const said = await fingerprint(g.said);
  const answer = { contest, key, list: await fingerprint(g.list), said, outcome, secret: newSecret() };
  return { lockNote: { t: 'answer-lock', cid: contest, f: await fingerprint(answer), said },
    openNote: { t: 'answer', cid: contest, answer } };
}

/**
 * True once every judge's sealed answer is held, leaving out only judges that
 * everyone else agreed to finish without. Never open an answer before this.
 */
export function allAnswersSealed(g) {
  if (!g.card) return false;
  const without = finishedWithout(g);
  return judgeKeys(g).every(k => g.answerLocks[k] || without.includes(k));
}

// ── Finishing without a quiet phone ─────────────────────────────────────────
// Only for the last step, checking the result: every score is already open, so
// leaving a phone out here cannot change who won.

/** More than half the judges must remain, so two separate groups can never both finish. */
const enoughWithout = (g, without) => (judgeKeys(g).length - without.length) * 2 > judgeKeys(g).length;

/**
 * Keys of the judges this contest was finished without, or [] if it was not.
 * Counts only when EVERY other judge has tapped to leave out exactly the same
 * people. The organiser has no say. Once settled it can only grow.
 */
export function finishedWithout(g) {
  if (!g.card) return [];
  const keys = judgeKeys(g);
  for (const { without } of keys.map(k => g.taps[k]).filter(Boolean)) {
    const out = keys.filter(k => without.includes(k)), rest = keys.filter(k => !out.includes(k));
    if (out.length !== without.length || out.length <= g.without.length || !enoughWithout(g, out)) continue;
    if (!g.without.every(k => out.includes(k))) continue;
    if (rest.every(k => g.taps[k]?.without.length === out.length && out.every(o => g.taps[k].without.includes(o)))) g.without = out;
  }
  return g.without;
}

/**
 * Who this judge could offer to finish without: the judges it has not heard
 * from at the checking step. Null when there is nobody, when it is too early,
 * or when too few judges would be left.
 * `seemsAlive(key)` spares a phone that is only slow: see `stillThere`.
 */
export function canFinishWithout(g, me, seemsAlive = () => false) {
  if (!g.card || !g.said || !g.answerLocks[me]) return null;
  const out = finishedWithout(g), rest = judgeKeys(g).filter(k => !out.includes(k));
  const unsealed = rest.filter(k => !g.answerLocks[k]);
  const quiet = (unsealed.length ? unsealed : rest.filter(k => !g.answers[k])).filter(k => k === me || !seemsAlive(k));
  const without = [...out, ...quiet];
  if (!quiet.length || quiet.includes(me) || !enoughWithout(g, without)) return null;
  return { without, names: without.map(k => nameOf(g, k)) };
}

/**
 * How long to wait before offering to finish without a phone. A living phone
 * that is behind sends "still here" notes, which hold the offer back; but not
 * for ever, or one judge could stall everybody. Guesses from pretend phones
 * (living ones ran up to 10 seconds behind), not measured on real ones.
 */
export const QUIET_MS = 15000, STALL_MS = 60000;
export const stillThere = (lastHeard, waitingSince, now) => key =>
  now - waitingSince < STALL_MS && now - Math.max(lastHeard[key] ?? 0, waitingSince) < QUIET_MS;

/** The note a tap sends, or null if this judge has nobody to finish without. */
export function finishNote(g, me, seemsAlive) {
  const offer = canFinishWithout(g, me, seemsAlive);
  return offer && { t: 'finish', cid: g.card.cid, without: offer.without, n: (g.taps[me]?.n ?? 0) + 1 };
}

/** Names of judges whose tap is still needed after mine, or [] if I have not tapped or it is settled. */
export function stillToTap(g, me) {
  const mine = g.taps[me]?.without;
  if (!g.card || !mine || mine.length <= finishedWithout(g).length) return [];
  const agrees = k => g.taps[k]?.without.length === mine.length && mine.every(o => g.taps[k].without.includes(o));
  return judgeKeys(g).filter(k => !mine.includes(k) && !agrees(k)).map(k => nameOf(g, k));
}

/** Names of judges who were told a different result from the one this phone was told. */
export async function toldDifferently(g) {
  const mine = await fingerprint(g.said), without = finishedWithout(g);
  return judgeKeys(g).filter(k => !without.includes(k) && g.answerLocks[k] && g.answerLocks[k].said !== mine).map(k => nameOf(g, k));
}

/**
 * The quick result, from notes alone:
 *   { state: 'waiting', sealed, opened, of }   some answers not in yet
 *   { state: 'caught', why }                   somebody's notes do not add up
 *   { state: 'checked', agreed, outcomes }     every judge's phone has answered
 *   { ..., without, by, of, late }             the same, finished without somebody
 *
 * `late` lists checks from the judges left out: { name, outcome, agrees } or
 * { name, problem }. They never change `agreed`, and must always be shown.
 */
export async function quickResult(g, contest) {
  if (!g.card || !g.list || !g.said) return { state: 'waiting', sealed: 0, opened: 0, of: g.card?.judges.length ?? 0 };
  const out = finishedWithout(g), everyone = judgeKeys(g), keys = everyone.filter(k => !out.includes(k));
  const different = await toldDifferently(g);
  if (different.length) return { state: 'caught', why: 'the organiser told judges different results' };

  const list = await fingerprint(g.list), said = await fingerprint(g.said);
  /** What is wrong with this judge's answer, or null. */
  const problemWith = async k => {
    const a = g.answers[k], lock = g.answerLocks[k];
    if (await fingerprint(a) !== lock.f) return `${nameOf(g, k)} opened a different answer from the one they sealed`;
    if (out.includes(k) && a.said !== said) return `${nameOf(g, k)} was told a different result`;
    if (a.contest !== contest || a.key !== k || a.list !== list || a.said !== said) return `${nameOf(g, k)}'s answer is not about this contest`;
    return null;
  };
  for (const k of keys) {
    const why = g.answers[k] && g.answerLocks[k] ? await problemWith(k) : null;
    if (why) return { state: 'caught', why };
  }
  const sealed = keys.filter(k => g.answerLocks[k]).length;
  const opened = keys.filter(k => g.answerLocks[k] && g.answers[k]).length;
  if (opened < keys.length) return { state: 'waiting', sealed, opened, of: everyone.length };
  const outcomes = keys.map(k => g.answers[k].outcome);
  const result = { state: 'checked', agreed: new Set(outcomes).size === 1, outcomes };
  if (!out.length) return result;
  const late = [];
  for (const k of out.filter(k => g.answers[k] && g.answerLocks[k])) {
    const problem = await problemWith(k), { outcome } = g.answers[k];
    late.push(problem ? { name: nameOf(g, k), problem } : { name: nameOf(g, k), outcome, agrees: outcomes.every(o => o === outcome) });
  }
  return { ...result, without: out.map(k => nameOf(g, k)), by: keys.length, of: everyone.length, late };
}

/**
 * Compare the quick answers with the permanent ones.
 *   recorded: { judgeKey: outcome } read from the shared record.
 * Returns names of judges whose recorded answer is missing or different.
 */
export function differsFromRecord(g, recorded) {
  return judgeKeys(g).filter(k => !g.answers[k] || recorded[k] !== g.answers[k].outcome).map(k => nameOf(g, k));
}
