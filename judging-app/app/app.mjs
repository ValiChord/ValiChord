/**
 * app.mjs: the app's screens: setting up a contest, what the judges agree to,
 * one judge's scoresheet, and how the contest is going.
 * Opened with ?phone=0 (organiser), 1, 2… it is joined to that pretend phone, see
 * pretend-phones/screens.mjs. Otherwise it is practice, and nothing leaves the page.
 * What is allowed, and how it is worded, is in contest-form.mjs.
 */
import { MAX_CRITERIA, MAX_NOTE, SAT_OUT, topMark, usualPicks } from '../../demo/contest-check.mjs';
import { placeName, pointsText, tieNote } from '../result-words.mjs';
import { MAX_NAME, joinCodeIn, nameProblem, readCode, tidyName } from '../joining.mjs';
import { qr } from '../qr.mjs';
import { scan } from '../scan.mjs';
import { fromLink, readShared } from '../share-link.mjs';
import { goesOnWithout, holds, newView, notYet, status, step, winners } from './contest-view.mjs';
import { MAX_BANDS, MAX_LOOK_FOR, MAX_MEANING } from '../contest-notes.mjs';
import { MAX_ENTRIES, bandsNow, blocked, buildContest, evenWeights, explain, fillSheet, guidance, meaning, newForm, startFrom } from './contest-form.mjs';
import { TEMPLATES } from './templates.mjs';

const $ = id => document.getElementById(id), root = $('screen');
const el = (tag, props = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) k in n ? (n[k] = v) : n.setAttribute(k, v);
  n.append(...kids.flat().filter(k => k !== null && k !== undefined && k !== false));
  return n;
};
const button = (text, onclick, props = {}) => el('button', { type: 'button', textContent: text, onclick, ...props });
/** `means` is read out after the button's own words. */
const choice = (text, on, pick, id, means) => button(text, pick, { className: on ? 'on' : '', ariaPressed: String(on), id, ...(means && { ariaLabel: `${text}, ${means}` }) });
const soft = text => el('p', { className: 'soft small', textContent: text });
const card = (at, wrong, ...kids) => el('section', { className: `card${wrong.some(p => p.at === at) ? ' wrong' : ''}` }, ...kids,
  ...wrong.filter(p => p.at === at).map(p => el('p', { className: 'wrongText', textContent: p.text })));

const PHONE = new URLSearchParams(location.search).get('phone'), joined = /^\d{1,2}$/.test(PHONE ?? ''), organiser = PHONE === '0';
let form = newForm(), showProblems = false, moreOpen = false;

/** Draws a screen again, keeping the cursor where it was. */
function draw(make, fresh) {
  const id = document.activeElement?.id, y = scrollY;
  root.replaceChildren(...make());
  if (fresh) { scrollTo(0, 0); root.querySelector('h1').focus({ preventScroll: true }); } else { $(id)?.focus(); scrollTo(0, y); }
}
const heading = text => el('h1', { textContent: text, tabIndex: -1 });
/** The checker is carried inside the app, so it needs no website and cannot come from a cheat. */
const checkAnother = () => el('p', {}, el('a', { href: '../result.html', target: '_blank', rel: 'noopener', textContent: 'Check somebody’s result' }));
const bar = (...kids) => el('div', { className: 'bar' }, el('div', {}, ...kids));
const goToProblem = () => root.querySelector('.wrong')?.scrollIntoView({ block: 'center' });

// ── Setting up ──────────────────────────────────────────────────────────────
const setUp = fresh => draw(setUpScreen, fresh);
const change = x => { Object.assign(form, x); setUp(); };

