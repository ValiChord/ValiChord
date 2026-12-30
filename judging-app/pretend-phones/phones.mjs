/**
 * phones.mjs: switches pretend phones on and lets them join. Used by room.mjs
 * (which plays set games) and screens.mjs (where a person taps).
 *
 * Needs: HOLOCHAIN_BIN   folder with holochain and kitsune2-bootstrap-srv
 *        CLIENT_MODULES  a node_modules folder with @holochain/client
 *        COURIER_WASM    the built courier module
 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO = path.resolve(HERE, '../..');
const DEMO = `${REPO}/demo`, { HOLOCHAIN_BIN: BIN, CLIENT_MODULES, COURIER_WASM } = process.env;
export const ready = !!(BIN && CLIENT_MODULES && COURIER_WASM);

/** `screens`: a person fills in the scoresheets, so phones ask and wait. `heard(e, i)` is called with each event of phone i. */
export function switchOn(runArg, judges, { screens = false, heard = () => {} } = {}) {
  const RUN = path.resolve(runArg), T0 = Date.now(), seen = [], count = ev => seen.filter(e => e.ev === ev).length;
  if (fs.existsSync(RUN)) { console.error('That run folder already exists; use a new name.'); process.exit(2); }
  fs.mkdirSync(RUN, { recursive: true });
  const bootLog = fs.openSync(`${RUN}/boot.log`, 'a');
  const introducer = spawn(`${BIN}/kitsune2-bootstrap-srv.exe`, ['--listen', '127.0.0.1:9100'], { stdio: ['ignore', bootLog, bootLog], windowsHide: true });

  const phones = Array.from({ length: judges + 1 }, (_, i) => {
    const d = `${RUN}/p${i}`;
    fs.mkdirSync(d);
    for (const f of fs.readdirSync(DEMO).filter(f => /\.(mjs|yaml)$/.test(f))) fs.copyFileSync(`${DEMO}/${f}`, `${d}/${f}`);
    fs.symlinkSync(CLIENT_MODULES, `${d}/node_modules`, 'junction');
    fs.writeFileSync(`${d}/cc.yaml`, fs.readFileSync(`${d}/conductor-config-node.yaml`, 'utf8')
      // Holochain waits 60 seconds for a phone that has died before asking another. In a room of phones that is far too long.
      .replace(/^network:\r?$/m, 'network:\n  request_timeout_s: 15')
      .replaceAll('__BOOTSTRAP_URL__', 'http://127.0.0.1:9100').replaceAll('__ADMIN_PORT__', String(4600 + i)));
    const phone = spawn('node', [`${HERE}/phone.mjs`, i ? 'validator' : 'researcher', String(i), d, BIN, `${REPO}/valichord/workdir`, COURIER_WASM],
      { stdio: ['pipe', 'pipe', fs.openSync(`${d}/err.log`, 'a')], windowsHide: true, env: { ...process.env, SCREENS: screens ? '1' : '' } });
    readline.createInterface({ input: phone.stdout }).on('line', line => {
      const e = JSON.parse(line); seen.push(e);
      const { at, who, ev, code, cid, ...x } = e;
      console.log(((at - T0) / 1000).toFixed(1).padStart(6), who.padEnd(10), ev, Object.keys(x).length ? JSON.stringify(x) : '');
      heard(e, i);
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
  /** One PC plays every phone, so more than five judges need longer, and join one at a time. */
  const SLOW = judges > 5 ? 3 : 1, AT_ONCE = judges > 5 ? 1 : judges;
  /** The organiser's phone makes the group and shows its code. */
  async function openRoom() {
    await wait(() => count('switched on') === judges + 1, 150000 * SLOW);
    press(0, { open: 1 });
    const code = (await wait(() => seen.find(e => e.ev === 'QR'), 150000 * SLOW))?.code;
    if (!code) console.log('NO CODE');
    joining = !!code;
    return code;
  }
  /** Every judge scans the organiser's code. False if somebody could not join. */
  async function joinAll() {
    const code = await openRoom();
    for (let i = 1; code && i <= judges; i++) {
      press(i, { join: { code, name: `Judge ${i}` } });
      if (i % AT_ONCE === 0 && i < judges && !await wait(() => count('sees judge') >= i, 200000)) break;
    }
    const all = !!code && !!await wait(() => count('sees judge') >= judges, 200000);
    if (!all) console.log('NOT ALL JOINED');
    joining = false;
    return all;
  }
  function end(code) {
    phones.forEach((_, i) => { try { press(i, { off: 1 }); } catch { /* already off */ } });
    setTimeout(() => { introducer.kill(); process.exit(code); }, 2000);
  }
  return { RUN, SLOW, phones, seen, press, wait, openRoom, joinAll, end };
}
