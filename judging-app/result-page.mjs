/**
 * result-page.mjs: shows a judging result from a link or a file, checks it on the
 * reader's own device, and prints it.
 *
 * Everything shown is put in as text, never as HTML: a link can come from anybody.
 * The organiser can change the logo, colour, date and message. Not the check panel.
 */
import { SAT_OUT } from '../demo/contest-check.mjs';
import { qr } from './qr.mjs';
import { scan } from './scan.mjs';
import { fromLink, readShared, resultIn, toLink, toQrLink } from './share-link.mjs';
import { panel, placeName, pointsText, tieNote } from './result-words.mjs';

const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const PAGE = location.href.split('#')[0];
let shared = null, view = null, link = '';

function qrPicture(rows) {
  const NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg'), path = document.createElementNS(NS, 'path'), n = rows.length + 8;
  svg.setAttribute('viewBox', `0 0 ${n} ${n}`);
  svg.setAttribute('shape-rendering', 'crispEdges');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'QR code that opens this result');
  path.setAttribute('d', rows.flatMap((r, y) => r.flatMap((dark, x) => (dark ? [`M${x + 4} ${y + 4}h1v1h-1z`] : []))).join(''));
  svg.append(path);
  return el('div', { className: 'qr' }, svg, el('span', { className: 'small', textContent: 'Scan to check it yourself' }),
    el('span', { className: 'small paper', textContent: 'Paper can be faked, so do scan it.' }));
}

const table = (head, rows) => el('div', { className: 'scroll' }, el('table', {},
  el('thead', {}, el('tr', {}, ...head.map(h => el('th', { textContent: h, scope: 'col' })))),
  el('tbody', {}, ...rows.map(r => el('tr', {}, ...r.map(c => el('td', { textContent: c })))))));

function scoreTable({ list, opened }) {
  const { entries, criteria, scale } = list, one = v => (v === SAT_OUT ? 'sat out' : Array.isArray(v) ? v.map(one).join(' · ') : pointsText(v / (scale?.per ?? 1)));
  const notes = entries.flatMap(e => opened.filter(s => s.notes?.[e]).map(s => [e, s.judge, s.notes[e]]));
  const rows = entries.map(e => [e, ...opened.map(s => one(s.scores[e]))]);
  return [el('h2', { textContent: 'Every score' }),
    ...(criteria ? [el('p', { className: 'small soft', textContent: `In each box: ${criteria.map(c => `${c.name} (× ${c.weight})`).join(' · ')}. Multiply, then add them all up to get the points.` })] : []),
    ...(list.picks ? [el('p', { className: 'small soft', textContent: `Judges picked favourites, worth ${list.picks.join(', ')} points, best first.` })] : []),
    table(['', ...opened.map(s => s.judge)], rows),
    ...(notes.length ? [el('h2', { textContent: 'What the judges said' }), table(['Entry', 'Judge', 'Comment'], notes)] : [])];
}

