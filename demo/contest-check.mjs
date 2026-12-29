/**
 * contest-check.mjs: sealing and checking judges' scores.
 *
 * One file, used unchanged by the judge's browser (to seal) and by every
 * validator node (to check), so the two can never disagree about what a
 * fingerprint covers.
 *
 *   sheet = { judge, scores: { entry: 0..10 }, secret }     stays with the judge
 *   list  = { contest, entries: [...], locks: { judge: fingerprint(sheet) } }
 *
 * With weighted criteria the list also has  criteria: [{ name, weight }], and
 * each entry's score is a list, one 0..10 per criterion in that order. Points
 * are weight x score, added up. Whole numbers only, so nothing is rounded.
 *
 * With  picks: [5, 3, 1]  judges choose a 1st, 2nd and 3rd instead of scoring.
 * The organiser sets how many, and the points for each: here a 1st is worth 5,
 * a 2nd 3, a 3rd 1, everything else 0. (Not with criteria.)
 *
 * With  sitOut: true  a judge may sit out an entry ("I know this person"). They
 * say so before scoring, and it is locked in the list: out: { judge: [entries] }.
 * Their score for it is the word 'out'. Entries are then compared by average.
 *
 * With  scale: { top: 20, per: 2 }  marks go up to 20 and are shown divided by
 * 2, so 0 to 10 in halves. They stay whole numbers here. (Not with picks.)
 *
 * With  drop: true  each entry's highest and lowest mark are left out of its
 * points. Needs five judges or more. (Not with picks or sitOut.)
 *
 * With  tieBreak  entries level on points are put in order by a rule agreed
 * beforehand: a list of criteria positions, most important first; or, without
 * criteria, 'countback': most top marks, then most of the next mark down. Every
 * opened sheet counts here, dropped marks included. Still level is still a tie.
 *
 * With  notes: true  a sheet may hold  notes: { entry: 'comment' }, sealed with
 * the scores.
 *
 * With  places: 3  the contest awards 1st, 2nd and 3rd, and the announcement
 * has  order: [entry positions, best first]. Without it there is one winner.
 *
 * A contest finished without somebody's phone has a second, smaller round. Its
 * list also has  second: { first: fingerprint(the first list), checkers: [judge], missing: [judge] }.
 *
 * A sheet that could not be opened (two phones went quiet) must be declared:
 * announced.unopened = [judge]. The contest then has a winner only if no score
 * those sheets could hold would change it, and is never a full match.
 *
 * The network holds the hash of `list` BEFORE any score is opened. Names of
 * judges and entries never go on the permanent record: verdict texts and metric
 * names below use counts and positions only. Keep it that way.
 */

export const MAX_SCORE = 10;
export const MAX_CRITERIA = 6, ALL_WEIGHTS = 100, MAX_PICK_POINTS = 100, MAX_TOP = 1000, MIN_DROP_JUDGES = 5, MAX_NOTE = 300;
const MAX_JUDGES = 20, MAX_ENTRIES = 30;
const HEX64 = /^[0-9a-f]{64}$/;

/** JSON with sorted keys and no spaces, so equal content gives equal bytes. */
export function canonical(x) {
  if (Array.isArray(x)) return `[${x.map(canonical).join(',')}]`;
  if (x && typeof x === 'object') {
    return `{${Object.keys(x).sort().map(k => `${JSON.stringify(k)}:${canonical(x[k])}`).join(',')}}`;
  }
  return JSON.stringify(x);
}

export async function fingerprint(x) {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical(x)));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

/** Scores are easy to guess, so every sheet carries 32 random bytes. */
export function newSecret() {
  return [...globalThis.crypto.getRandomValues(new Uint8Array(32))].map(b => b.toString(16).padStart(2, '0')).join('');
}

/** Is this a usable set of criteria? One to six, different names, whole weights that add up to 100. */
export const criteriaOk = cs => Array.isArray(cs) && cs.length > 0 && cs.length <= MAX_CRITERIA
  && cs.every(c => isObj(c) && typeof c.name === 'string' && c.name && Number.isInteger(c.weight) && c.weight > 0)
  && new Set(cs.map(c => c.name)).size === cs.length && cs.reduce((sum, c) => sum + c.weight, 0) === ALL_WEIGHTS;

