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
import { canonical, fingerprint, judgedBy, MIN_DROP_JUDGES, newSecret, placesOf, rulesProblem, SAT_OUT, surePlaces, tieKeys, tooFew, topMark, totals } from '../demo/contest-check.mjs';
import { nameProblem, tidyName } from './joining.mjs';
import { isPiece, lockCopy, openCopy } from './key-pieces.mjs';

/** Fewest and most judges the app allows. Ten is a choice, not a technical wall: see README. */
export const MIN_JUDGES = 3, MAX_JUDGES = 10, MAX_TITLE = 80, MAX_BANDS = 10, MAX_MEANING = 40, MAX_LOOK_FOR = 120;

export const newContest = () => ({
  card: null, organiser: null, list: null, said: null,
  leaving: null, promised: null, agrees: {}, objects: {},
  locks: {}, myPieces: {}, holding: {}, sheets: {}, handedIn: {}, rebuilt: {}, passedOn: {}, answerLocks: {}, answers: {},
  closing: false, closed: {}, held: null,
  taps: {}, without: [], uncounted: [], saved: {}, signatures: {},
});

/** Who has said they did this step of the permanent record. A round is known by how many judges it leaves out. */
const savedNotes = (g, round, step) => (g.saved[`${round} ${step}`] ??= {});
export const allSaved = (g, keys, round, step) => keys.every(k => savedNotes(g, round, step)[k]);
const judgeKeys = g => g.card.judges.map(j => j.key);
/**
 * What to answer a judge who asks "are you there?": what this phone has already
 * said about the permanent record, in case a note was lost. A phone that has
 * finished says nothing on its own, so a slower one could take it for a dead one.
 */
export const sayAgain = (g, me) => [{ t: 'here', cid: g.card.cid }, ...Object.entries(g.saved).filter(([, by]) => by[me])
  .map(([k]) => { const [round, step] = k.split(' '); return { t: 'saved', cid: g.card.cid, round: Number(round), step }; })];
/** May this phone ask me? Only somebody in the contest. */
export const inContest = (g, key) => !!g.card && (key === g.organiser || judgeKeys(g).includes(key));
const nameOf = (g, key) => (key === g.organiser ? 'the organiser' : g.card.judges.find(j => j.key === key)?.name ?? 'someone');
/** Why this phone should refuse a contest's list of judges, or null if it is fine. */
/**
 * Guidance for judges, on the card only: guide = { bands?, lookFor? }.
 *   bands:   [{ from: 9, text: 'Outstanding' }, …]  best first, in points as judges see them
 *   lookFor: ['Flavour…', '']                       one per criterion; '' says nothing
 * It changes no sums, so it is not on the locked list. It is in the card's
 * fingerprint, so judges shown different guidance find out.
 */
function guideOk({ guide: g, criteria, picks, ...card }) {
  const words = (t, max) => typeof t === 'string' && t.length <= max, top = topMark(card) / (card.scale?.per ?? 1);
  const isObj = x => !!x && typeof x === 'object' && !Array.isArray(x), only = (x, ...ks) => isObj(x) && Object.keys(x).every(k => ks.includes(k));
  if (picks || !only(g, 'bands', 'lookFor') || !Object.keys(g).length) return false;
  const bandsOk = bs => Array.isArray(bs) && bs.length > 0 && bs.length <= MAX_BANDS && Array.from(bs).every((b, i) => only(b, 'from', 'text')
    && Number.isInteger(b.from) && b.from >= 0 && b.from <= top && (!i || b.from < bs[i - 1].from) && words(b.text, MAX_MEANING) && b.text.trim());
  const lookForOk = ls => Array.isArray(ls) && !!criteria && ls.length === criteria.length && Array.from(ls).every(t => words(t, MAX_LOOK_FOR)) && ls.some(t => t.trim());
  return (!Object.hasOwn(g, 'bands') || bandsOk(g.bands)) && (!Object.hasOwn(g, 'lookFor') || lookForOk(g.lookFor));
}

