/**
 * contest-view.mjs: turns what a phone reports into what its screen says.
 * No page code here, so the wording can be tested. It must never say more than
 * the phones know: silence has no known cause, and nothing is final until it is
 * on the permanent record.
 */
import { fewestJudges } from '../contest-notes.mjs';

const listed = xs => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
const HOLDS = ['Reproduced', 'PartiallyReproduced'];

/** stage: new (a judge who has not joined), joining, ready, scoring, locked, opening, checking, result, stopped */
export const newView = organiser => ({ organiser, stage: organiser ? 'joining' : 'new', name: null, joinProblem: null, takenOff: false, code: null, joined: [], ...noContest() });
const noContest = () => ({ cid: null, card: null, locks: [], said: null, quick: null, late: [], signed: null, link: null, record: null,
  caught: null, stopped: null, silent: null, offer: null, tapped: null, decided: null, finishing: false, sheetProblem: null, tooSlow: false, leftOut: false, outOfIt: null, leaving: [], cannotLeave: null });

/** Files one event from the phone. Events about an older contest are ignored. */
export function step(v, e) {
  if (e.ev === 'starts contest' || e.ev === 'card') {
    // The same contest going on without somebody: a judge still scoring keeps the sheet they have started.
    const goesOn = !!v.cid && e.card.instead?.cid === v.cid;
    Object.assign(v, noContest(), { cid: e.cid, card: e.card, stage: v.organiser || (goesOn && v.stage === 'locked') ? 'locked' : 'scoring', sheet: goesOn ? v.sheet : e.cid, locks: v.cid === e.cid ? v.locks : [] });
    return v;
  }
  if (e.cid && v.cid && e.cid !== v.cid) return v;
  // Any step forward means the phone is no longer waiting for the same thing.
  if (['locks', 'locked', 'announces', 'checks', 'quick result', 'quick result changed', 'smaller round', 'has the record', 'every sheet arrived', 'finishing'].includes(e.ev)) v.silent = null;
  switch (e.ev) {
    case 'QR': v.stage = 'ready'; v.code = e.code; break;
    case 'judges': v.joined = e.names; break;
    case 'joining': v.name = e.name; v.joinProblem = null; v.stage = 'joining'; break;
    case 'join refused': v.joinProblem = e.why; if (!v.cid) v.stage = 'new'; break;
    case 'joined': v.name = e.name; v.joinProblem = null; v.takenOff = false; if (!v.cid) v.stage = 'ready'; break;
    case 'taken off': v.takenOff = true; break;
    case 'locks': if (e.cid === v.cid) v.locks = e.names; break;
    case 'sheet taken': v.stage = 'locked'; v.sheetProblem = null; break;
    case 'sheet refused': v.sheetProblem = e.why; break;
    case 'leaving': v.leaving = e.names; v.cannotLeave = e.why ?? null; break;
    case 'cannot leave out': v.cannotLeave = e.why; break;
    case 'left out': v.outOfIt = { locked: e.locked }; if (v.stage === 'scoring') v.stage = 'locked'; break;
    case 'locked': v.stage = 'opening'; break;
    case 'waiting for': v.silent = { names: e.names, step: e.step }; break;
    case 'already decided': v.decided = { shut: e.shut, choice: e.choice, certain: e.certain, places: e.places }; break;
    case 'every sheet arrived': v.decided = null; break;
    case 'finishing': v.finishing = true; break;
    case 'announces': v.decided = null; v.stage = 'checking'; v.said = e.said; break;
    case 'checks': v.decided = null; v.stage = 'checking'; v.said = { totals: e.totals, order: e.order, winner: e.winner }; break;
    case 'quick result': case 'quick result changed': v.stage = 'result'; v.tooSlow = false; v.tapped = null; v.quick = { agreed: e.agreed, outcomes: e.outcomes, without: e.without ?? [] }; break;
    case 'quick result INCOMPLETE': v.tooSlow = true; break;
    case 'late check': v.late.push(e); break;
    case 'button': v.offer = e.finishWithout; v.tapped = null; break;
    case 'smaller round': v.offer = null; v.tapped = null; break;
    case 'taps finish': v.offer = null; v.tapped = e.stillToTap; break;
    case 'signed': v.signed = { n: e.n, of: e.of }; if (e.link) v.link = e.link; break;
    case 'has the record': v.offer = null; v.tapped = null; break;
    case 'has the result': v.record = e.matches ? 'saved' : 'differs'; break;
    case 'finished without my scores': v.leftOut = true; break;
    case 'CAUGHT': v.caught = e.why; break;
    case 'NO RESULT': v.stage = 'stopped'; v.stopped = `There is no result. ${listed(e.shut)} did not open their scores, and those scores could change who won.`; break;
    case 'STOPPED': v.stage = 'stopped'; v.stopped ??= 'There is no result, because some scores never opened.'; break;
    case 'REFUSED': v.stage = 'stopped'; v.stopped = `This phone stopped the contest: ${e.why}.`; break;
    case 'FAULT': if (v.stage === 'result') v.record = v.record ?? 'failed'; else { v.stage = 'stopped'; v.stopped = `Something went wrong on this phone: ${e.e}.`; } break;
  }
  return v;
}

