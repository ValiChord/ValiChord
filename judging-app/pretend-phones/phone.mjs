/**
 * One pretend phone. It talks only to its own Holochain.
 * stdin is its camera and buttons, stdout is its screen (one JSON line each).
 * Started by room.mjs.
 */
import fs from 'node:fs';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import * as K from '../../demo/contest-check.mjs';
import * as N from '../contest-notes.mjs';

const [role, index, dir, BIN, HAPPS, COURIER] = process.argv.slice(2);
const i = Number(index), ADMIN = 4600 + i, APP = 4700 + i, ENGINE = `http://127.0.0.1:${3100 + i}`;
const me = role === 'researcher' ? 'Organiser' : `Judge ${i}`;
const DISCIPLINE = { type: 'Other', content: 'Judging contest' };

const lib = p => import(pathToFileURL(`${dir}/node_modules/${p}`));
const C = await lib('@holochain/client/lib/index.js');
const { decode } = await lib('@msgpack/msgpack/dist.esm/index.mjs')
  .catch(() => lib('@msgpack/msgpack/dist.es5+esm/index.mjs'));

const say = (ev, x = {}) => console.log(JSON.stringify({ at: Date.now(), who: me, ev, ...x }));
const nap = ms => new Promise(r => setTimeout(r, ms));
const keyText = C.encodeHashToBase64, keyBytes = C.decodeHashFromBase64;

// ── Programs this phone runs ────────────────────────────────────────────────
const children = [];
function run(cmd, args, env, log) {
  const f = fs.openSync(`${dir}/${log}`, 'a');
  const k = spawn(cmd, args, { cwd: dir, windowsHide: true, stdio: ['pipe', f, f], env: { ...process.env, ...env } });
  children.push(k);
  return k;
}
function switchOff() {
  for (const k of children.reverse()) try { k.kill(); } catch { /* already gone */ }
  setTimeout(() => process.exit(0), 800);
}
const setUpNode = (seed, as, log) => new Promise((ok, no) => run('node', [`${dir}/node-setup.mjs`],
  { ADMIN_PORT: ADMIN, APP_PORT: APP, ROLE: as, NETWORK_SEED: seed, MINIMUM_VALIDATORS: 2, HAPP_PATH: `${HAPPS}/${role}.happ` }, log)
  .on('exit', c => (c ? no(new Error('setup failed')) : ok())));

// ── Waiting, calling, telling ───────────────────────────────────────────────
let ws, myKey, wake = () => {};
/** Re-checks `f` whenever a note arrives, and every `step` ms. */
async function until(f, ms = 60000, step = 100) {
  for (const t = Date.now(); ;) {
    const x = await f();
    if (x) return x;
    if (Date.now() - t > ms) return null;
    await Promise.race([nap(step), new Promise(r => { wake = r; })]);
  }
}
async function need(f, what, ms, step) {
  const x = await until(f, ms, step);
  if (!x) throw new Error(`gave up waiting for ${what}`);
  return x;
}
const call = (zome_name, fn_name, payload, role_name = 'attestation') => ws.callZome({ role_name, zome_name, fn_name, payload });
const quiet = (...a) => call(...a).catch(() => null);
async function engine(path, body) {
  const r = await fetch(ENGINE + path, { method: 'POST', body: JSON.stringify(body) });
  const o = await r.json();
  if (!r.ok) throw new Error(`${path}: ${o.error}`);
  return o;
}
/**
 * Sends a note straight to each phone, retrying those that did not answer.
 * Never wait for this to finish in a contest: move on when the notes you need
 * come in, or a dead phone stops everyone. One call per phone: in a shared call, one dead phone holds up everyone's
 * receipts for a minute.
 */