/** Points for each pick, best first: whole numbers, and a lower pick never earns more than a higher one. */
export const picksOk = (ps, entries) => Array.isArray(ps) && ps.length > 0 && ps.length <= entries.length
  && Array.from(ps).every((p, i) => Number.isInteger(p) && p > 0 && p <= (i ? ps[i - 1] : MAX_PICK_POINTS));
/** The points to suggest for `n` picks, until the organiser changes them: 3, 2, 1. */
export const usualPicks = n => Array.from({ length: n }, (_, i) => n - i);

/** Finer or longer scores. `per` only says how to show a mark: 15 with per 2 is 7.5. */
export const scaleOk = s => isObj(s) && Number.isInteger(s.top) && s.top >= 1 && s.top <= MAX_TOP && [1, 2, 10].includes(s.per) && s.top % s.per === 0 && Object.keys(s).length === 2;
const tieBreakOk = ({ tieBreak: t, criteria, sitOut }) => (criteria
  ? Array.isArray(t) && t.length > 0 && Array.from(t).every(i => Number.isInteger(i) && i in criteria) && new Set(t).size === t.length
  : t === 'countback' && !sitOut);

/** What is wrong with a contest's rules, or null. `rules` is a list, or the card judges see before scoring. */
export function rulesProblem(rules) {
  const has = k => Object.hasOwn(rules, k), upTo = n => Number.isInteger(n) && n >= 1 && n <= rules.entries.length;
  if (has('criteria') && !criteriaOk(rules.criteria)) return 'the criteria or their weights are not allowed';
  if (has('picks') && (!picksOk(rules.picks, rules.entries) || has('criteria'))) return 'the picks or their points are not allowed';
  if (has('sitOut') && rules.sitOut !== true) return 'the rule about sitting out is not allowed';
  if (has('scale') && (!scaleOk(rules.scale) || has('picks'))) return 'the range of scores is not allowed';
  if (has('drop') && (rules.drop !== true || has('picks') || has('sitOut') || (rules.judges?.length ?? Object.keys(rules.locks ?? {}).length) < MIN_DROP_JUDGES)) return `leaving out the highest and lowest marks is not allowed here: it needs ${MIN_DROP_JUDGES} judges or more`;
  if (has('tieBreak') && !tieBreakOk(rules)) return 'the tie-break rule is not allowed';
  if (has('notes') && rules.notes !== true) return 'the rule about comments is not allowed';
  if (has('places') && !upTo(rules.places)) return 'the number of places is not allowed';
  return null;
}

/** The most one sheet can give one entry. */
export const topMark = ({ scale }) => scale?.top ?? MAX_SCORE;
export const fullMarks = rules => (rules.criteria ? ALL_WEIGHTS * topMark(rules) : rules.picks?.[0] ?? topMark(rules));
const points = (score, criteria) => (criteria ? criteria.reduce((sum, c, i) => sum + c.weight * score[i], 0) : score);
export const SAT_OUT = 'out';

const sum = xs => xs.reduce((a, b) => a + b, 0);
/** Adds up marks, without the highest and the lowest. */
const trimmed = xs => (xs.length < 3 ? 0 : sum(xs) - Math.max(...xs) - Math.min(...xs));

export function totals(sheets, entries, criteria, drop) {
  return entries.map(e => (drop ? trimmed : sum)(sheets.map(s => (s.scores[e] === SAT_OUT ? 0 : points(s.scores[e], criteria)))));
}

/** For each entry, numbers to compare one after another when points are level. */
export function tieKeys({ tieBreak, criteria, entries }, sheets) {
  if (!tieBreak) return undefined;
  const marks = e => sheets.map(s => s.scores[e]).filter(m => m !== SAT_OUT);
  // Highest marks first: the first difference is the entry with more of that mark, or more above it.
  return entries.map(e => (criteria ? tieBreak.map(c => sum(marks(e).map(m => m[c]))) : marks(e).sort((a, b) => b - a)));
}