export function cardProblem(card) {
  const js = card?.judges;
  if (!Array.isArray(js) || !js.every(j => typeof j?.key === 'string' && typeof j?.name === 'string')) return 'the list of judges is malformed';
  if (js.length < MIN_JUDGES || js.length > MAX_JUDGES) return `a contest needs ${MIN_JUDGES} to ${MAX_JUDGES} judges`;
  if (new Set(js.map(j => j.key)).size !== js.length || new Set(js.map(j => tidyName(j.name).toLowerCase())).size !== js.length) return 'a judge is listed twice';
  if (js.some(j => nameProblem(j.name))) return 'the name of a judge is not allowed';
  // Both are on the card, so every judge sees them before scoring, and phones shown different cards find out.
  if (Object.hasOwn(card, 'title') && !(typeof card.title === 'string' && card.title.trim() && card.title.length <= MAX_TITLE)) return 'the name of the contest is not allowed';
  if (Object.hasOwn(card, 'share') && card.share !== 'full') return 'the rule about sharing scores is not allowed';
  if (Object.hasOwn(card, 'instead') && !(typeof card.instead?.cid === 'string' && card.instead.cid !== card.cid && Array.isArray(card.instead.left)
    && card.instead.left.length > 0 && card.instead.left.length <= MAX_JUDGES && card.instead.left.every(n => typeof n === 'string' && !nameProblem(n)))) return 'the note of who was left out is not allowed';
  if (!Array.isArray(card.entries)) return 'the list of entries is malformed';
  return rulesProblem(card) ?? (Object.hasOwn(card, 'guide') && !guideOk(card) ? 'the guidance for judges is not allowed' : null);
}

/** The optional rules of a contest. contest-check.mjs says what each one does. */
export const rulesOf = x => Object.fromEntries(['criteria', 'picks', 'places', 'sitOut', 'scale', 'drop', 'tieBreak', 'notes'].filter(k => Object.hasOwn(x, k)).map(k => [k, x[k]]));

/** Who sits out what, as each judge told this phone: { out: { name: [entries] } }, or nothing if the contest does not allow it. */
export const sittingOut = g => (g.card.sitOut
  ? { out: Object.fromEntries(g.card.judges.map(j => [j.name, g.card.entries.filter(e => g.locks[j.key]?.out?.includes(e))]).filter(([, es]) => es.length)) } : {});
/** The contest as this phone knows it, in the shape of the locked list. */
const asList = g => ({ entries: g.card.entries, ...rulesOf(g.card), ...sittingOut(g), locks: Object.fromEntries(g.card.judges.map(j => [j.name, g.locks[j.key]?.f])) });
/** Names of entries with too few judges left to score them. Known before anybody's scores open. */
export const tooFewJudges = g => (g.card.sitOut ? tooFew(asList(g)).map(i => g.card.entries[i]) : []);

/**
 * Is the organiser's locked list what every judge agreed to? The same locks that
 * reached this phone, and the entries and rules shown before scoring.
 */
export function listIsAsAgreed(g) {
  const { list, card } = g, js = card.judges;
  return Object.keys(list.locks ?? {}).length === js.length && js.every(j => list.locks[j.name] === g.locks[j.key]?.f)
    && canonical([list.entries, rulesOf(list), list.out ?? null]) === canonical([card.entries, rulesOf(card), sittingOut(g).out ?? null]);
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
      // A phone that scanned a code knows its organiser, and believes nobody else.
      if (!g.card && (g.organiser ?? from) === from) { g.card = m.card; g.organiser = from; }
      break;
    case 'lock':
      if (!g.locks[from]) { g.locks[from] = { f: m.f, card: m.card, copy: m.copy, marks: m.marks, ...(Array.isArray(m.out) && { out: m.out }) }; g.myPieces[from] = m.piece; }
      break;
    case 'leave out':
      if (from === g.organiser && Number.isSafeInteger(m.n) && m.n > (g.leaving?.n ?? 0) && Array.isArray(m.keys) && m.keys.length <= MAX_JUDGES) g.leaving = { n: m.n, keys: m.keys };
      break;
    case 'agrees': case 'objects': if (Number.isSafeInteger(m.n)) g[m.t][from] = Math.max(m.n, g[m.t][from] ?? 0); break;
    case 'holding': g.holding[from] ??= m.seen; break;
    case 'sheet': g.sheets[from] ??= m.sheet; g.handedIn[from] ??= m.pieces; break;
    case 'pass on': if (Object.hasOwn(g.locks, m.key) && m.sheet) ((g.passedOn[m.key] ??= {})[from] ??= m.sheet); break;
    case 'pieces': g.handedIn[from] ??= m.pieces; break;
    case 'answer-lock': g.answerLocks[from] ??= { f: m.f, said: m.said }; break;
    case 'answer': g.answers[from] ??= m.answer; break;
    case 'finish':
      // A judge may tap again when somebody else goes quiet. Notes can arrive out of order: highest number wins.
      if (Array.isArray(m.without) && Number.isSafeInteger(m.n) && !(g.taps[from]?.n >= m.n)) g.taps[from] = { without: m.without, checked: Array.isArray(m.checked) ? m.checked : [], n: m.n };
      break;
    case 'saved':
      if (['sealed', 'opened'].includes(m.step) && Number.isInteger(m.round) && m.round >= 0 && m.round < MAX_JUDGES) savedNotes(g, m.round, m.step)[from] = true;
      break;
    case 'closing': if (from === g.organiser) g.closing = true; break;
    case 'closed': if (Array.isArray(m.held)) g.closed[from] ??= m.held; break;
    // Kept as sent; signed-result.mjs tests it. The sender is known, so nobody can sign for another judge.
    case 'signed': if (typeof m.signature === 'string') g.signatures[from] ??= m.signature; break;
    case 'list': if (from === g.organiser) g.list ??= m.list; break;
    case 'announce': if (from === g.organiser) g.said ??= m.said; break;
  }
}