async function tell(to, m) {
  const text = JSON.stringify(m), stop = Date.now() + 30000;
  const one = async k => {
    for (;;) {
      const got = await call('courier', 'tell', { to: [keyBytes(k)], text }).catch(() => [false]);
      if (got[0]) return true;
      if (Date.now() > stop) return false;
      await nap(300);
    }
  };
  const got = await Promise.all(to.filter(k => k !== myKey).map(one));
  const missed = got.filter(x => !x).length;
  if (missed) say('could not reach', { cid: m.cid, n: missed, note: m.t });
}

// ── Joining ─────────────────────────────────────────────────────────────────
const roster = [];
async function join({ seed, organiser }) {
  const t = Date.now();
  await setUpNode(seed, role, 'setup.log');
  run('node', [`${dir}/${role}-node.mjs`], { ADMIN_PORT: ADMIN, APP_PORT: APP, NODE_API_PORT: 3100 + i, ROLE: role }, 'api.log');
  const cfg = JSON.parse(fs.readFileSync(`${dir}/app-config.json`));
  const admin = await C.AdminWebsocket.connect({ url: new URL(`ws://localhost:${ADMIN}`), wsClientOptions: { origin: 'p' }, defaultTimeout: 60000 });
  const app = (await admin.listApps({})).find(a => a.installed_app_id === cfg.appId);
  myKey = keyText(app.agent_pub_key);
  await admin.updateCoordinators({ cell_id: app.cell_info.attestation[0].value.cell_id, source: { type: 'bundle', value: {
    manifest: { zomes: [{ name: 'courier', path: 'c.wasm', dependencies: [{ name: 'attestation_integrity' }] }] },
    resources: { 'c.wasm': new Uint8Array(fs.readFileSync(COURIER)) } } } });
  for (const cells of Object.values(app.cell_info)) for (const c of cells) await admin.authorizeSigningCredentials(c.value.cell_id);
  ws = await C.AppWebsocket.connect({ url: new URL(`ws://localhost:${APP}`), token: new Uint8Array(cfg.token), wsClientOptions: { origin: 'p' }, defaultTimeout: 60000 });
  ws.on('signal', s => {
    const p = s.value?.payload ?? s.payload;
    if (!p?.from || typeof p.text !== 'string') return;
    let m; try { m = JSON.parse(p.text); } catch { return; }
    heard(keyText(p.from), m);
  });
  await call('courier', 'open_courier', null);
  await call('courier', 'open_courier', null); // must be safe to repeat
  await until(() => fetch(`${ENGINE}/health`).then(r => r.ok).catch(() => false));
  say('app ready', { secs: (Date.now() - t) / 1000 });
  if (role === 'researcher') {
    const tooLong = await call('courier', 'tell', { to: [], text: 'x'.repeat(70000) }).then(() => false, () => true);
    say(tooLong ? 'refuses an oversized note' : 'FAULT', tooLong ? {} : { e: 'accepted an oversized note' });
    say('QR', { invite: { seed, organiser: myKey } });
  } else {
    await tell([organiser], { t: 'hello', name: me });
    say('joined', { secs: (Date.now() - t) / 1000 });
  }
}

const contests = new Map(), heardAt = {}, waitingSince = {};
/** Is this judge's phone still sending notes, or not silent for long enough yet? */
const alive = cid => N.stillThere(heardAt[cid] ?? {}, waitingSince[cid] ?? Date.now(), Date.now());
const contest = cid => contests.get(cid) ?? contests.set(cid, N.newContest()).get(cid);
function heard(from, m) {
  if (m?.t === 'hello') {
    if (role === 'researcher' && !roster.some(j => j.key === from)) {
      roster.push({ name: m.name, key: from });
      say('sees judge', { name: m.name, n: roster.length });
    }
  } else if (typeof m?.cid === 'string') {
    const g = contest(m.cid), isNew = m.t === 'roster' && !g.card;
    N.hear(g, from, m);
    if (m.t === 'pass on' && !goesQuiet(g)) passOn(m.cid, g);
    (heardAt[m.cid] ??= {})[from] = Date.now();
    if (isNew && role !== 'researcher') {
      const stop = watchForSilence(m.cid, g);
      judge(m.cid, g).catch(e => say('FAULT', { cid: m.cid, e: e.message })).finally(stop);
    }
  }
  wake();
}