function setUpScreen() {
  const { problems } = buildContest(form), wrong = showProblems ? problems : [], no = blocked(form), pick = form.way === 'pick';
  // Typing must not redraw the page: a redraw as the box loses focus would swallow the tap that left it.
  const live = (id, set, props) => el('input', { type: 'text', id, autocomplete: 'off', oninput: e => set(e.target.value), ...props });
  const tick = (key, title, more) => el('label', { className: `tick${no[key] ? ' off' : ''}` },
    el('input', { type: 'checkbox', id: key, checked: form[key] && !no[key], disabled: !!no[key], onchange: e => change({ [key]: e.target.checked }) }),
    el('span', {}, title, soft(no[key] ?? more)));
  const wholeNumber = v => (/^\d+$/.test(v.trim()) ? Number(v) : NaN);

  const entries = form.entries.map((name, i) => el('div', { className: 'row' },
    live(`entry${i}`, v => { form.entries[i] = v; }, { value: name, ariaLabel: `Entry ${i + 1}`, placeholder: `Entry ${i + 1}`,
      onkeydown: e => { if (e.key === 'Enter' && i === form.entries.length - 1 && form.entries.length < MAX_ENTRIES) addEntry(); } }),
    form.entries.length > 2 && button('✕', () => { form.entries.splice(i, 1); setUp(); }, { ariaLabel: `Remove entry ${i + 1}` })));
  const addEntry = () => { form.entries.push(''); setUp(); $(`entry${form.entries.length - 1}`).focus(); };

  const criteria = form.criteria.map((c, i) => el('div', { className: 'criterion' }, el('div', { className: 'row' },
    live(`criterion${i}`, v => { c.name = v; }, { value: c.name, ariaLabel: `Criterion ${i + 1}`, placeholder: ['Taste', 'Looks', 'Originality'][i] ?? 'Name' }),
    live(`weight${i}`, v => { c.weight = wholeNumber(v); $('shares').replaceWith(shares()); }, { value: Number.isNaN(c.weight) ? '' : c.weight, inputMode: 'numeric', className: 'short', ariaLabel: `Share of the points for criterion ${i + 1}, out of 100` }), '%',
    button('✕', () => { form.criteria.splice(i, 1); evenOut(); }, { ariaLabel: `Remove criterion ${i + 1}` })),
    el('textarea', { id: `look${i}`, rows: 2, oninput: e => { c.look = e.target.value; }, value: c.look ?? '', maxLength: MAX_LOOK_FOR, ariaLabel: `What to look for in criterion ${i + 1}`, placeholder: 'What to look for, if you like' })));
  const evenOut = () => { evenWeights(form.criteria.length).forEach((w, i) => { form.criteria[i].weight = w; }); setUp(); };
  const shares = () => {
    const total = form.criteria.reduce((a, c) => a + (c.weight || 0), 0);
    return el('p', { id: 'shares', role: 'status', className: total === 100 ? 'soft small' : 'wrongText', textContent: total === 100 ? 'The shares add up to 100%.' : `The shares add up to ${total}%. They must add up to 100%.` });
  };

  // Redrawn on its own while the top score is typed, so the cursor stays put.
  const bands = () => el('div', { id: 'bands' }, ...bandsNow(form).map(({ i, from, text }) => el('div', { className: 'row' },
    live(`from${i}`, v => { form.bands[i].from = wholeNumber(v); delete form.bands[i].at; }, { value: Number.isNaN(from) ? '' : from, inputMode: 'numeric', className: 'short', ariaLabel: `Meaning ${i + 1}: this score and up` }),
    el('span', { textContent: '+', ariaHidden: 'true' }),
    live(`means${i}`, v => { form.bands[i].text = v; }, { value: text, maxLength: MAX_MEANING, ariaLabel: `Meaning ${i + 1}`, placeholder: 'Meaning' }),
    button('✕', () => { form.bands.splice(i, 1); setUp(); }, { ariaLabel: `Remove meaning ${i + 1}` }))),
  form.bands.length < MAX_BANDS && button('Add a meaning', () => { form.bands.push({ from: NaN, text: '' }); setUp(); $(`from${form.bands.length - 1}`).focus(); }));

  const scoring = !pick && [
    el('div', { className: 'part' }, el('h2', { textContent: 'Scores' }),
      el('div', { className: 'row' }, el('label', { htmlFor: 'top', textContent: 'Top score' }),
        live('top', v => { form.top = wholeNumber(v); $('bands')?.replaceWith(bands()); }, { value: Number.isNaN(form.top) ? '' : form.top, inputMode: 'numeric', className: 'short' })),
      el('div', { className: 'choices' }, [[1, 'Whole numbers'], [2, 'Halves'], [10, 'Tenths']].map(([per, t]) => choice(t, form.per === per, () => change({ per }), `per${per}`))),
      tick('guide', 'Say what the scores mean', 'So a 7 means the same to every judge.'), form.guide && bands()),
    el('div', { className: 'part' }, el('h2', { textContent: 'Criteria' }), soft('For example taste, looks and originality, each with its own score.'), ...criteria,
      form.criteria.length > 0 && shares(),
      el('div', { className: 'choices' },
        form.criteria.length < MAX_CRITERIA && button('Add a criterion', () => { form.criteria.push({ name: '', weight: 0, look: '' }); evenOut(); $(`criterion${form.criteria.length - 1}`).focus(); }),
        form.criteria.length > 1 && button('Make them equal', evenOut)))];
  const picking = pick && el('div', { className: 'part' }, el('h2', { textContent: 'Points for each pick' }),
    ...form.pickPoints.map((p, i) => el('div', { className: 'row' }, el('label', { htmlFor: `pick${i}`, textContent: placeName(i) }),
      live(`pick${i}`, v => { form.pickPoints[i] = wholeNumber(v); }, { value: Number.isNaN(p) ? '' : p, inputMode: 'numeric', className: 'short' }))));

  // Problems inside "More options" must not hide behind a closed lid.
  const inside = ['scale', 'criteria', 'guide', 'more', ...(pick ? ['picks'] : [])], hidden = wrong.filter(p => inside.includes(p.at));
  const ready = TEMPLATES.find(t => t.id === form.template);
  return [heading('Set up a contest'),
    el('section', { className: 'card' }, el('h2', { textContent: 'What kind of contest?' }),
      el('div', { className: 'choices' }, [{ id: '', name: 'My own' }, ...TEMPLATES].map(t => choice(t.name, form.template === t.id, () => { startFrom(form, t.id); setUp(); }, `kind-${t.id}`))),
      ready ? el('div', { role: 'status' }, el('p', { textContent: `Filled in for you: ${ready.criteria.map(([n, w]) => `${n} ${w}%`).join(', ')}, with notes on what to look for.` }),
        soft('A suggestion, not official rules. Change any of it under “More options”.')) : soft('Pick one to have the scoring filled in for you.')),
    card('title', wrong, el('h2', {}, el('label', { htmlFor: 'title', textContent: 'What is it called?' })), live('title', v => { form.title = v; }, { value: form.title, placeholder: ready?.title ?? 'Village cake contest' })),
    card('entries', wrong, el('h2', { textContent: 'What is being judged?' }), ...entries, form.entries.length < MAX_ENTRIES && button('Add another', addEntry, { id: 'add' })),
    card('way', wrong, el('h2', { textContent: 'How will they judge?' }), el('div', { className: 'ways' },
      choice('Score each one', !pick, () => change({ way: 'score' }), 'score'), choice('Pick favourites', pick, () => change({ way: 'pick' }), 'pick')),
      pick && el('div', {}, soft('How many favourites does each judge pick?'), el('div', { className: 'choices' }, [1, 2, 3, 4, 5].map(n => choice(String(n), form.pickPoints.length === n, () => change({ pickPoints: usualPicks(n) }), `picks${n}`))))),
    card('places', wrong, el('h2', { textContent: 'How many places are awarded?' }),
      el('div', { className: 'choices' }, [1, 2, 3, 4, 5, 6].map(n => choice(n === 1 ? 'Winner only' : String(n), form.places === n, () => change({ places: n }), `places${n}`)))),
    el('section', { className: `card${hidden.length ? ' wrong' : ''}` }, el('details', { open: moreOpen || hidden.length > 0, ontoggle: e => { moreOpen = e.target.open; } },
      el('summary', { textContent: 'More options' }), el('div', {}, scoring || [], picking,
        el('div', { className: 'part' },
          tick('sitOut', 'Judges may sit out an entry', 'For when a judge knows somebody.'),
          tick('drop', 'Leave out the highest and lowest score', 'So one judge cannot sink or save an entry alone. Needs 5 judges or more.'),
          tick('tieBreak', 'Break ties', pick ? 'More top picks goes first.' : form.criteria.length ? 'The criterion with the biggest share decides first.' : 'More top scores goes first.'),
          tick('notes', 'Judges can write comments', 'One for each entry.'),
          tick('showScores', 'Show every score in the shared result', 'With the judges’ names. Otherwise only the points are shown.')))),
      ...hidden.map(p => el('p', { className: 'wrongText', textContent: p.text }))),
    checkAnother(),
    bar(button('See what the judges see', () => {
      const made = buildContest(form);
      showProblems = true;
      if (made.card) agree(made.card); else { setUp(); goToProblem(); }
    }, { className: 'main', id: 'next' }))];
}