/** Why the organiser cannot start this contest yet, or null. */
export function notYet(v, card) {
  const need = fewestJudges(card);
  return v.joined.length >= need ? null : `${need} judges are needed${card.drop ? ' to leave out the highest and lowest score' : ''}. ${v.joined.length} ${v.joined.length === 1 ? 'has' : 'have'} joined.`;
}

/** Has every phone that checked found the result right? Only then may a winner be shown. */
export const holds = v => !v.caught && !!v.quick?.agreed && v.quick.outcomes.length > 0 && v.quick.outcomes.every(o => HOLDS.includes(o));
/** The entries in the places awarded, best first. */
export const winners = v => (v.said?.order ?? [v.said?.winner]).filter(i => v.card.entries[i] !== undefined);

/** Says who a contest went on without, or nothing. "Had not locked" is all the phones know. */
export const goesOnWithout = (c, over) => (c?.instead ? `This contest ${over ? 'went' : 'is going'} on without ${listed(c.instead.left)}, who had not locked any scores.` : '');

/** The organiser's choices while somebody has not locked: { text, buttons } to keep under a lid, and buttons in the open. */
function carryOn(v, left, lines, buttons) {
  const rest = left.filter(n => !v.leaving.includes(n)), need = fewestJudges(v.card);
  if (v.cannotLeave) lines.push(`Not possible: ${v.cannotLeave}.`);
  if (v.leaving.length) {
    lines.push(`Asking the other judges’ phones to carry on without ${listed(v.leaving)}…`);
    buttons.push({ text: `Wait for ${listed(v.leaving)} after all`, press: { leaveOut: [] } });
  }
  if (v.card.judges.length - v.leaving.length <= need) return v.leaving.length ? null : { text: `This contest needs ${need} judges, so it cannot go on without anybody.`, buttons: [] };
  return { text: 'You can carry on without a judge who has not locked. Nobody has seen any scores, and the others need do nothing.',
    buttons: rest.map(n => ({ text: `Carry on without ${n}`, press: { leaveOut: [...v.leaving, n] }, sure: `${n} cannot come back into this contest. Any scores they have started will not count.` })) };
}