// ── A contest ───────────────────────────────────────────────────────────────
let trick = 'honest', dies = false, muted = false;
/** Games where somebody goes quiet: do not sit out the full waits. */
const patience = ms => (/finish|late|tap/.test(trick) ? Math.min(ms, 40000) : /quiet|vanish|wrong piece|dies/.test(trick) ? Math.min(ms, 9000) : ms);
/** Is this phone the one that goes quiet in this game? The last judge, or the last two. */
const goesQuiet = g => /quiet|vanish|wrong piece/.test(trick)
  && g.card.judges.slice(/^two go quiet/.test(trick) ? -2 : -1).some(j => j.key === myKey);
/** Shares every sheet this phone holds, once. Done when this phone gives up on a sheet, or hears that another has. */
const shared = new Set();
function passOn(cid, g) {
  if (shared.has(cid) || !g.card) return;
  shared.add(cid);
  for (const m of N.passOnNotes(g)) tell([...g.card.judges.map(j => j.key), g.organiser], m);
}
/** Waits for every sheet, opening the locked copy of any that is missing. Returns who is to blame if one stays shut. */
async function allSheets(cid, g, ms) {
  let blamed = [];
  const every = async () => { blamed = await N.rebuildSheets(g); return g.card.judges.every(j => g.sheets[j.key]); };
  await until(async () => await every() || g.said?.unopened, ms);
  if (await every()) return true;
  // Before giving up on a sheet, ask everybody for any copy they hold.
  passOn(cid, g);
  if (await until(every, 4000)) return true;
  if (N.announceWithout(g)) { say('already decided', { cid, blamed, shut: g.card.judges.filter(j => !g.sheets[j.key]).map(j => j.name) }); return true; }
  say('NO RESULT', { cid, blamed, shut: g.card.judges.filter(j => !g.sheets[j.key]).map(j => j.name) });
  return false;
}
const extOf = hex => C.hashFrom32AndType(Buffer.from(hex, 'hex'), C.HoloHashType.External);
const sheetsOf = g => g.card.judges.map(j => g.sheets[j.key]).filter(Boolean);
const isOpen = async ext => JSON.stringify(await quiet('attestation_coordinator', 'get_current_phase', ext))?.includes('RevealOpen');
const outcomeName = o => o?.type ?? (typeof o === 'string' ? o : Object.keys(o ?? {})[0]);

/** Names anyone this phone has been waiting for more than a few seconds, and offers the tap to finish. Returns a stop button. */
function watchForSilence(cid, g) {
  let last = null, since = Date.now(), shown = false, offered = '', beat = 0;
  const timer = setInterval(() => {
    const w = N.waitingFor(g), now = JSON.stringify(w);
    if (now !== last) { last = now; since = waitingSince[cid] = Date.now(); shown = false; }
    if (w && !shown && Date.now() - since > 5000) { shown = true; say('waiting for', { cid, ...w }); }
    // The others are waiting for me: let them know this phone is alive.
    if (w?.names.includes(me) && !muted && Date.now() - beat > 3000) {
      beat = Date.now();
      tell([...g.card.judges.map(j => j.key), g.organiser], { t: 'here', cid });
    }
    const offer = N.canFinishWithout(g, myKey, alive(cid));
    if (offer && offered !== String(offer.without)) { offered = String(offer.without); say('button', { cid, finishWithout: offer.names }); }
  }, 500);
  return () => clearInterval(timer);
}

/** The judge taps "finish without them". */
function tapFinish(cid) {
  const g = contest(cid), note = N.finishNote(g, myKey, alive(cid));
  if (!note) return;
  N.hear(g, myKey, note);
  tell([...g.card.judges.map(j => j.key), g.organiser], note);
  say('taps finish', { cid, stillToTap: N.stillToTap(g, myKey) });
  wake();
}