// ── What each judge agrees to ───────────────────────────────────────────────
const meanings = bands => el('dl', {}, ...bands.map(b => el('div', {}, el('dt', { textContent: b.range }), el('dd', { textContent: b.text }))));
function guideCards(c) {
  const { bands, lookFor } = guidance(c);
  return [bands.length > 0 && el('section', { className: 'card' }, el('h2', { textContent: 'What the scores mean' }), meanings(bands)),
    lookFor.length > 0 && el('section', { className: 'card' }, el('h2', { textContent: 'What to look for' }), el('ul', {}, lookFor.map(l => el('li', {}, el('b', { textContent: l.name }), `: ${l.text}`))))].filter(Boolean);
}
let agreeing = false;
function agree(c) {
  agreeing = true;
  draw(() => [heading(c.title),
    joined && organiser && el('section', { className: 'card', id: 'who' }, ...whoIsHere()),
    c.instead && el('p', { textContent: goesOnWithout(c) }),
    c.judges && el('section', { className: 'card' }, el('h2', { textContent: `${c.judges.length} judges` }),
      el('ul', {}, c.judges.map(j => el('li', { textContent: j.name === view.name ? `${j.name} (you)` : j.name }))),
      soft('If somebody here should not be, do not start. Tell the organiser.')),
    el('section', { className: 'card' }, el('h2', { textContent: 'The rules' }), el('ul', {}, explain(c).map(t => el('li', { textContent: t })))),
    ...guideCards(c),
    el('section', { className: 'card' }, el('h2', { textContent: `${c.entries.length} entries` }), el('ul', {}, c.entries.map(t => el('li', { textContent: t })))),
    (!joined || organiser) && button('← Change the contest', () => setUp(true)),
    joined && organiser ? bar(el('div', { id: 'go' }, ...startButton(c)))
      : bar(button(joined ? 'I agree. Start scoring' : 'Try it as a judge', () => score(c), { className: 'main' }))].filter(Boolean), true);
  offered = c;
}