/** The entries this judge sits out. */
export const outOf = ({ out }, judge) => (isObj(out) && Object.hasOwn(out, judge) ? out[judge] : []);
/** How many of these judges score each entry. */
export const judgedBy = (list, judges = Object.keys(list.locks)) => list.entries.map(e => judges.filter(j => !outOf(list, j).includes(e)).length);
/** Positions of entries scored by half the judges or fewer: too few to be fair. */
export const tooFew = list => judgedBy(list).flatMap((n, i) => (n * 2 > Object.keys(list.locks).length ? [] : [i]));

/** Who sits out what must be readable, and leave enough judges and enough entries to pick from. */
function outProblem(list) {
  const { sitOut, out, entries, locks, picks = [] } = list;
  if (!sitOut) return Object.hasOwn(list, 'out') ? 'this contest does not let judges sit out' : null;
  const ok = isObj(out) && Object.entries(out).every(([j, es]) => Object.hasOwn(locks, j) && Array.isArray(es) && es.length > 0
    && new Set(es).size === es.length && es.every(e => entries.includes(e)) && entries.length - es.length >= picks.length);
  if (!ok) return 'the list of who sits out is malformed';
  return tooFew(list).length ? 'an entry was left with too few judges' : null;
}

/** Above zero if entry i did better than j. Averages, compared in whole numbers so nothing is rounded. */
const better = (sums, counts, i, j) => sums[i] * (counts?.[j] ?? 1) - sums[j] * (counts?.[i] ?? 1);

/** The same, then by the tie-break if there is one. Zero is a real tie. */
function ahead(sums, counts, keys, i, j) {
  const d = better(sums, counts, i, j), at = d || !keys ? -1 : keys[i].findIndex((_, k) => better(keys.map(v => v[k]), counts, i, j));
  return d || (at < 0 ? 0 : better(keys.map(v => v[at]), counts, i, j));
}

/** Positions of the top entries: more than one when there is a tie. `counts`: judges per entry, if some sat out. `keys`: from tieKeys. */
export const leaders = (sums, counts, keys) => sums.flatMap((_, i) => (sums.every((_, j) => ahead(sums, counts, keys, i, j) >= 0) ? [i] : []));

/** Positions of the best `n` entries, best first. Ties go in list order. */
export const placesOf = (sums, n, counts, keys) => sums.map((_, i) => i).sort((i, j) => ahead(sums, counts, keys, j, i) || i - j).slice(0, n);

/**
 * The places, from 1st down, that `shut` unopened sheets cannot change whatever
 * they say. Stops at the first uncertain one, so 1st may be certain while 2nd is
 * still open. Each sheet could give one entry full marks and its rival nothing,
 * so every gap must be MORE than that: equal would allow a tie.
 *
 * If judges sat out:  counts = judges per entry, shut sheets included;
 * shut = how many shut sheets score each entry. Both are known from the list.
 *
 * `range`: the least and most each entry could end with, when that is not simply
 * its points plus full marks (see dropRange).
 */
export function decidedPlaces(sums, shut, full = MAX_SCORE, n = 1, counts, range) {
  const best = range?.most ?? sums.map((t, i) => t + (Array.isArray(shut) ? shut[i] : shut) * full), least = range?.least ?? sums, order = placesOf(sums, sums.length, counts);
  /** Does i, with nothing more, still beat j with full marks on every shut sheet? */
  const beats = (i, j) => least[i] * (counts?.[j] ?? 1) > best[j] * (counts?.[i] ?? 1);
  const open = order.findIndex((e, i) => !order.slice(i + 1).every(o => beats(e, o)));
  return order.slice(0, Math.min(n, open < 0 ? order.length : open));
}
/** With the highest and lowest left out: what each entry ends with if every shut sheet gives it nothing, or full marks. */
function dropRange({ entries, criteria, ...rules }, sheets, shut) {
  const end = mark => entries.map(e => trimmed([...sheets.map(s => points(s.scores[e], criteria)), ...Array(shut).fill(mark)]));
  return { least: end(0), most: end(fullMarks({ criteria, ...rules })) };
}
/** Places no shut sheet can change, by this list's rules. `opened`: the sheets that are open; `shut`: names of the judges whose are not. */
export const surePlaces = (list, opened, shut) => decidedPlaces(totals(opened, list.entries, list.criteria, list.drop), list.sitOut ? judgedBy(list, shut) : shut.length,
  fullMarks(list), list.places, list.sitOut && judgedBy(list), list.drop && dropRange(list, opened, shut.length));