/** Keeps the quick result on screen up to date for three minutes: a tap or a late check can change it. */
async function showQuick(cid, g) {
  const t = Date.now(), lateShown = new Set();
  for (let shown = ''; Date.now() - t < 180000; await nap(shown ? 250 : 50)) {
    const { state, why, late = [], ...now } = await N.quickResult(g, cid);
    if (state === 'caught') { say('CAUGHT', { cid, why }); return; }
    if (state === 'waiting') {
      if (shown || Date.now() - t < patience(60000)) continue;
      say('quick result INCOMPLETE', { cid, ...now });
      return;
    }
    const text = JSON.stringify(now);
    if (text !== shown) { say(shown ? 'quick result changed' : 'quick result', { cid, ...now }); shown = text; }
    for (const l of late) if (!lateShown.has(l.name)) { lateShown.add(l.name); say('late check', { cid, ...l }); }
  }
}

const recordOf = async ext => {
  const r = await quiet('governance_coordinator', 'get_harmony_record', ext, 'governance');
  return r?.entry?.Present ? decode(r.entry.Present.entry) : null;
};

/** Checks the quick answers against the permanent record, and saves the file. */
async function finish(cid, g, { ext, list, keys }, record) {
  say('has the record', { cid, outcome: outcomeName(record.outcome), checkers: record.participating_validators.length, asked: record.validators_requested });
  const recorded = await need(async () => {
    const all = (await quiet('attestation_coordinator', 'get_attestations_for_request', ext)) ?? [];
    const by = {};
    for (const r of all) {
      const e = r?.entry?.Present;
      if (e) by[keyText(r.signed_action.hashed.content.header.author)] = outcomeName(decode(e.entry).outcome);
    }
    return Object.keys(by).length >= keys.length ? by : null;
  }, 'every recorded answer', 30000);
  const wrong = N.differsFromRecord(g, recorded, keys);
  if (wrong.length) say('CAUGHT', { cid, why: `the record differs from what this phone was told by ${wrong.join(', ')}` });
  fs.writeFileSync(`${dir}/result-${cid}.json`, JSON.stringify({ contest: cid, list, opened: sheetsOf(g), announced: g.said,
    record: { outcome: outcomeName(record.outcome), answers: g.card.judges.map(j => recorded[j.key]) } }));
  say('has the result', { cid, matches: !wrong.length });
}

/**
 * The permanent record, at the network's own pace, for judges and organiser.
 *
 * The first round needs every judge. If the judges agree to finish without
 * somebody, everyone moves to a smaller round, and again if another phone goes
 * quiet. A record from any round will do, the fullest first.
 *   metrics: the organiser's result; absent on a judge's phone
 */