// ── One judge's scoresheet ──────────────────────────────────────────────────
function score(c) {
  const a = { marks: Object.create(null), picks: [], out: [], notes: Object.create(null) }, per = c.scale?.per ?? 1, top = topMark(c) / per;
  const { bands } = guidance(c);
  let tried = false, scaleOpen = false;
  agreeing = false;
  const again = fresh => draw(screen, fresh);
  const mark = (e, i, name, n) => {
    const row = a.marks[e] ??= [], label = `${name ? `${name}, ` : ''}${e}`;
    return el('div', { role: 'group', ariaLabel: label }, name && el('p', { textContent: name }), c.guide?.lookFor?.[i] && soft(c.guide.lookFor[i]),
      per === 1 && top <= 10
        ? el('div', { className: 'choices' }, Array.from({ length: top + 1 }, (_, v) => choice(String(v), row[i] === String(v), () => { row[i] = String(v); again(); }, `m${n}-${i}-${v}`, meaning(c, v))))
        : el('div', { className: 'row' }, el('input', { type: 'text', inputMode: per === 1 ? 'numeric' : 'decimal', autocomplete: 'off', className: 'short', id: `m${n}-${i}`, value: row[i] ?? '', ariaLabel: label, oninput: x => { row[i] = x.target.value; $('lock').textContent = lockText(); if (bands.length) $(`says${n}-${i}`).textContent = meaning(c, row[i]); } }),
          el('span', { className: 'soft', textContent: `out of ${pointsText(top)}` })),
      bands.length > 0 && el('p', { id: `says${n}-${i}`, className: 'means', role: 'status', textContent: meaning(c, row[i]) }));
  };
  const pick = (e, n) => el('div', { className: 'choices' }, c.picks.map((_, p) => choice(placeName(p), a.picks[p] === e, () => {
    const had = a.picks[p] === e;
    a.picks = Array.from(c.picks, (_, q) => (a.picks[q] === e ? undefined : a.picks[q]));
    a.picks[p] = had ? undefined : e;
    again();
  }, `p${n}-${p}`)));
  const lockText = () => {
    const left = new Set(fillSheet(c, a).problems.map(p => p.at)).size;
    return left && !c.picks ? `${left} still to score` : 'Lock my scores';
  };
  function screen() {
    const { problems } = fillSheet(c, a), wrong = tried ? problems : [];
    return [heading(c.title), joined && news(), c.picks && card('picks', wrong, el('p', { textContent: explain(c)[0] })),
      bands.length > 0 && el('details', { className: 'card', open: scaleOpen, ontoggle: e => { scaleOpen = e.target.open; } }, el('summary', { textContent: 'What the scores mean' }), el('div', {}, meanings(bands))),
      ...c.entries.map((e, n) => {
        const out = a.out.includes(e);
        return card(e, wrong, el('h2', { textContent: e }),
          out ? el('p', { className: 'soft', textContent: 'You are sitting this one out.' }) : c.picks ? pick(e, n) : (c.criteria ?? [null]).map((k, i) => mark(e, i, k?.name, n)),
          c.sitOut && button(out ? 'Judge it after all' : 'I know this person', () => {
            a.out = out ? a.out.filter(x => x !== e) : [...a.out, e];
            a.picks = a.picks.map(x => (x === e ? undefined : x));
            again();
          }, { id: `out${n}`, style: 'margin-top:.7rem' }),
          c.notes && el('div', { style: 'margin-top:.7rem' }, el('label', { htmlFor: `note${n}`, className: 'small', textContent: 'Comment, if you like' }),
            el('textarea', { id: `note${n}`, rows: 2, maxLength: MAX_NOTE, value: a.notes[e] ?? '', oninput: x => { a.notes[e] = x.target.value; } })));
      }),
      button('← Back to the rules', () => agree(joined ? view.card : c)),
      bar(button(lockText(), () => {
        tried = true;
        if (fillSheet(c, a).problems.length) { again(); goToProblem(); } else sure();
      }, { className: 'main', id: 'lock' }))].filter(Boolean);
  }
  function sure() {
    const { scores, notes = {} } = fillSheet(c, a);
    const said = e => (scores[e] === SAT_OUT ? 'sitting out' : c.picks ? (a.picks.includes(e) ? placeName(a.picks.indexOf(e)) : 'not picked')
      : [scores[e]].flat().map((x, i) => `${c.criteria ? `${c.criteria[i].name} ` : ''}${pointsText(x / per)}`).join(', '));
    draw(() => [heading('Lock these scores?'), joined && news(),
      el('section', { className: 'card' }, el('ul', {}, c.entries.map(e => el('li', {}, el('b', { textContent: e }), `: ${said(e)}`, notes[e] && el('p', { className: 'soft small', textContent: notes[e] }))))),
      el('p', { textContent: 'Once locked, you cannot change them. Nobody sees them until every judge has locked.' }),
      button('← Change something', () => again(true)),
      el('p', { id: 'trouble', role: 'alert', className: 'wrongText' }),
      bar(button('Lock them', joined ? () => tellPhone({ cid: view.cid, answers: a }) : done, { className: 'main' }))], true);
  }
  const done = () => draw(() => [heading('This was practice'),
    el('section', { className: 'card' }, el('p', { className: 'good', textContent: 'The scoresheet is filled in correctly.' }), el('p', { textContent: 'Nothing was sent or saved.' })),
    bar(button('Back to setting up', () => setUp(true), { className: 'main' }))], true);
  again(true);
}