// ── A judge who never locks ─────────────────────────────────────────────────
// Every score is still shut, so the others can carry on without that judge, in
// a new contest with the same rules. The organiser asks. Every remaining judge's
// phone must say yes, and says no if it has that judge's lock. A yes is a
// promise: the phone will not help open the old contest while the request stands.
// Opening needs everybody, so the two contests can never both go on.

/** Fewest judges this contest can be held with. */
export const fewestJudges = card => Math.max(MIN_JUDGES, card.drop ? MIN_DROP_JUDGES : 0);

/** Why this phone would not carry on without these judges, or null if it would. */
export function leaveProblem(g, keys) {
  const all = judgeKeys(g);
  if (!keys.length || new Set(keys).size !== keys.length || !keys.every(k => all.includes(k))) return 'that is not a judge in this contest';
  const locked = keys.filter(k => g.locks[k]).map(k => nameOf(g, k));
  if (locked.length) return `${locked.join(' and ')} locked after all`;
  return all.length - keys.length < fewestJudges(g.card) ? 'too few judges would be left' : null;
}

/** What this phone answers the organiser's request, or null if there is nothing to answer. A yes is remembered. */
export function leaveAnswer(g, me) {
  const { n, keys = [] } = g.leaving ?? {};
  if (!g.card || !keys.length || keys.includes(me) || !judgeKeys(g).includes(me)) return null;
  if (g.promised !== n && (g.holding[me] || leaveProblem(g, keys))) return { t: 'objects', cid: g.card.cid, n };
  g.promised = n;
  return { t: 'agrees', cid: g.card.cid, n };
}

/** Organiser: names of the judges whose phones have not said yes yet. */
export const stillToAgree = g => judgeKeys(g).filter(k => !g.leaving.keys.includes(k) && g.agrees[k] !== g.leaving.n).map(k => nameOf(g, k));
/** Organiser: why the request must be taken back, or null. */
export function mustWait(g) {
  if (!g.leaving?.keys.length) return null;
  if (Object.values(g.objects).includes(g.leaving.n)) return 'another phone already has that judge’s scores';
  return leaveProblem(g, g.leaving.keys);
}

/** The same contest without the judges being left out. */
export const nextCard = (g, cid) => ({ ...g.card, cid, judges: g.card.judges.filter(j => !g.leaving.keys.includes(j.key)),
  instead: { cid: g.card.cid, left: [...(g.card.instead?.left ?? []), ...g.leaving.keys.map(k => nameOf(g, k))] } });

