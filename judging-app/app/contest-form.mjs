/**
 * contest-form.mjs: turns what people tap into a contest's rules and a judge's
 * scoresheet, and says those rules in plain words. No page code here, so all of
 * it can be tested. The rules themselves are in demo/contest-check.mjs.
 *
 * form = { title, entries: [name], way: 'score' | 'pick', places, showScores,
 *          sitOut, tieBreak, notes,
 *          top, per, drop, criteria: [{ name, weight, look }], guide, bands   when scoring
 *          pickPoints: [3, 2, 1],                           when picking
 *          template, kept }                                 see startFrom
 *
 * bands: what the scores mean, best first: { text, from } or { text, at }. `at` is a
 * share of the top score, so untouched ones follow it when the organiser changes it.
 */
import { ALL_WEIGHTS, MAX_CRITERIA, MAX_NOTE, MAX_TOP, MIN_DROP_JUDGES, SAT_OUT, criteriaOk, picksOk, topMark, usualPicks } from '../../demo/contest-check.mjs';
import { MAX_BANDS, MAX_LOOK_FOR, MAX_MEANING, MAX_TITLE, cardProblem } from '../contest-notes.mjs';
import { placeName, pointsText } from '../result-words.mjs';
import { TEMPLATES } from './templates.mjs';

export const MAX_ENTRIES = 30;
export const newForm = () => ({ title: '', entries: ['', '', ''], way: 'score', places: 3, showScores: false, sitOut: false, tieBreak: false, notes: false,
  top: 10, per: 1, drop: false, criteria: [], pickPoints: usualPicks(3), guide: false, bands: usualBands(), template: '', kept: {} });
const usualBands = () => [['Outstanding', 0.9], ['Very good', 0.7], ['Good', 0.5], ['Fair', 0.3], ['Needs work', 0]].map(([text, at]) => ({ text, at }));

/** The bands as they stand, each with the score it starts from. With a small top score, some untouched ones have no room and drop out. */
export function bandsNow({ bands, top }) {
  const seen = new Set(bands.filter(b => b.at === undefined).map(b => b.from)); // one the organiser moved wins
  return bands.flatMap((b, i) => {
    const from = b.at === undefined ? b.from : b.at && Math.max(1, Math.round(b.at * (top || 0)));
    if (b.at !== undefined && seen.has(from)) return [];
    seen.add(from);
    return [{ i, from, text: b.text }];
  });
}

const FILLED = ['way', 'sitOut', 'drop', 'tieBreak', 'notes', 'top', 'per', 'criteria', 'pickPoints', 'guide', 'bands'];
/**
 * Fills in the form from a ready-made contest, or '' for the organiser's own.
 * The name, entries, places and what is shared are left alone. What was there
 * before is kept, so going back to it loses nothing.
 */
export function startFrom(form, id) {
  if (id === form.template) return;
  form.kept[form.template] = Object.fromEntries(FILLED.map(k => [k, form[k]]));
  const t = TEMPLATES.find(x => x.id === id), blank = newForm();
  Object.assign(form, form.kept[id] ?? { ...Object.fromEntries(FILLED.map(k => [k, blank[k]])),
    ...(t && { criteria: t.criteria.map(([name, weight, look]) => ({ name, weight, look })), guide: true, tieBreak: true, sitOut: !!t.sitOut, notes: !!t.notes }) }, { template: id });
}

/** Whole weights that add up to 100, as even as they can be. */
export const evenWeights = n => Array.from({ length: n }, (_, i) => Math.floor(ALL_WEIGHTS / n) + (i < ALL_WEIGHTS % n ? 1 : 0));

