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

export const newContest = () => ({
  card: null, organiser: null, list: null, said: null,
  locks: {}, sheets: {}, answerLocks: {}, answers: {},
});

const judgeKeys = g => g.card.judges.map(j => j.key);
const nameOf = (g, key) => g.card.judges.find(j => j.key === key)?.name ?? 'someone';

/**
 * File one note. `from` is the sender's key as reported by Holochain.
 * First word counts: a second, different note of the same kind is ignored.
 */
export function hear(g, from, m) {
  switch (m?.t) {
    case 'roster':
      if (!g.card) { g.card = m.card; g.organiser = from; }
      break;
    case 'lock': g.locks[from] ??= { f: m.f, card: m.card }; break;
    case 'sheet': g.sheets[from] ??= m.sheet; break;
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
    [g.list ? [] : ['the organiser'], 'to publish the locked list'],
    [missing(g.sheets), 'to open their scores'],
    [g.said ? [] : ['the organiser'], 'to announce the result'],
    [missing(g.answerLocks), 'to check the result'],
    [missing(g.answers), 'to open their check'],
  ];
  const [names, step] = steps.find(([n]) => n.length) ?? [];
  return names ? { names, step } : null;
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