async function saveRecord(cid, g, metrics, ms) {
  const rounds = [], left = () => N.finishedWithout(g).length;
  const anyRecord = async () => {
    for (const r of rounds) { const record = await recordOf(r.ext); if (record) return { r, record }; }
    return null;
  };
  for (;;) {
    const n = left(), keys = N.checkers(g), list = n ? await N.secondList(g) : g.list;
    const hash = await K.fingerprint(list), ext = extOf(hash), external_hash_b64 = keyText(ext);
    rounds.push({ ext, list, keys });
    if (n) say('smaller round', { cid, checkers: list.second.checkers, missing: list.second.missing });
    /** Waits for f. False if the judges have moved on to a smaller round meanwhile. */
    const reach = async (f, what) => (await need(async () => ((await f()) ? 'yes' : left() !== n && 'moved'), what, ms)) === 'yes';
    // The last seal opens the round, but only if its phone can already see the
    // others. Seals written together can miss each other, and nobody may seal
    // twice. So every judge who has sealed keeps looking: about once a second when
    // everyone says they have sealed, less often in case a note was lost.
    let looked = 0;
    const openRound = async () => {
      if (await isOpen(ext)) return true;
      if (Date.now() - looked < (N.allSaved(g, keys, n, 'sealed') ? 1000 : 4000)) return false;
      const opened = await quiet('attestation_coordinator', 'open_reveal_if_sealed', ext);
      looked = Date.now();
      return opened === true;
    };
    const count = async fn => (await quiet('attestation_coordinator', fn, ext))?.length ?? 0;

    const part = async () => {
      if (metrics) {
        if (n) {
          await engine('/submit-request', { data_hash_hex: hash, discipline: DISCIPLINE, num_validators_required: keys.length });
          await engine('/lock-result', { data_hash_hex: hash, metrics });
        }
        if (await reach(() => isOpen(ext), 'the opening')) await engine('/reveal', { external_hash_b64, metrics });
        return;
      }
      if (!keys.includes(myKey)) return; // left out: only reads the record
      const others = [...g.card.judges.map(j => j.key), g.organiser];
      const done = step => { const m = { t: 'saved', cid, round: n, step }; N.hear(g, myKey, m); tell(others, m); };
      if (!await reach(() => quiet('attestation_coordinator', 'get_validation_request_for_data_hash', ext), 'the organiser to start the round')) return;
      await engine('/commit', { external_hash_b64, discipline: DISCIPLINE, contest: { list, opened: sheetsOf(g), announced: g.said } });
      done('sealed');
      if (/^saves and stops/.test(trick) && myKey === g.card.judges.at(-1).key) return 'stop';
      if (!await reach(openRound, 'the opening')) return;
      await engine('/reveal', { external_hash_b64 });
      done('opened');
      if (trick === 'stops before saving' && myKey === keys[0]) return 'stop';
      if (!await reach(async () => await count('get_attestations_for_request') >= keys.length, 'all recorded answers')) return;
      // The first judge writes the record. The next takes over if it does not appear.
      if (!await until(anyRecord, keys.indexOf(myKey) * 8000)) await engine('/create-harmony-record', { external_hash_b64 });
    };
    if (await part() === 'stop') { say('goes quiet', { cid }); return; }
    const got = await need(async () => (await anyRecord()) || (left() !== n && 'moved'), 'the record', 90000);
    if (got !== 'moved') { await finish(cid, g, got.r, got.record); return; }
  }
}

/** A cheating judge: seals and opens a false answer to the last phone, the true one to the rest. */
async function twoFaced(cid, g, others) {
  const victim = g.card.judges.at(-1).key;
  const lie = await N.sealAnswer(g, cid, myKey, 'UnableToAssess');
  return (truth, part) => {
    tell(others.filter(k => k !== victim), truth);
    tell([victim], lie[part]);
  };
}