// ── Joined to a pretend phone ───────────────────────────────────────────────
/** Changed in place, never by redrawing a form somebody is filling in. */
const news = () => el('p', { id: 'news', role: 'status', textContent: goesOnWithout(view.card) });
let view = newView(organiser), offered = null, at = null, shared = null, sharedFrom = null, anotherOne = false;

function qrPicture(text) {
  const NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg'), path = document.createElementNS(NS, 'path'), rows = qr(text), n = rows.length + 8;
  for (const [k, v] of Object.entries({ viewBox: `0 0 ${n} ${n}`, 'shape-rendering': 'crispEdges', role: 'img', 'aria-label': 'Code for judges to scan', class: 'qr' })) svg.setAttribute(k, v);
  path.setAttribute('d', rows.flatMap((r, y) => r.flatMap((dark, x) => (dark ? [`M${x + 4} ${y + 4}h1v1h-1z`] : []))).join(''));
  svg.append(path);
  return svg;
}
/** On the organiser's phone: the code to scan, and who has joined. Drawn again as people arrive, so an open lid stays open. */
let codeOpen = false;
function whoIsHere() {
  return [el('h2', { textContent: 'Judges' }), view.code ? el('div', {}, el('p', { textContent: 'Ask each judge to scan this.' }), qrPicture(view.code),
    soft('Show it only to your judges: anybody who scans it can join.'),
    el('details', { open: codeOpen, ontoggle: e => { codeOpen = e.target.open; } }, el('summary', { textContent: 'Somebody cannot scan?' }),
      el('div', {}, soft('Send them this instead.'), el('textarea', { id: 'code', readOnly: true, rows: 4, value: view.code, ariaLabel: 'The code as text', onfocus: e => e.target.select() })))) : soft('Getting your code ready…'),
  el('div', { role: 'status', style: 'margin-top:.8rem' }, el('b', { textContent: view.joined.length ? `${view.joined.length} joined` : 'Nobody has joined yet' })),
  ...view.joined.map((name, i) => el('div', { className: 'row' }, el('span', { className: 'name', textContent: name }), button('✕', () => tellPhone({ takeOff: name }), { id: `off${i}`, ariaLabel: `Take ${name} off the list` })))];
}
function startButton(c) {
  const wait = notYet(view, c);
  return [wait && soft(wait),
    button('Start the contest', () => { anotherOne = false; tellPhone({ card: c }); }, { className: 'main', id: 'start', disabled: !!wait }),
    el('p', { id: 'trouble', role: 'alert', className: 'wrongText' })].filter(Boolean);
}
async function tellPhone(x) {
  const pressed = document.activeElement;
  if (pressed?.tagName === 'BUTTON') pressed.disabled = true;
  const ok = await fetch(`/phone/${PHONE}/press`, { method: 'POST', body: JSON.stringify(x) }).then(r => r.ok, () => false);
  if (ok) return;
  if (pressed) pressed.disabled = false;
  if ($('trouble')) $('trouble').textContent = 'That did not reach the phone. Try again.';
}