async function show() {
  const box = $('result'), certs = $('certificates');
  box.replaceChildren(); certs.replaceChildren();
  $('tools').hidden = true;
  link = '';
  if (!shared) {
    box.append(el('h1', { textContent: 'Judging result' }), el('p', { textContent: location.hash ? 'This link is damaged or incomplete. Ask for it again, or open the saved file below.' : 'Scan a result’s code, open its link, or choose a saved file below.' }));
    $('openFile').open = true;
    return;
  }
  view = await readShared(shared);
  if (view.problem) {
    box.append(el('h1', { textContent: 'This result does not hold up' }), el('div', { className: 'check bad' }, el('div', {},
      el('strong', { textContent: 'Do not trust it' }), el('p', { textContent: `What went wrong: ${view.problem}.` }))));
    return;
  }
  const { statement: s, order, look, scores } = view, says = panel(view);
  document.title = s.title ?? 'Judging result';
  document.documentElement.style.setProperty('--accent', look.colour ?? '#2467ab');
  link = await toLink(PAGE, shared);
  // The code on paper is always the short form: no judges' names, no single scores.
  const rows = qr(await toQrLink(PAGE, shared));

  box.append(el('header', {}, ...(look.logo ? [el('img', { src: look.logo, alt: '' })] : []), el('div', {},
    el('h1', { textContent: s.title ?? 'Judging result' }), ...(look.date ? [el('p', { className: 'soft', textContent: look.date })] : []))));
  box.append(el('ol', { className: 'places' }, ...order.map((e, i) => el('li', { className: i ? '' : 'first' },
    el('span', { textContent: s.order ? placeName(i) : 'Winner' }), el('b', { textContent: s.entries[e] })))));
  for (const t of tieNote(s, order)) box.append(el('p', { className: 'soft', textContent: t }));
  if (look.message) box.append(el('p', { textContent: look.message }));
  const per = s.per ?? 1, ranked = s.entries.map((_, i) => i).sort((a, b) => s.totals[b] / (s.judgedBy?.[b] ?? 1) - s.totals[a] / (s.judgedBy?.[a] ?? 1) || a - b);
  box.append(el('h2', { textContent: 'Points' }), table(['Entry', ...(s.judgedBy ? ['Judges', 'Total', 'Average'] : ['Total'])],
    ranked.map(i => [s.entries[i], ...(s.judgedBy ? [s.judgedBy[i], pointsText(s.totals[i] / per), pointsText(s.totals[i] / per / s.judgedBy[i])] : [pointsText(s.totals[i] / per)])])));
  if (s.drop) box.append(el('p', { className: 'small soft', textContent: 'The highest and the lowest mark for each entry were left out of its points.' }));
  if (scores) box.append(...scoreTable(scores));
  box.append(el('div', { className: `check ${says.kind}` }, el('div', {}, el('strong', { textContent: says.head }), ...says.lines.map(t => el('p', { className: 'small', textContent: t }))),
    ...(rows ? [qrPicture(rows)] : [])));

  certs.append(...order.map((e, i) => el('section', { className: 'certificate' },
    ...(look.logo ? [el('img', { src: look.logo, alt: '' })] : []),
    el('p', { className: 'contest', textContent: s.title ?? 'Judging result' }), el('p', { className: 'place', textContent: s.order ? `${placeName(i)} place` : 'Winner' }),
    el('p', { className: 'who', textContent: s.entries[e] }), el('p', { textContent: look.date ?? '' }), ...(look.message ? [el('p', { textContent: look.message })] : []),
    el('footer', {}, el('p', { className: 'small', textContent: says.head }), ...(rows ? [qrPicture(rows)] : [])))));
  // No certificates from a result nobody's phone stands behind.
  $('printCertificates').hidden = says.kind === 'bad';
  $('tools').hidden = false;
}

const told = t => { $('told').textContent = t; };
function print(certificates) {
  document.body.classList.toggle('certificates', certificates);
  window.print();
}
window.addEventListener('afterprint', () => document.body.classList.remove('certificates'));
$('print').onclick = () => print(false);
$('printCertificates').onclick = () => print(true);
$('copy').onclick = async () => {
  try { await navigator.clipboard.writeText(link); told(shared.full ? 'Copied. This link shows the judges\' names and every score.' : 'Copied. This link shows no judges\' names and no single scores.'); }
  catch { told('This browser would not copy it. Copy the address at the top of the window instead.'); }
};
$('save').onclick = () => {
  const a = el('a', { href: URL.createObjectURL(new Blob([JSON.stringify(shared)], { type: 'application/json' })), download: 'judging-result.json' });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
};

async function change(part) {
  shared = { ...shared, look: { ...shared.look, ...part } };
  await show();
  // Keep the address in step, so copying it from the window works too.
  history.replaceState(null, '', link);
}
$('colour').onchange = e => change({ colour: e.target.value });
$('date').onchange = e => change({ date: e.target.value });
$('message').onchange = e => change({ message: e.target.value });
$('logo').onchange = e => {
  const f = e.target.files[0], r = new FileReader();
  if (!f) return;
  r.onload = async () => { await change({ logo: r.result }); told(view.look?.logo ? '' : 'That picture is too big. Use a PNG or JPEG under 200 KB.'); };
  r.readAsDataURL(f);
};
$('file').onchange = async e => {
  const f = e.target.files[0];
  if (!f) return;
  try { shared = f.size < 1000000 ? JSON.parse(await f.text()) : {}; } catch { shared = {}; }
  await opened();
};
$('scan').onclick = async () => {
  const got = await scan('Point the camera at the code on the result', resultIn);
  if (got) { shared = got; await opened(); }
};

async function start() {
  await show();
  const look = view?.look ?? {};
  $('colour').value = look.colour ?? '#2467ab';
  $('date').value = look.date ?? '';
  $('message').value = look.message ?? '';
}
/** The result now shown did not come from the address, so put the two in step. */
async function opened() {
  await start();
  history.replaceState(null, '', link || PAGE);
  scrollTo(0, 0);
}
async function open() { view = null; shared = await fromLink(location.href); await start(); }
window.addEventListener('hashchange', open);
open();

// Keep the page itself, never the result, so that it opens with no internet next time.
if (navigator.serviceWorker) {
  navigator.serviceWorker.register('./offline.mjs').then(() => navigator.serviceWorker.ready).then(() => { $('offline').hidden = false; }).catch(() => {});
}