async function organise(cid, entries) {
  const g = contest(cid);
  g.organiser = myKey;
  g.card = { cid, entries, judges: [...roster].sort((a, b) => (a.name < b.name ? -1 : 1)) };
  const keys = g.card.judges.map(j => j.key), problem = N.cardProblem(g.card);
  if (problem) { say('REFUSED', { cid, why: problem }); return; }
  say('starts contest', { cid, trick });
  const stop = watchForSilence(cid, g);
  setTimeout(stop, 120000);
  tell(keys, { t: 'roster', cid, card: g.card });
  const held = await need(() => N.holdingNote(g, myKey), 'locks');
  if (held.bad) { say('REFUSED', { cid, why: `bad key piece from ${held.bad.join(', ')}` }); return; }
  N.hear(g, myKey, held.note);
  tell(keys, held.note);
  await need(() => N.allHolding(g), 'everyone to hold their pieces');

  const locks = Object.fromEntries(g.card.judges.map(j => [j.name, g.locks[j.key].f]));
  if (trick === 'swap a judge') {
    const name = g.card.judges[1].name;
    locks[name] = await K.fingerprint({ judge: name, scores: Object.fromEntries(entries.map(e => [e, 1])), secret: K.newSecret() });
  }
  g.list = { contest: cid, entries, locks };
  const hash = await K.fingerprint(g.list), ext = extOf(hash);
  await engine('/submit-request', { data_hash_hex: hash, discipline: DISCIPLINE, num_validators_required: keys.length });
  tell(keys, { t: 'list', cid, list: g.list });
  const handIn = { t: 'pieces', cid, pieces: N.piecesToHandIn(g, myKey) };
  N.hear(g, myKey, handIn);
  tell(keys, handIn);
  if (!await allSheets(cid, g, trick === 'swap a judge' ? 8000 : patience(30000))) {
    say('STOPPED', { cid, opened: Object.keys(g.sheets).length });
    return;
  }
  if (trick === 'hides a sheet') delete g.sheets[keys.at(-1)];
  const totals = K.totals(sheetsOf(g), entries);
  const truth = N.announceWithout(g) ?? { totals, winner: K.leaders(totals)[0] }, lie = { totals, winner: totals.indexOf(Math.min(...totals)) };
  g.said = trick === 'wrong winner' ? lie : truth;
  const metrics = totals.map((t, j) => ({ metric_name: `entry ${j + 1} total`, produced_value: String(t), expected_value: String(t), within_tolerance: true }));
  await engine('/lock-result', { data_hash_hex: hash, metrics });
  say('announces', { cid });
  const last = trick === 'two stories' ? keys.at(-1) : null;
  tell(keys.filter(k => k !== last), { t: 'announce', cid, said: g.said });
  if (last) tell([last], { t: 'announce', cid, said: lie });
  showQuick(cid, g);
  await saveRecord(cid, g, metrics, trick === 'two stories' ? 10000 : patience(120000));
  stop();
}