/** A judge's first screen: a name, and the organiser's code. */
const entry = { name: '', code: '' };
let byText = false;
function joinScreen() {
  entry.name ||= view.name ?? '';
  const go = pretend => {
    const name = tidyName(entry.name), why = nameProblem(name) ?? (!pretend && !readCode(entry.code) ? 'That is not a judging code. Check you have all of it.' : null);
    $('trouble').textContent = why ?? '';
    if (why) $(nameProblem(name) ? 'name' : 'code').focus();
    else tellPhone({ join: { name, ...(pretend ? { scan: true } : { code: entry.code }) } });
  };
  const camera = async () => {
    const why = nameProblem(tidyName(entry.name));
    $('trouble').textContent = why ?? '';
    if (why) { $('name').focus(); return; }
    const code = await scan('Point the camera at the organiser’s screen', joinCodeIn);
    if (!code || at !== 'join') return;
    entry.code = $('code').value = code;
    go(false);
  };
  return [heading('Join a contest'),
    el('section', { className: 'card' }, el('h2', {}, el('label', { htmlFor: 'name', textContent: 'Your name' })),
      el('input', { type: 'text', id: 'name', maxLength: MAX_NAME, autocomplete: 'name', value: entry.name, oninput: e => { entry.name = e.target.value; } }),
      soft('The other judges will see it. It may also be on the result.')),
    el('section', { className: 'card' }, el('h2', { textContent: 'Practising on one computer?' }), button('Pretend to scan', () => go(true), { id: 'scan' }), soft('Joins without a camera.')),
    el('section', { className: 'card' }, el('details', { open: byText, ontoggle: e => { byText = e.target.open; } }, el('summary', { textContent: 'Cannot scan?' }),
      el('div', {}, el('label', { htmlFor: 'code', textContent: 'Paste the code the organiser sent you' }),
        el('textarea', { id: 'code', rows: 4, value: entry.code, autocomplete: 'off', spellcheck: false, oninput: e => { entry.code = e.target.value; } }),
        button('Join with this code', () => go(false), { id: 'paste' })))),
    checkAnother(),
    bar(el('p', { id: 'trouble', role: 'alert', className: 'wrongText', textContent: view.joinProblem ?? '' }),
      button('Scan the organiser’s code', camera, { className: 'main', id: 'camera' }))];
}

