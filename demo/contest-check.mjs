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

export function totals(sheets, entries) {
  return entries.map(e => sheets.reduce((sum, s) => sum + s.scores[e], 0));
}

/** Positions of the top entries: more than one when there is a tie. */
export function leaders(sums) {
  const top = Math.max(...sums);
  return sums.flatMap((t, i) => (t === top ? [i] : []));
}

/**
 * The winner that `shut` unopened sheets cannot change, whatever they say, or
 * null. Each could give one entry full marks and its rival nothing, so the lead
 * must be MORE than that: equal would allow a tie.
 */
export function decidedWinner(sums, shut) {
  const top = leaders(sums), lead = sums[top[0]] - Math.max(...sums.filter((_, i) => i !== top[0]));
  return top.length === 1 && lead > shut * MAX_SCORE ? top[0] : null;
}

const isObj = x => !!x && typeof x === 'object' && !Array.isArray(x);
const sameSet = (a, b) => a.length === b.length && new Set([...a, ...b]).size === a.length;

function listProblem(list) {
  if (!isObj(list) || !Array.isArray(list.entries) || !isObj(list.locks)) return 'the locked list is malformed';
  const { entries, locks } = list, judges = Object.keys(locks);
  if (entries.length < 2 || entries.length > MAX_ENTRIES || judges.length < 1 || judges.length > MAX_JUDGES
      || new Set(entries).size !== entries.length || !entries.every(e => typeof e === 'string' && e)
      || !Object.values(locks).every(f => typeof f === 'string' && HEX64.test(f))) return 'the locked list is malformed';
  return null;
}

/** A second round must name its first, and account for every judge. More than half must be checking. */
async function secondProblem(list) {
  const { second, ...first } = list, judges = Object.keys(list.locks);
  const ok = isObj(second) && Array.isArray(second.checkers) && Array.isArray(second.missing) && second.missing.length > 0
    && sameSet([...second.checkers, ...second.missing], judges) && second.checkers.length * 2 > judges.length
    && second.first === await fingerprint(first);
  return ok ? null : 'the second round does not match the first';
}

function sheetIsValid(sheet, entries) {
  return isObj(sheet.scores) && sameSet(Object.keys(sheet.scores), entries)
    && Object.values(sheet.scores).every(v => Number.isInteger(v) && v >= 0 && v <= MAX_SCORE);
}

const plural = n => `${n} scoresheet${n === 1 ? '' : 's'}`;

/**
 * What one validator does, using only what the organiser published.
 *   listHashHex  the hash the network has held since before the scores opened
 *   announced    { totals: [number per entry], winner: entry position }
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
  if (!opened.every(s => sheetIsValid(s, list.entries))) return fail('a scoresheet has a score that is not allowed', 'scores_allowed');

  const mine = totals(opened, list.entries), top = leaders(mine);
  const said = Array.isArray(announced?.totals) ? announced.totals : [];
  const metrics = mine.map((t, i) => ({
    metric_name: `entry ${i + 1} total`, produced_value: String(t),
    expected_value: String(Number.isFinite(said[i]) ? said[i] : 'none'), within_tolerance: said[i] === t,
  }));
  const winnerOk = missing ? decidedWinner(mine, missing) === announced?.winner : top.includes(announced?.winner);
  if (missing) metrics.push({ metric_name: 'scoresheets opened', produced_value: String(opened.length), expected_value: String(judges.length), within_tolerance: false });
  metrics.push({ metric_name: 'winner has the top total', produced_value: winnerOk ? 'yes' : 'no',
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
  if (missing && !winnerOk) return { outcome: 'FailedToReproduce', reasoning: `${plural(missing)} never opened, which could change the winner`, metrics };
  if (missing) return { outcome: 'PartiallyReproduced', reasoning: `same totals and same winner as announced; ${plural(missing)} never opened, but no score could change the winner`, metrics };
  if (!winnerOk) return { outcome: 'FailedToReproduce', reasoning: 'the announced winner does not have the top total', metrics };
  return { outcome: 'Reproduced', reasoning: 'same totals and same winner as announced', metrics };
}