/** Why this phone should not move to that contest, or null. It must be exactly what this phone promised. */
export function moveProblem(old, card) {
  if (!old?.card || !old.leaving?.keys.length || old.promised !== old.leaving.n) return 'this phone did not agree to carry on without anybody';
  return canonical(nextCard(old, card.cid)) === canonical(card) ? null : 'the organiser changed the contest';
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
    [missing(g.sheets).filter(n => !g.said?.unopened?.includes?.(n)), 'to open their scores'],
    [g.said ? [] : ['the organiser'], 'to announce the result'],
    [missing(g.answerLocks, without), 'to check the result'],
    [missing(g.answers, without), 'to open their check'],
    [missing(savedNotes(g, without.length, 'sealed'), without), 'to save their check'],
    [missing(savedNotes(g, without.length, 'opened'), without), 'to finish the record'],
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
  const out = g.card.sitOut && { out: g.card.entries.filter(e => sheet.scores[e] === SAT_OUT) };
  return { note: { t: 'lock', cid: g.card.cid, f: await fingerprint(sheet), card: await fingerprint(g.card), copy, marks, ...out }, pieces };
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
  if (g.leaving?.keys.length || !keys.every(k => g.locks[k])) return null;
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
    for (const sheet of Object.values(g.passedOn[k] ?? {})) {
      if (await fingerprint(sheet) === lock.f) { g.sheets[k] = sheet; break; }
    }
    if (g.sheets[k] && await fingerprint(g.sheets[k]) === lock.f) continue;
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

/** Notes passing on every sheet this phone holds, so that one heard by a single phone reaches them all. */
export const passOnNotes = g => judgeKeys(g).filter(k => g.sheets[k]).map(k => ({ t: 'pass on', cid: g.card.cid, key: k, sheet: g.sheets[k] }));

/**
 * What the organiser may announce while some sheets stay shut, or null when
 * those sheets could still change the winner. With several places, only those
 * that are certain are named: perhaps 1st, but not yet 2nd.
 */
export function announceWithout(g) {
  const shut = g.card.judges.filter(j => !g.sheets[j.key]).map(j => j.name).sort();
  if (!shut.length || shut.length === g.card.judges.length) return null;
  const { entries, criteria, drop, places } = g.card, opened = judgeKeys(g).map(k => g.sheets[k]).filter(Boolean);
  const sums = totals(opened, entries, criteria, drop), order = surePlaces(asList(g), opened, shut);
  return order.length ? { totals: sums, winner: order[0], ...(places && { order }), unopened: shut } : null;
}

/** What the organiser announces once every sheet is open. The sheets settle ties, if the contest has a rule for that. */
export function announceAll(sums, list, sheets = []) {
  const { places } = list, order = placesOf(sums, places ?? 1, list.sitOut && judgedBy(list), tieKeys(list, sheets));
  return { totals: sums, winner: order[0], ...(places && { order }) };
}

// ── Finish now, or wait? ────────────────────────────────────────────────────
// When the shut sheets cannot change the winner, every phone says so and the
// organiser chooses. Waiting costs nothing: a sheet that turns up still counts.
// Finishing needs care, because a sheet can land on one phone at that very
// moment, and an honest organiser would then look like a cheat.

/**
 * The organiser is finishing. Note which sheets this phone holds right now, and
 * return the note that tells everyone; null if there is nothing to answer.
 * `gaveUp`: this phone has itself waited its full time. Without that, an
 * organiser could close early to keep out a sheet that is on its way.
 */
export function closeSheets(g, gaveUp) {
  if (!g.closing || !gaveUp || g.held) return null;
  g.held = judgeKeys(g).filter(k => g.sheets[k]);
  return { t: 'closed', cid: g.card.cid, held: g.held };
}

/** Organiser: has every judge whose sheet is open answered, and do I hold all the sheets they held? */
export const allClosed = g => judgeKeys(g).filter(k => g.sheets[k]).every(k => g.closed[k])
  && Object.values(g.closed).flat().every(k => g.sheets[k] || !judgeKeys(g).includes(k));

/**
 * The sheets this contest is checked with. One declared shut is left out only if
 * it reached this phone after it answered `closed`. One held before that stays
 * in, and the check then fails: the organiser hid it.
 */
export const sheetsToCheck = g => g.card.judges
  .filter(j => g.sheets[j.key] && !(g.held && !g.held.includes(j.key) && g.said?.unopened?.includes?.(j.name))).map(j => g.sheets[j.key]);

/** The judges checking: everyone except those this contest was finished without. */
export const checkers = g => { const out = finishedWithout(g); return judgeKeys(g).filter(k => !out.includes(k)); };

/**
 * The list for the second, smaller round, or null if nobody was left out. Every
 * phone works it out for itself, so the organiser cannot start one the judges
 * did not agree to: the fingerprints would differ and no judge would seal.
 */
export async function secondList(g) {
  const out = finishedWithout(g);
  if (!out.length || !g.list) return null;
  const names = keys => keys.map(k => nameOf(g, k)).sort();
  return { ...g.list, second: { first: await fingerprint(g.list), checkers: names(checkers(g)), missing: names(out) } };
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
// Only for the last steps, checking the result and saving the record: every
// score is already open, so leaving a phone out here cannot change who won.

/** More than half the judges must remain, so two separate groups can never both finish. */
const enoughWithout = (g, without) => (judgeKeys(g).length - without.length) * 2 > judgeKeys(g).length;

/**
 * Keys of the judges this contest was finished without, or [] if it was not.
 * Counts only when EVERY other judge has tapped to leave out exactly the same
 * people. The organiser has no say. Once settled it can only grow.
 *
 * A judge left off the record may still have checked in time. Each tap says
 * whose opened checks that phone holds; `g.uncounted` lists the judges whose
 * check did not reach everybody, so all phones give the same count.
 */
export function finishedWithout(g) {
  if (!g.card) return [];
  const keys = judgeKeys(g);
  for (const { without } of keys.map(k => g.taps[k]).filter(Boolean)) {
    const out = keys.filter(k => without.includes(k)), rest = keys.filter(k => !out.includes(k));
    if (out.length !== without.length || out.length <= g.without.length || !enoughWithout(g, out)) continue;
    if (!g.without.every(k => out.includes(k))) continue;
    if (rest.every(k => g.taps[k]?.without.length === out.length && out.every(o => g.taps[k].without.includes(o)))) {
      g.without = out;
      g.uncounted = out.filter(o => !rest.every(k => g.taps[k].checked.includes(o)));
    }
  }
  return g.without;
}

/**
 * Who this judge could offer to finish without: the judges it has not heard
 * from at the earliest unfinished step, from checking to the saved record. Null when there is nobody, when it is too early,
 * or when too few judges would be left.
 * `seemsAlive(key)` spares a phone that is only slow: see `stillThere`.
 */
export function canFinishWithout(g, me, seemsAlive = () => false) {
  if (!g.card || !g.said || !g.answerLocks[me]) return null;
  const out = finishedWithout(g), rest = judgeKeys(g).filter(k => !out.includes(k));
  const steps = [g.answerLocks, g.answers, savedNotes(g, out.length, 'sealed'), savedNotes(g, out.length, 'opened')];
  const quiet = (steps.map(notes => rest.filter(k => !notes[k])).find(ks => ks.length) ?? []).filter(k => k === me || !seemsAlive(k));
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
  return offer && { t: 'finish', cid: g.card.cid, without: offer.without, checked: offer.without.filter(k => g.answers[k] && g.answerLocks[k]), n: (g.taps[me]?.n ?? 0) + 1 };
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
  finishedWithout(g);
  const mine = await fingerprint(g.said), without = g.uncounted;
  return judgeKeys(g).filter(k => !without.includes(k) && g.answerLocks[k] && g.answerLocks[k].said !== mine).map(k => nameOf(g, k));
}

/**
 * The quick result, from notes alone:
 *   { state: 'waiting', sealed, opened, of }   some answers not in yet
 *   { state: 'caught', why }                   somebody's notes do not add up
 *   { state: 'checked', agreed, outcomes }     every judge's phone has answered
 *   { ..., without, by, of, late }             the same, finished without somebody
 *
 * Only judges whose check did not reach everybody count as `without`; one who
 * checked and then missed the record does not. Call again whenever a note
 * arrives: a result already on screen can change.
 *
 * `late` lists checks from the judges left out: { name, outcome, agrees } or
 * { name, problem }. They never change `agreed`, and must always be shown.
 */
export async function quickResult(g, contest) {
  if (!g.card || !g.list || !g.said) return { state: 'waiting', sealed: 0, opened: 0, of: g.card?.judges.length ?? 0 };
  finishedWithout(g);
  const out = g.uncounted, everyone = judgeKeys(g), keys = everyone.filter(k => !out.includes(k));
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
 *   keys:     the judges that record should hold
 * Returns names of judges whose recorded answer is missing or different.
 */
export function differsFromRecord(g, recorded, keys = checkers(g)) {
  return keys.filter(k => !g.answers[k] || recorded[k] !== g.answers[k].outcome).map(k => nameOf(g, k));
}
