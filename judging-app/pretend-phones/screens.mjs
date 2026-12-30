/**
 * Puts the app's screens on pretend phones, so a person can play a whole
 * contest by tapping. Everything stays on this PC.
 *
 *   node screens.mjs <new run folder>      then open http://127.0.0.1:8093/
 *
 * JUDGES=5 changes the number of judges (default 3). Settings: see phones.mjs.
 * TRICK="seals and stops, finish" makes somebody misbehave: any game at the top of room.mjs.
 * Each screen gets only its own phone's events and can press only its own buttons.
 *
 * Every phone has its own address, phone1.localhost and so on. Browsers allow six
 * open connections to one address, and each screen holds one for its events, so
 * sharing an address froze the page with five judges, or when opened twice.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { REPO, ready, switchOn } from './phones.mjs';

const PORT = 8093, JUDGES = Number(process.env.JUDGES ?? 3), PHONES = Array.from({ length: JUDGES + 1 }, (_, i) => `phone${i}.localhost:${PORT}`), HOSTS = [`127.0.0.1:${PORT}`, `localhost:${PORT}`, ...PHONES];
if (!ready || !process.argv[2]) { console.error('See the top of screens.mjs for what to give it.'); process.exit(2); }

let code = null;
const events = Array.from({ length: JUDGES + 1 }, () => []), watching = events.map(() => new Set());
const send = (res, n, e) => res.write(`id: ${n}\ndata: ${JSON.stringify(e)}\n\n`);
const { RUN, press, openRoom, end } = switchOn(process.argv[2], JUDGES, { screens: true, heard(e, i) {
  if (e.ev === 'QR') code = e.code;
  // The result travels to the screen as the link people would share.
  if (e.ev === 'signed' && e.n) try { e = { ...e, link: `/judging-app/result.html${fs.readFileSync(`${RUN}/p${i}/link-${e.cid}.txt`, 'utf8').replace(/^[^#]*/, '')}` }; } catch { /* no link yet */ }
  const n = events[i].push(e) - 1;
  for (const res of watching[i]) send(res, n, e);
} });

/**
 * What a screen may ask of its phone. The organiser's phone starts, finishes, takes names off and carries on without a judge; a judge's joins,
 * hands in scores and taps. `scan` is the pretend camera: this program reads the code off the organiser's screen.
 */
const joins = ({ join: j }) => ({ join: { code: j.scan ? code : String(j.code), name: String(j.name) } });
const allowed = (i, x) => (i === 0 ? (typeof x.takeOff === 'string' ? { takeOff: x.takeOff } : x.card && typeof x.card === 'object' ? { cid: `c-${crypto.randomBytes(4).toString('hex')}`, card: x.card } : Array.isArray(x.leaveOut) && x.cid ? { cid: x.cid, leaveOut: x.leaveOut } : x.finishNow && x.cid ? { cid: x.cid, finishNow: 1 } : null)
  : x.join && typeof x.join === 'object' && (code || !x.join.scan) ? joins(x) : x.again ? { again: 1 } : x.answers && typeof x.answers === 'object' && x.cid ? { cid: x.cid, answers: x.answers } : x.tap && x.cid ? { cid: x.cid, tap: 1 } : null);

const wall = () => `<!DOCTYPE html><html lang="en"><meta charset="UTF-8"><title>Pretend phones</title>
<style>body{margin:0;background:#39404d;color:#fff;font:16px Verdana,sans-serif}div{display:flex;gap:16px;padding:16px;overflow-x:auto}
figure{margin:0;flex:none}figcaption{padding:0 0 8px;text-align:center}iframe{width:375px;height:calc(100vh - 90px);min-height:480px;border:0;border-radius:18px;background:#eef1f5}</style>
<div>${events.map((_, i) => `<figure><figcaption>${i ? `Judge ${i}` : 'Organiser'}</figcaption><iframe allow="camera" title="${i ? `Judge ${i}` : 'Organiser'}" src="http://${PHONES[i]}/judging-app/app/?phone=${i}"></iframe></figure>`).join('')}</div>`;
const TYPES = { '.mjs': 'text/javascript', '.html': 'text/html' };

http.createServer((req, res) => {
  const no = (code, text) => { res.writeHead(code, { 'Content-Type': 'text/plain' }); res.end(text); };
  // Other websites open in the same browser must not be able to reach the phones, nor one phone's screen another phone.
  if (!HOSTS.includes(req.headers.host) || (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`)) return no(403, 'not from here');
  const url = new URL(req.url, `http://${HOSTS[0]}`), [, i, what] = url.pathname.match(/^\/phone\/(\d{1,2})\/(events|press)$/) ?? [];
  if (what && (!events[i] || (PHONES.includes(req.headers.host) && req.headers.host !== PHONES[i]))) return no(404, 'no such phone');
  if (what === 'events' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    const from = Number(req.headers['last-event-id'] ?? -1) + 1;
    events[i].forEach((e, n) => { if (n >= from) send(res, n, e); });
    watching[i].add(res);
    return req.on('close', () => watching[i].delete(res));
  }
  if (what === 'press' && req.method === 'POST') {
    let body = '';
    req.setEncoding('utf8').on('data', d => { body += d; if (body.length > 200000) req.destroy(); });
    return req.on('end', () => {
      let x; try { x = allowed(Number(i), JSON.parse(body) ?? {}); } catch { x = null; }
      if (!x) return no(400, 'not a button on this phone');
      press(Number(i), x);
      no(200, 'ok');
    });
  }
  if (req.method !== 'GET') return no(405, 'no');
  if (url.pathname === '/') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end(wall()); }
  // Only the app's own page files. Settings and keys elsewhere in the repository are never served.
  const name = url.pathname.endsWith('/') ? `${url.pathname}index.html` : url.pathname, file = path.join(REPO, name);
  // The result page's offline copy would feed old files to these screens, so it is not offered here.
  if (name === '/judging-app/offline.mjs' || !/^\/(judging-app\/(app\/)?[\w-]+\.(mjs|html)|demo\/contest-check\.mjs)$/.test(name) || !fs.existsSync(file)) return no(404, 'not found');
  res.writeHead(200, { 'Content-Type': `${TYPES[path.extname(name)]}; charset=utf-8`, 'Cache-Control': 'no-store' });
  res.end(fs.readFileSync(file));
}).listen(PORT, '127.0.0.1', () => console.log(`screens at http://${HOSTS[0]}/`));

process.on('SIGINT', () => end(0));
if (!await openRoom()) end(1);
else if (process.env.TRICK) events.forEach((_, i) => press(i, { trick: process.env.TRICK }));