export const decidedWinner = (sums, shut, full) => decidedPlaces(sums, shut, full)[0] ?? null;

const isObj = x => !!x && typeof x === 'object' && !Array.isArray(x);
const sameSet = (a, b) => a.length === b.length && new Set([...a, ...b]).size === a.length;

function listProblem(list) {
  if (!isObj(list) || !Array.isArray(list.entries) || !isObj(list.locks)) return 'the locked list is malformed';
  const { entries, locks } = list, judges = Object.keys(locks);
  if (entries.length < 2 || entries.length > MAX_ENTRIES || judges.length < 1 || judges.length > MAX_JUDGES
      || new Set(entries).size !== entries.length || !entries.every(e => typeof e === 'string' && e)
      || !Object.values(locks).every(f => typeof f === 'string' && HEX64.test(f))) return 'the locked list is malformed';
  return rulesProblem(list) ?? outProblem(list);
}

/** A second round must name its first, and account for every judge. More than half must be checking. */
async function secondProblem(list) {
  const { second, ...first } = list, judges = Object.keys(list.locks);
  const ok = isObj(second) && Array.isArray(second.checkers) && Array.isArray(second.missing) && second.missing.length > 0
    && sameSet([...second.checkers, ...second.missing], judges) && second.checkers.length * 2 > judges.length
    && second.first === await fingerprint(first);
  return ok ? null : 'the second round does not match the first';
}

const notesOk = ({ notes }, list) => notes === undefined || (list.notes === true && isObj(notes)
  && Object.entries(notes).every(([e, t]) => list.entries.includes(e) && typeof t === 'string' && t.trim() && t.length <= MAX_NOTE));
function sheetIsValid(sheet, list) {
  const { entries, criteria, picks } = list, out = outOf(list, sheet.judge), top = topMark(list);
  const markOk = v => Number.isInteger(v) && v >= 0 && v <= top;
  if (!isObj(sheet.scores) || !sameSet(Object.keys(sheet.scores), entries)) return false;
  // Sat out exactly what they said they would, before anybody scored.
  if (!entries.every(e => (sheet.scores[e] === SAT_OUT) === out.includes(e))) return false;
  const marks = entries.filter(e => !out.includes(e)).map(e => sheet.scores[e]);
  if (picks) return canonical(marks.sort((a, b) => b - a)) === canonical(marks.map((_, i) => picks[i] ?? 0));
  return marks.every(v => (criteria ? Array.isArray(v) && v.length === criteria.length && Array.from(v).every(markOk) : markOk(v)));
}

const plural = n => `${n} scoresheet${n === 1 ? '' : 's'}`;

/**
 * What one validator does, using only what the organiser published.
 *   listHashHex  the hash the network has held since before the scores opened
 *   announced    { totals: [number per entry], winner: entry position, order: [...] if there are places }
 * Returns { outcome, reasoning, metrics }. Never throws on bad input: a
 * malformed contest is a failed contest.
 */
export async function checkContest(contest, listHashHex) {
  try {
    return await check(contest ?? {}, listHashHex);
  } catch {
    return fail('the contest could not be read', 'contest_readable');
  }
}

const fail = (reasoning, name) => ({
  outcome: 'FailedToReproduce', reasoning,
  metrics: [{ metric_name: name, produced_value: 'no', expected_value: 'yes', within_tolerance: false }],
});