/** { kind: '' | 'good' | 'warn' | 'bad', head, lines, buttons: [{ text, press }], lid?: { text, buttons: [{ text, press, sure }] } } */
export function status(v) {
  const lines = [], buttons = [], say = (kind, head) => ({ kind, head, lines, buttons });
  if (v.stage === 'joining') { lines.push('This can take a minute.'); return say('', v.organiser ? 'Getting ready…' : 'Joining…'); }
  if (v.takenOff) {
    lines.push('The organiser took you off the list of judges.', ...(v.joinProblem ? [v.joinProblem] : []));
    buttons.push({ text: 'Ask to join again', press: { again: true } });
    if (!v.cid) return say('warn', 'You are not on the list');
  }
  if (v.stage === 'ready') { lines.push('Waiting for the organiser to start a contest.'); return say('', 'You have joined'); }
  if (v.caught) { lines.push(`What went wrong: ${v.caught}.`, 'Do not use this result.'); return say('bad', 'Something does not add up'); }
  if (v.stage === 'stopped') { lines.push(v.stopped); return say('bad', 'The contest has stopped'); }
  if (v.outOfIt) { lines.push(v.outOfIt.locked ? 'The organiser carried on without your scores, although this phone had locked them. Nobody has seen them.' : 'The organiser carried on because your scores were not locked in. Nobody has seen them.'); return say('warn', 'The contest went on without you'); }
  if (v.leftOut) { lines.push('Your scores did not reach the others, and could not have changed the winner.'); return say('warn', 'Finished without your scores'); }

  // The organiser's phone is not told "locked": it sees the last lock arrive.
  const left = v.stage === 'locked' ? v.card.judges.map(j => j.name).filter(n => !v.locks.includes(n)) : [];
  if (v.offer) {
    lines.push(`We have not heard from ${listed(v.offer.map(n => `${n}’s phone`))}. Every score is already open, so finishing without ${v.offer.length === 1 ? 'it' : 'them'} cannot change who won.`);
    buttons.push({ text: `Finish without ${listed(v.offer)}`, press: { tap: true } });
  } else if (v.tapped?.length) lines.push(`Waiting for ${listed(v.tapped)} to agree to finish.`);
  else if (v.silent && !left.length && v.record !== 'saved') lines.push(`Waiting for ${listed(v.silent.names)} ${v.silent.step}.`);

  if (v.card.instead) lines.push(goesOnWithout(v.card, v.stage === 'result'));
  if (left.length) {
    lines.push(`Still to lock: ${listed(left)}.`);
    lines.push('Nobody can see any scores until everyone has locked.');
    const lid = v.organiser ? carryOn(v, left, lines, buttons) : null;
    return { ...say('', `${v.locks.length} of ${v.card.judges.length} judges have locked`), ...(lid && { lid }) };
  }
  if (v.decided) {
    const { shut, certain, places, choice } = v.decided;
    lines.push(`${listed(shut)} did not open their scores.`, places > 1 && certain < places ? `They cannot change the first ${certain === 1 ? 'place' : `${certain} places`}, but they could change the rest.` : 'They cannot change who won.');
    if (choice && !v.finishing) { lines.push('Finish now, or keep waiting. If the scores turn up, they still count.'); buttons.push({ text: 'Finish now', press: { finishNow: true } }); }
    else lines.push(v.finishing ? 'Finishing…' : 'The organiser can finish now, or wait.');
    return say('warn', certain < places ? 'Part of the result is certain' : 'The result is already certain');
  }
  if (v.stage === 'opening' || v.stage === 'locked') return say('', 'Everyone has locked. Opening the scores…');
  if (v.stage === 'checking') {
    if (v.tooSlow) lines.push('Some phones have not answered yet, so there is no result to show.');
    return say(v.tooSlow ? 'warn' : '', 'Every judge’s phone is checking the result…');
  }
  // From here on there are checks from every judge's phone, or from all but those left out.
  if (!v.quick.agreed) { lines.push('Do not use this result.'); return say('bad', 'The judges’ phones do not agree'); }
  if (!holds(v)) { lines.push('Do not use this result.'); return say('bad', v.quick.outcomes.every(o => o === 'FailedToReproduce') ? 'The announced result is wrong' : 'The phones could not check the result'); }
  if (v.quick.without.length) lines.push(`Finished without a check from ${listed(v.quick.without)}.`);
  for (const l of v.late) lines.push(l.problem ? `${l.problem}.` : `${l.name} checked later and ${l.agrees ? 'agrees' : 'does NOT agree'}.`);
  if (v.signed) lines.push(`Signed by ${v.signed.n} of ${v.signed.of} judges’ phones.`);
  lines.push({ saved: 'Saved on the permanent record.', differs: 'The permanent record is different. Do not use this result.', failed: 'It could not be saved on the permanent record.' }[v.record] ?? 'Saving the permanent record. It is not final until then.');
  const late = v.late.some(l => l.problem || !l.agrees);
  return say(v.record === 'differs' ? 'bad' : late || v.record === 'failed' ? 'warn' : 'good', `${v.quick.without.length ? 'The phones that checked' : 'All the judges’ phones'} agree`);
}
