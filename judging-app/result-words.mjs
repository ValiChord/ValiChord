/**
 * result-words.mjs: what the share page says about a result, kept apart from the
 * page so the wording can be tested. It must never claim more than was checked.
 */
export const placeName = i => `${i + 1}${['st', 'nd', 'rd'][(i + 1) % 100 - (i + 1) % 10 === 10 ? 3 : i % 10] ?? 'th'}`;
export const pointsText = x => String(Math.round(x * 100) / 100);

/** Says when entries have the same points, because the order between them may mean nothing. */
export function tieNote(s, order) {
  const per = i => s.totals[i] / (s.judgedBy?.[i] ?? 1), same = (a, b) => Math.abs(per(a) - per(b)) < 1e-9;
  const groups = [];
  for (const e of order) {
    const g = s.entries.map((_, i) => i).filter(i => same(i, e));
    if (g.length > 1 && !groups.some(o => o.includes(e))) groups.push(g);
  }
  return groups.map(g => `Tie: ${g.map(i => s.entries[i]).join(' and ')} have the same points.${s.tieBreak ? ' The judges agreed a tie-break rule before scoring. If that is level too, the order between them means nothing.' : ''}`);
}

/** The check panel: { kind: 'good' | 'warn' | 'bad', head, lines }. */
export function panel({ statement: s, signatures: c, scores, look }) {
  const phones = n => `${n} judge${n === 1 ? '’s phone' : 's’ phones'}`, lines = [];
  let kind, head;
  if (!c) [kind, head] = ['warn', 'This browser cannot check signatures'];
  else if (c.signed === c.of) [kind, head] = ['good', `Signed by all ${phones(c.of)}`];
  else if (c.signed) [kind, head] = [c.bad ? 'bad' : 'warn', `Signed by ${c.signed} of ${phones(c.of)}`];
  else [kind, head] = ['bad', c.bad ? 'The signatures do not match this result' : 'No judge’s phone has signed this'];
  if (!c) lines.push('That does not mean it is unsigned. Try a newer browser.');
  if (c?.bad) lines.push(`${c.bad} signature${c.bad === 1 ? ' does' : 's do'} not match. Either something here was changed, or ${c.bad === 1 ? 'that phone' : 'those phones'} signed something else.`);
  if (c?.missing) lines.push(`${c.missing} ha${c.missing === 1 ? 's' : 've'} not signed. A phone may have been off, or may not agree.`);
  if (s.without) lines.push(`The contest went on without ${s.without} judge${s.without === 1 ? '' : 's'}. No locked scores from ${s.without === 1 ? 'that judge' : 'them'} had reached the other judges’ phones, which agreed to carry on before any score was opened.`);
  if (s.unopened) lines.push(`${s.unopened} scoresheet${s.unopened === 1 ? ' was' : 's were'} never opened. No score on ${s.unopened === 1 ? 'it' : 'them'} could change the place${s.order ? 's' : ''} named here.`);
  lines.push(scores ? 'This page added up every score again, on this device, and the result is right.' : 'This short version has no single scores, so this page cannot add them up again.');
  if (c?.signed) lines.push('A signature shows which phones approved this result, not who was holding them.');
  if (look?.logo || look?.date || look?.message) lines.push('The logo, colour, date and message were added afterwards. No phone signed those.');
  return { kind, head, lines };
}