/** Choices that need a second tap, under a lid that stays as it was. Drawn again as notes arrive. */
let lidOpen = false, sure = null;
function lidCard({ text, buttons }) {
  const b = buttons.find(x => x.text === sure);
  return el('section', { className: 'card' }, el('details', { open: lidOpen || !!b, ontoggle: e => { lidOpen = e.target.open; } }, el('summary', { textContent: 'Has a judge stopped?' }),
    el('div', {}, el('p', { textContent: b ? `${b.text}?` : text }), b && el('p', { textContent: b.sure }),
      b ? el('div', { className: 'choices' }, button('Yes, carry on', () => { sure = null; lidOpen = false; tellPhone({ cid: view.cid, ...b.press }); }, { id: 'sure' }), button('No, wait', () => { sure = null; place(); }, { id: 'notsure' }))
        : buttons.map((x, i) => button(x.text, () => { sure = x.text; place(); $('notsure')?.focus(); }, { id: `lid${i}`, style: 'margin-top:.7rem' })))));
}
function howItGoes() {
  const s = status(view), done = view.stage === 'result' && holds(view), per = view.card?.scale?.per ?? 1;
  const order = done ? winners(view) : [];
  return [heading(view.card?.title ?? (organiser ? 'Organiser' : view.name ?? 'Judging')),
    done && el('section', { className: 'card' }, el('ol', { className: 'places' }, ...order.map((e, i) => el('li', {},
      el('span', { className: 'soft', textContent: view.card.places ? placeName(i) : 'Winner' }), ' ', el('b', { textContent: view.card.entries[e] }),
      !view.card.sitOut && el('span', { className: 'soft small', textContent: ` ${pointsText(view.said.totals[e] / per)} points` })))),
      ...(shared ? tieNote(shared.statement, order).map(soft) : [])),
    el('section', { className: 'card' }, el('div', { role: 'status' }, el('h2', { className: s.kind === 'bad' ? 'wrongText' : s.kind === 'good' ? 'good' : '', textContent: s.head }),
      ...s.lines.map(t => el('p', { textContent: t }))),
      ...s.buttons.map((b, i) => button(b.text, () => tellPhone({ cid: view.cid, ...b.press }), { className: 'main', id: `do${i}`, style: 'margin-top:.7rem' })),
      el('p', { id: 'trouble', role: 'alert', className: 'wrongText' })),
    s.lid && lidCard(s.lid),
    done && view.link && el('p', {}, el('a', { href: view.link, target: '_blank', rel: 'noopener', textContent: 'Open the full result' })),
    organiser && (view.stage === 'result' || view.stage === 'stopped') && button('Set up another contest', () => { anotherOne = true; place(); }, { id: 'another' }),
  ].filter(Boolean);
}

/** Shows the right screen. Never redraws a form somebody is filling in. */
function place() {
  const want = organiser && (anotherOne || !view.cid) ? 'set up' : view.stage === 'new' ? 'join' : view.stage === 'scoring' ? `score ${view.sheet}` : 'status', fresh = want !== at;
  at = want;
  if (want === 'set up') {
    if (fresh) setUp(true);
    else if ($('who') && offered) {
      const id = document.activeElement?.id;
      $('who').replaceChildren(...whoIsHere());
      $('go').replaceChildren(...startButton(offered));
      $(id)?.focus();
    }
  } else if (want === 'join') {
    if (fresh) draw(joinScreen, true);
    else { $('trouble').textContent = view.joinProblem ?? ''; $('scan').disabled = $('paste').disabled = $('camera').disabled = false; }
  } else if (want === 'status') draw(howItGoes, fresh);
  else if (fresh || (agreeing && offered !== view.card)) agree(view.card);
  else if ($('news')) $('news').textContent = goesOnWithout(view.card);
  if (view.sheetProblem && $('trouble')) $('trouble').textContent = view.sheetProblem;
}
async function readResult() {
  const link = view.link;
  if (!link || link === sharedFrom) return;
  sharedFrom = link;
  const got = await readShared(await fromLink(location.origin + link));
  if (view.link === link && !got.problem) { shared = got; place(); }
}
if (joined) {
  let soon;
  new EventSource(`/phone/${PHONE}/events`).onmessage = m => {
    const was = view.cid;
    step(view, JSON.parse(m.data));
    if (view.cid !== was) { shared = sharedFrom = null; anotherOne = false; }
    clearTimeout(soon);
    soon = setTimeout(() => { place(); readResult(); }, 30);
  };
  place();
} else setUp();