async function check({ list, opened, announced }, listHashHex) {
  const problem = listProblem(list);
  if (problem) return fail(problem, 'locked_list_valid');
  if (await fingerprint(list) !== listHashHex) return fail('the list of judges is not the one that was locked', 'locked_list_matches');

  const second = Object.hasOwn(list, 'second') ? await secondProblem(list) : null;
  if (second) return fail(second, 'second_round_valid');

  const judges = Object.keys(list.locks);
  if (!Array.isArray(opened) || opened.length > MAX_JUDGES || !opened.every(isObj)
      || new Set(opened.map(s => s.judge)).size !== opened.length
      || !opened.every(s => Object.hasOwn(list.locks, s.judge))) return fail('the opened scoresheets are not from the locked judges', 'scoresheets_match_locks');

  let changed = 0;
  for (const s of opened) if (await fingerprint(s) !== list.locks[s.judge]) changed++;
  if (changed) return fail(`${plural(changed)} did not match what was locked`, 'scoresheets_match_locks');
  const missing = judges.length - opened.length, unopened = announced?.unopened;
  if (unopened !== undefined && !(Array.isArray(unopened) && unopened.length > 0
      && sameSet(unopened, judges.filter(j => !opened.some(s => s.judge === j))))) return fail('the announcement is wrong about which scoresheets were opened', 'unopened_scoresheets_declared');
  if (missing && !unopened) return fail(`${plural(missing)} locked but never opened`, 'all_scoresheets_opened');
  if (!opened.every(s => sheetIsValid(s, list))) return fail('a scoresheet has a score that is not allowed', 'scores_allowed');
  if (!opened.every(s => notesOk(s, list))) return fail('a scoresheet has a comment that is not allowed', 'comments_allowed');

  const mine = totals(opened, list.entries, list.criteria, list.drop), counts = list.sitOut && judgedBy(list), keys = tieKeys(list, opened), top = leaders(mine, counts, keys);
  const said = Array.isArray(announced?.totals) ? announced.totals : [];
  const metrics = mine.map((t, i) => ({
    metric_name: `entry ${i + 1} total`, produced_value: String(t),
    expected_value: String(Number.isFinite(said[i]) ? said[i] : 'none'), within_tolerance: said[i] === t,
  }));
  const { places } = list, order = announced?.order, sure = missing ? surePlaces(list, opened, unopened) : null;
  // Entries still tied may be placed either way round. The totals show the tie.
  const orderOk = places === undefined ? order === undefined
    : Array.isArray(order) && order[0] === announced.winner && (missing ? canonical(order) === canonical(sure)
      : order.length === places && order.every(Number.isInteger) && new Set(order).size === places && placesOf(mine, places, counts, keys).every((e, i) => order[i] in mine && ahead(mine, counts, keys, e, order[i]) === 0));
  const winnerOk = orderOk && (missing ? sure.length > 0 && sure[0] === announced?.winner : top.includes(announced?.winner));
  if (counts) counts.forEach((n, i) => metrics.push({ metric_name: `entry ${i + 1} judges`, produced_value: String(n), expected_value: String(n), within_tolerance: true }));
  if (missing) metrics.push({ metric_name: 'scoresheets opened', produced_value: String(opened.length), expected_value: String(judges.length), within_tolerance: false });
  if (missing && places > 1) metrics.push({ metric_name: 'places certain', produced_value: String(sure.length), expected_value: String(places), within_tolerance: sure.length === places });
  metrics.push({ metric_name: places > 1 ? 'places match the totals' : 'winner has the top total', produced_value: winnerOk ? 'yes' : 'no',
    expected_value: 'yes', within_tolerance: winnerOk });

  if (list.second) {
    // Say on the record itself what is missing, and which round this one stands in for.
    metrics.push({ metric_name: "judges' phones checking", produced_value: String(list.second.checkers.length),
      expected_value: String(judges.length), within_tolerance: false });
    metrics.push({ metric_name: 'first round, left unfinished', produced_value: list.second.first, expected_value: list.second.first, within_tolerance: true });
  }

  if (said.length !== mine.length || mine.some((t, i) => said[i] !== t)) {
    return { outcome: 'FailedToReproduce', reasoning: 'the announced totals are not what the locked scores add up to', metrics };
  }
  if (missing && !winnerOk) return { outcome: 'FailedToReproduce', reasoning: `${plural(missing)} never opened, ${places > 1 && sure.length ? 'and the announced places are not the ones that are certain' : 'which could change the winner'}`, metrics };
  if (missing) return { outcome: 'PartiallyReproduced', reasoning: `same totals and same ${places > 1 ? `places as announced; ${plural(missing)} never opened, but no score could change the ${sure.length} of ${places} places named` : `winner as announced; ${plural(missing)} never opened, but no score could change the winner`}`, metrics };
  if (!winnerOk) return { outcome: 'FailedToReproduce', reasoning: places > 1 ? 'the announced places do not match the totals' : 'the announced winner does not have the top total', metrics };
  return { outcome: 'Reproduced', reasoning: `same totals and same ${places > 1 ? 'places' : 'winner'} as announced`, metrics };
}
