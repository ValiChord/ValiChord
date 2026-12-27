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
  const missing = notes => judgeKeys(g).filter(k => !notes[k]).map(k => nameOf(g, k));
  const steps = [
    [missing(g.locks), 'to lock their scores'],
    [[...judgeKeys(g), g.organiser].filter(k => !g.holding[k]).map(k => nameOf(g, k)), 'to confirm the locks'],
    [g.list ? [] : ['the organiser'], 'to publish the locked list'],
    [missing(g.sheets), 'to open their scores'],
    [g.said ? [] : ['the organiser'], 'to announce the result'],
    [missing(g.answerLocks), 'to check the result'],
    [missing(g.answers), 'to open their check'],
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

/** True once every judge's sealed answer is held. Never open an answer before this. */
export const allAnswersSealed = g => !!g.card && judgeKeys(g).every(k => g.answerLocks[k]);

/** Names of judges who were told a different result from the one this phone was told. */
export async function toldDifferently(g) {
  const mine = await fingerprint(g.said);
  return judgeKeys(g).filter(k => g.answerLocks[k] && g.answerLocks[k].said !== mine).map(k => nameOf(g, k));
}

/**
 * The quick result, from notes alone:
 *   { state: 'waiting', sealed, opened, of }   some answers not in yet
 *   { state: 'caught', why }                   somebody's notes do not add up
 *   { state: 'checked', agreed, outcomes }     every judge's phone has answered
 */
export async function quickResult(g, contest) {
  if (!g.card || !g.list || !g.said) return { state: 'waiting', sealed: 0, opened: 0, of: g.card?.judges.length ?? 0 };
  const keys = judgeKeys(g);
  const different = await toldDifferently(g);
  if (different.length) return { state: 'caught', why: 'the organiser told judges different results' };

  const list = await fingerprint(g.list), said = await fingerprint(g.said);
  for (const k of keys) {
    const a = g.answers[k], lock = g.answerLocks[k];
    if (!a || !lock) continue;
    if (await fingerprint(a) !== lock.f) return { state: 'caught', why: `${nameOf(g, k)} opened a different answer from the one they sealed` };
    if (a.contest !== contest || a.key !== k || a.list !== list || a.said !== said) {
      return { state: 'caught', why: `${nameOf(g, k)}'s answer is not about this contest` };
    }
  }
  const sealed = keys.filter(k => g.answerLocks[k]).length;
  const opened = keys.filter(k => g.answerLocks[k] && g.answers[k]).length;
  if (opened < keys.length) return { state: 'waiting', sealed, opened, of: keys.length };
  const outcomes = keys.map(k => g.answers[k].outcome);
  return { state: 'checked', agreed: new Set(outcomes).size === 1, outcomes };
}

/**
 * Compare the quick answers with the permanent ones.
 *   recorded: { judgeKey: outcome } read from the shared record.
 * Returns names of judges whose recorded answer is missing or different.
 */
export function differsFromRecord(g, recorded) {
  return judgeKeys(g).filter(k => !g.answers[k] || recorded[k] !== g.answers[k].outcome).map(k => nameOf(g, k));
}
