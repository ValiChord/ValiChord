/**
 * The room: switches pretend phones on, points cameras at the QR code, presses
 * buttons and reads screens. It carries no scores and no results.
 *
 *   node room.mjs <run folder> <game> [game ...]
 *
 * games: honest | wrong winner | swap a judge | two stories (organiser cheats)
 *        changes mind | two answers (a judge cheats) | phone dies (last only)
 *
 * Needs: HOLOCHAIN_BIN   folder with holochain and kitsune2-bootstrap-srv
 *        CLIENT_MODULES  a node_modules folder with @holochain/client
 *        COURIER_WASM    the built courier module
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url)), REPO = path.resolve(HERE, '../..'), DEMO = `${REPO}/demo`;
const { HOLOCHAIN_BIN: BIN, CLIENT_MODULES, COURIER_WASM } = process.env;
const [runArg, ...games] = process.argv.slice(2);
if (!BIN || !CLIENT_MODULES || !COURIER_WASM || !runArg || !games.length) {
  console.error('See the top of room.mjs for what to give it.');
  process.exit(2);
}
const RUN = path.resolve(runArg), JUDGES = 3;
if (fs.existsSync(RUN)) { console.error('That run folder already exists; use a new name.'); process.exit(2); }
fs.mkdirSync(RUN, { recursive: true });

const T0 = Date.now(), seen = [];
const ALL = JUDGES + 1, count = ev => seen.filter(e => e.ev === ev).length;
const bootLog = fs.openSync(`${RUN}/boot.log`, 'a');
const introducer = spawn(`${BIN}/kitsune2-bootstrap-srv.exe`, ['--listen', '127.0.0.1:9100'], { stdio: ['ignore', bootLog, bootLog], windowsHide: true });

const phones = Array.from({ length: JUDGES + 1 }, (_, i) => {
  const d = `${RUN}/p${i}`;
  fs.mkdirSync(d);
  for (const f of fs.readdirSync(DEMO).filter(f => /\.(mjs|yaml)$/.test(f))) fs.copyFileSync(`${DEMO}/${f}`, `${d}/${f}`);
  fs.symlinkSync(CLIENT_MODULES, `${d}/node_modules`, 'junction');
  fs.writeFileSync(`${d}/cc.yaml`, fs.readFileSync(`${d}/conductor-config-node.yaml`, 'utf8')
    .replaceAll('__BOOTSTRAP_URL__', 'http://127.0.0.1:9100').replaceAll('__ADMIN_PORT__', String(4600 + i)));
  const phone = spawn('node', [`${HERE}/phone.mjs`, i ? 'validator' : 'researcher', String(i), d, BIN, `${REPO}/valichord/workdir`, COURIER_WASM],
    { stdio: ['pipe', 'pipe', fs.openSync(`${d}/err.log`, 'a')], windowsHide: true });
  readline.createInterface({ input: phone.stdout }).on('line', line => {
    const e = JSON.parse(line); seen.push(e);
    const { at, who, ev, invite, cid, ...x } = e;
    console.log(((at - T0) / 1000).toFixed(1).padStart(6), who.padEnd(10), ev, Object.keys(x).length ? JSON.stringify(x) : '');
  });
  phone.stdin.on('error', () => {}); // a phone that died
  return phone;
});
const press = (i, x) => phones[i].stdin.write(`${JSON.stringify(x)}\n`);
let joining = true;
async function wait(f, ms) {
  for (const t = Date.now(); Date.now() - t < ms;) {
    const x = f(); if (x) return x;
    if (joining && count('FAULT')) return null;
    await new Promise(r => setTimeout(r, 50));
  }
  return null;
}
function end(code) {
  phones.forEach((_, i) => { try { press(i, { off: 1 }); } catch { /* already off */ } });
  setTimeout(() => { introducer.kill(); process.exit(code); }, 2000);
}

await wait(() => count('switched on') === ALL, 150000);
press(0, { scan: { seed: `phones-${crypto.randomUUID()}` } });
const qr = await wait(() => seen.find(e => e.ev === 'QR'), 150000);
for (let i = 1; qr && i <= JUDGES; i++) press(i, { scan: qr.invite });
if (!qr || !await wait(() => count('sees judge') >= JUDGES, 200000)) { console.log('NOT ALL JOINED'); end(1); }
else {
  joining = false;
  // What each game must end in. Anything else is a failure.
  const expected = {
    honest: s => s.results === ALL && s.quick === ALL && s.same && !s.caught && !s.refused && !s.missed.length,
    'wrong winner': s => s.results === ALL && s.quick === ALL && s.same && s.outcomes.every(o => o === 'FailedToReproduce'),
    'swap a judge': s => s.refused === JUDGES && s.results === 0 && s.quick === 0,
    'two stories': s => s.caught >= JUDGES && s.results === 0 && s.quick === 0,
    'changes mind': s => s.caught >= ALL - 1 && s.quick <= 1,
    'two answers': s => s.results === ALL && s.caught === 1,
    'phone dies': s => s.quick === 0 && s.incomplete >= JUDGES && s.missed.length > 0 && s.missed.every(n => n === 1)
      && s.waiting.length === JUDGES && s.waiting.every(w => w === 'Judge 3'),
  };
  let failed = 0;
  for (const game of games) {
    const cid = `c-${crypto.randomBytes(4).toString('hex')}`;
    phones.forEach((_, i) => press(i, { trick: game }));
    if (game === 'phone dies') press(JUDGES, { dies: 1 });
    press(0, { cid, start: ['Lemon', 'Carrot', 'Plum', 'Ginger'] });
    const of = ev => seen.filter(e => e.cid === cid && e.ev === ev);
    const settled = () => (game !== 'phone dies' && of('FAULT').length) || of('has the result').length === ALL || of('STOPPED').length
      || (game === 'two stories' && of('CAUGHT').length === ALL)
      || (of('quick result INCOMPLETE').length >= JUDGES && of('could not reach').length >= JUDGES);
    await wait(settled, 100000);
    await new Promise(r => setTimeout(r, 300));
    const start = of('announces')[0]?.at, last = ev => (start && of(ev).length === ALL ? ((of(ev).at(-1).at - start) / 1000).toFixed(1) : null);
    const files = phones.map((_, i) => { try { return fs.readFileSync(`${RUN}/p${i}/result-${cid}.json`, 'utf8'); } catch { return null; } }).filter(Boolean);
    const s = { quick: of('quick result').length, results: files.length, same: new Set(files).size === 1, caught: of('CAUGHT').length,
      refused: of('REFUSED').length, incomplete: of('quick result INCOMPLETE').length, waiting: of('waiting for').map(e => e.names.join('+')), missed: of('could not reach').map(e => e.n), outcomes: of('quick result').flatMap(e => e.outcomes) };
    const ok = expected[game]?.(s) && !(of('FAULT').length && !['two stories', 'phone dies'].includes(game));
    if (!ok) failed++;
    console.log(`=== ${ok ? 'PASS' : 'FAIL'} ${game}: ${JSON.stringify({ ...s, outcomes: undefined })} quick ${last('quick result') ?? '-'}s, record ${last('has the record') ?? '-'}s after the announcement`);
  }
  end(failed ? 1 : 0);
}