const tidy = s => String(s ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
/** An entry may be called anything, even “constructor”. */
const own = (o, k) => (Object.hasOwn(o, k) ? o[k] : undefined);
const twice = names => names.find((n, i) => names.findIndex(m => m.toLowerCase() === n.toLowerCase()) !== i);
const listed = xs => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

/** Which choices cannot go together, and why. The page greys these out. */
export function blocked(form) {
  const pick = form.way === 'pick', criteria = !pick && form.criteria.length > 0, why = {};
  if (pick) why.drop = 'Only when judges give scores.';
  else if (form.sitOut) why.drop = 'Not when judges may sit out an entry.';
  if (form.drop && !pick) why.sitOut = 'Not when the highest and lowest scores are left out.';
  if (form.sitOut && !criteria) why.tieBreak = 'Not when judges may sit out an entry, unless you use criteria.';
  return why;
}

/** { card, problems: [{ at, text }] }. The card is null while anything is wrong. `at` names the part of the page to fix. */
export function buildContest(form) {
  const problems = [], bad = (at, text) => problems.push({ at, text });
  const title = tidy(form.title), entries = form.entries.map(tidy).filter(Boolean), no = blocked(form), pick = form.way === 'pick';
  if (!title) bad('title', 'Give the contest a name.');
  else if (title.length > MAX_TITLE) bad('title', `Make the name shorter: ${MAX_TITLE} letters at most.`);
  if (entries.length < 2) bad('entries', 'Add at least two entries.');
  if (entries.length > MAX_ENTRIES) bad('entries', `${MAX_ENTRIES} entries at most.`);
  if (twice(entries)) bad('entries', `“${twice(entries)}” is there twice.`);
  const card = { title, entries };
  if (!Number.isInteger(form.places) || form.places < 1) bad('places', 'Choose how many places to award.');
  else if (entries.length > 1 && form.places > entries.length) bad('places', `There are only ${entries.length} entries, so award ${entries.length} places at most.`);
  else if (form.places > 1) card.places = form.places;
  if (pick) {
    card.picks = [...form.pickPoints];
    if (entries.length > 1 && card.picks.length > entries.length) bad('picks', `There are only ${entries.length} entries to pick from.`);
    else if (entries.length > 1 && !picksOk(card.picks, entries)) bad('picks', 'Use whole points from 1 to 100. A lower pick cannot be worth more than a higher one.');
  } else {
    const { top, per } = form, criteria = form.criteria.map(c => ({ name: tidy(c.name), weight: c.weight })), look = form.criteria.map(c => tidy(c.look)), guide = {};
    if (!Number.isInteger(top) || top < 1 || top * per > MAX_TOP) bad('scale', `The top score must be a whole number from 1 to ${MAX_TOP / per}.`);
    else if (top !== 10 || per !== 1) card.scale = { top: top * per, per };
    if (criteria.length) {
      const total = criteria.reduce((a, c) => a + (Number(c.weight) || 0), 0);
      if (criteria.length > MAX_CRITERIA) bad('criteria', `${MAX_CRITERIA} criteria at most.`);
      else if (criteria.some(c => !c.name)) bad('criteria', 'Give every criterion a name, or remove it.');
      else if (twice(criteria.map(c => c.name))) bad('criteria', `“${twice(criteria.map(c => c.name))}” is there twice.`);
      else if (total !== ALL_WEIGHTS) bad('criteria', `The shares add up to ${pointsText(total)}. They must add up to ${ALL_WEIGHTS}.`);
      else if (!criteriaOk(criteria)) bad('criteria', 'Each share must be a whole number above zero.');
      card.criteria = criteria;
      if (look.some(t => t.length > MAX_LOOK_FOR)) bad('criteria', `Make “what to look for” shorter: ${MAX_LOOK_FOR} letters at most.`);
      if (look.some(Boolean)) guide.lookFor = look;
    }
    if (form.guide) {
      const bands = bandsNow(form).map(b => ({ from: b.from, text: tidy(b.text) })).sort((a, b) => b.from - a.from), same = bands.find((b, i) => b.from === bands[i + 1]?.from);
      if (!bands.length) bad('guide', 'Say what at least one score means, or untick it.');
      else if (bands.length > MAX_BANDS) bad('guide', `${MAX_BANDS} meanings at most.`);
      else if (bands.some(b => !b.text)) bad('guide', 'Give every score a meaning, or remove it.');
      else if (bands.some(b => b.text.length > MAX_MEANING)) bad('guide', `Make each meaning shorter: ${MAX_MEANING} letters at most.`);
      else if (Number.isInteger(top) && bands.some(b => !Number.isInteger(b.from) || b.from > top)) bad('guide', `Each meaning must start at a whole number from 0 to ${top}.`);
      else if (same) bad('guide', `Two meanings start at ${same.from}.`);
      guide.bands = bands;
    }
    if (Object.keys(guide).length) card.guide = guide;
    if (form.drop && !no.drop) card.drop = true;
  }
  if (form.sitOut && !no.sitOut) {
    card.sitOut = true;
    if (pick && entries.length > 1 && entries.length === card.picks.length) bad('picks', `With ${entries.length} entries and ${card.picks.length} picks, nobody could sit one out. Ask for fewer picks, or add an entry.`);
  }
  // With criteria, the one with the biggest share decides first.
  if (form.tieBreak && !no.tieBreak) card.tieBreak = card.criteria ? card.criteria.map((_, i) => i).sort((a, b) => card.criteria[b].weight - card.criteria[a].weight || a - b) : 'countback';
  if (form.notes) card.notes = true;
  if (form.showScores) card.share = 'full';
  if (!problems.length) {
    // The number of judges is not known yet; the phones check that when everyone has joined.
    const problem = cardProblem({ ...card, judges: Array.from({ length: MIN_DROP_JUDGES }, (_, i) => ({ name: `j${i}`, key: `k${i}` })) });
    if (problem) bad('more', `Something does not fit together: ${problem}.`);
  }
  return { card: problems.length ? null : card, problems };
}

/** The guidance in words: { bands: [{ range: '7 to 8', text }], lookFor: [{ name, text }] }. Shown beside the rules, and again while scoring. */
export function guidance({ guide = {}, criteria, ...card }) {
  const per = card.scale?.per ?? 1, top = topMark(card) / per, bands = guide.bands ?? [];
  return {
    bands: bands.map(({ from, text }, i) => { const to = i ? bands[i - 1].from - 1 / per : top; return { range: from === to ? pointsText(from) : `${pointsText(from)} to ${pointsText(to)}`, text }; }),
    lookFor: (guide.lookFor ?? []).flatMap((text, i) => (text ? [{ name: criteria[i].name, text }] : [])),
  };
}
/** What this typed score means, or '' if it is not a score or nothing is said about it. */
export function meaning(card, typed) {
  const n = readMark(card, typed);
  return n === null ? '' : card.guide?.bands?.find(b => n >= b.from * (card.scale?.per ?? 1))?.text ?? '';
}
/** A typed score as the whole number kept inside, or null. */
function readMark(card, t) {
  const per = card.scale?.per ?? 1, s = String(t ?? '').trim().replace(',', '.');
  const n = /^\d+(\.\d+)?$/.test(s) ? Number(s) * per : NaN, whole = Math.round(n);
  return Math.abs(n - whole) < 1e-9 && whole <= topMark(card) ? whole : null;
}

/** The rules in plain sentences. Every judge reads these, and the guidance above, before agreeing, so nothing on the card may go unsaid. */
export function explain(card) {
  const says = [], per = card.scale?.per ?? 1, top = pointsText(topMark(card) / per);
  if (card.picks) says.push(card.picks.length === 1 ? `Pick your favourite. It earns ${card.picks[0]} point${card.picks[0] === 1 ? '' : 's'}.`
    : `Pick your ${listed(card.picks.map((_, i) => placeName(i)))}. They earn ${listed(card.picks.map(String))} points.`);
  else says.push(`Score every entry from 0 to ${top}${per === 2 ? '. Halves are allowed' : per === 10 ? '. Tenths are allowed' : ''}.`);
  if (card.criteria) says.push(`Give a score for each of these: ${listed(card.criteria.map(c => `${c.name} (${c.weight}%)`))}.`);
  if (card.drop) says.push('For each entry, the highest and the lowest score are left out.');
  if (card.sitOut) says.push('If you know somebody, you can sit that entry out. Everyone will see that you did. Entries are then compared by their average.');
  says.push((card.places ?? 1) > 1 ? `Places awarded: ${listed(Array.from({ length: card.places }, (_, i) => placeName(i)))}.` : 'There is one winner.');
  if (card.tieBreak === 'countback') says.push(`If entries tie, the one with more top ${card.picks ? 'picks' : 'scores'} goes first.`);
  else if (card.tieBreak) says.push(`If entries tie, compare them by ${listed(card.tieBreak.map(i => card.criteria[i].name))}, in that order.`);
  else says.push('If entries tie, it stays a tie.');
  if (card.notes) says.push(`You can write a comment for each entry.${card.share === 'full' ? '' : ' Only the people in this contest will see them.'}`);
  says.push(card.share === 'full' ? `The result people can share will show every judge’s name and every score${card.notes ? ' and comment' : ''}.` : 'The result people can share will show the points only, not who gave what.');
  return says;
}

/**
 * A judge's answers as a scoresheet: { scores, notes?, problems }.
 *   answers = { marks: { entry: [text per criterion] }, picks: [entry], out: [entry], notes: { entry: text } }
 * Marks are what the judge typed; inside they are whole numbers.
 */
export function fillSheet(card, { marks = {}, picks = [], out = [], notes = {} }) {
  const problems = [], scores = Object.create(null), sat = card.sitOut ? out : [];
  for (const e of card.entries) {
    if (sat.includes(e)) scores[e] = SAT_OUT;
    else if (card.picks) scores[e] = picks.includes(e) ? card.picks[picks.indexOf(e)] ?? 0 : 0;
    else {
      const got = (card.criteria ?? [0]).map((_, i) => readMark(card, own(marks, e)?.[i])), missing = got.findIndex(v => v === null);
      if (missing >= 0) {
        const typed = String(own(marks, e)?.[missing] ?? '').trim(), what = `${e}${card.criteria ? `, ${card.criteria[missing].name}` : ''}`;
        problems.push({ at: e, text: typed ? `${what}: “${typed}” is not a score you can give.` : `${what} has no score yet.` });
      }
      scores[e] = card.criteria ? got : got[0];
    }
    if ((own(notes, e) ?? '').trim().length > MAX_NOTE) problems.push({ at: e, text: `The comment for ${e} is too long.` });
  }
  if (card.picks && card.entries.length - new Set(sat).size < card.picks.length) {
    problems.push({ at: 'picks', text: `You are sitting out too many: ${card.picks.length} must be left to pick from. If you really cannot judge the rest, tell the organiser.` });
  } else if (card.picks) {
    const good = picks.filter(e => card.entries.includes(e) && !sat.includes(e));
    if (new Set(good).size < card.picks.length) problems.push({ at: 'picks', text: `Pick your ${placeName(new Set(good).size)}.` });
  }
  const said = Object.entries(notes).map(([e, t]) => [e, t.trim()]).filter(([e, t]) => t && card.entries.includes(e));
  return { scores: { ...scores }, ...(card.notes && said.length && { notes: Object.fromEntries(said) }), problems };
}