async function judge(cid, g) {
  const mine = g.card.judges.find(j => j.key === myKey), keys = g.card.judges.map(j => j.key), others = [...keys, g.organiser];
  if (mine?.name !== me) { say('REFUSED', { cid, why: 'I am not on the list of judges' }); return; }
  const problem = N.cardProblem(g.card);
  if (problem) { say('REFUSED', { cid, why: problem }); return; }
  const card = await K.fingerprint(g.card);
  const clear = /decided|hides/.test(trick); // everybody loves the first entry
  const sheet = { judge: me, scores: Object.fromEntries(g.card.entries.map((e, j) => [e, clear ? (j ? 1 : 10) : (i * 3 + j * 2 + cid.length) % 6 + 4])), secret: K.newSecret() };
  const { note, pieces } = await N.lockSheet(g, myKey, sheet);
  N.hear(g, myKey, note);
  for (const [k, piece] of Object.entries(pieces)) tell([k], { ...note, piece });
  // Scores are locked only once everybody holds their piece of everybody's key.
  const held = await need(() => N.holdingNote(g, myKey), 'everyone to lock');
  if (held.bad) { say('REFUSED', { cid, why: `bad key piece from ${held.bad.join(', ')}` }); return; }
  N.hear(g, myKey, held.note);
  tell(others, held.note);
  await need(() => N.allHolding(g), 'everyone to hold their pieces');
  if (!N.sawSameLocks(g)) { say('REFUSED', { cid, why: 'somebody sent phones different locks' }); return; }
  say('locked', { cid });
  await need(() => g.list, 'the locked list');

  // Before opening: same judges for everyone, the list holds the very locks each
  // judge sent ME, and the network already holds that list's fingerprint.
  const same = keys.every(k => g.locks[k].card === card);
  const exact = g.card.judges.every(j => g.list.locks[j.name] === g.locks[j.key].f) && Object.keys(g.list.locks).length === keys.length;
  if (!same || !exact) { say('REFUSED', { cid, why: 'the organiser changed the list' }); return; }
  const hash = await K.fingerprint(g.list), ext = extOf(hash);
  await need(() => quiet('attestation_coordinator', 'get_validation_request_for_data_hash', ext), 'the list on the shared record');
  if (trick === 'peek and vanish' && goesQuiet(g)) await need(() => keys.every(k => k === myKey || g.sheets[k]), 'the others to open');
  if (dies && trick === 'dies locked') { say('phone dies', { cid }); switchOff(); return; }
  if (goesQuiet(g)) { say('goes quiet', { cid }); return; }
  const handIn = N.piecesToHandIn(g, myKey);
  if (/^wrong piece/.test(trick) && myKey === keys[0]) handIn[keys.at(-1)] = 'ab'.repeat(32);
  const open = { t: 'sheet', cid, sheet, pieces: handIn };
  N.hear(g, myKey, open);
  const delivered = tell(others, open);
  if (dies) { await delivered; say('phone dies', { cid }); switchOff(); return; }
  if (!await allSheets(cid, g, patience(60000))) return;
  await need(() => g.said, 'the announcement');

  // My own check, then the quick exchange: seal, hold every seal, only then open.
  const said = { list: g.list, opened: sheetsOf(g), announced: g.said };
  let { outcome } = await K.checkContest(said, hash);
  const straggler = /late/.test(trick) && myKey === keys.at(-1);
  muted = straggler; // out of signal: not even "still here" gets through
  if (straggler) await need(() => N.finishedWithout(g).length, 'the others to finish without me', 40000);
  muted = false;
  if (trick === 'slow but here' && myKey === keys.at(-1)) await nap(22000);
  if (straggler && trick === 'late and different') outcome = 'UnableToAssess';
  say('checks', { cid, outcome, totals: g.said.totals });
  const { lockNote, openNote } = await N.sealAnswer(g, cid, myKey, outcome);
  N.hear(g, myKey, lockNote);
  const send = trick === 'two answers' && myKey === keys[0] ? await twoFaced(cid, g, others) : note => tell(others, note);
  send(lockNote, 'lockNote');
  if (/^seals and stops|^one then another/.test(trick) && myKey === keys.at(-1)) { say('goes quiet', { cid }); return; }
  const quick = showQuick(cid, g);
  await need(() => N.allAnswersSealed(g), 'every sealed answer', patience(60000));
  if ((await N.toldDifferently(g)).length) { await quick; return; }
  N.hear(g, myKey, openNote);
  if (trick === 'changes mind' && myKey === keys[0]) tell(others, { ...openNote, answer: { ...openNote.answer, outcome: 'UnableToAssess' } });
  else if (/^half heard/.test(trick) && myKey === keys.at(-1)) tell([keys[0]], openNote);
  else send(openNote, 'openNote');

  if (/^opens and stops|^half heard/.test(trick) && myKey === keys.at(-1)) { say('goes quiet', { cid }); return; }
  if (trick === 'one then another, finish' && myKey === keys.at(-2)) {
    await need(() => N.finishedWithout(g).length, 'the first tap');
    say('goes quiet', { cid });
    return;
  }
  await saveRecord(cid, g, null, patience(120000));
}

readline.createInterface({ input: process.stdin }).on('line', line => {
  const c = JSON.parse(line), fault = e => say('FAULT', { cid: c.cid, e: e.message });
  if (c.trick) trick = c.trick;
  if (c.dies) dies = true;
  if (c.scan) join(c.scan).catch(fault);
  if (c.start) organise(c.cid, c.start).catch(fault);
  if (c.tap) tapFinish(c.cid);
  if (c.off) switchOff();
});

run(`${BIN}/holochain.exe`, ['--config-path', `${dir}/cc.yaml`, '--piped'], { RUST_LOG: 'warn', WASM_LOG: 'warn' }, 'conductor.log').stdin.end('phone-passphrase');
// Get the slow first start out of the way before anyone scans a code.
await setUpNode(`warm-${Math.random()}`, 'warm', 'warm.log').catch(() => {});
say('switched on');
