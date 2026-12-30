/**
 * One pretend phone. It talks only to its own Holochain.
 * stdin is its camera and buttons, stdout is its screen (one JSON line each).
 * Started by phones.mjs. With SCREENS=1 a person fills in the scoresheet; otherwise this phone makes one up.
 */
import fs from 'node:fs';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import * as K from '../../demo/contest-check.mjs';
import * as N from '../contest-notes.mjs';
import * as S from '../signed-result.mjs';
import * as L from '../share-link.mjs';
import * as J from '../joining.mjs';
import { fillSheet } from '../app/contest-form.mjs';

const [role, index, dir, BIN, HAPPS, COURIER] = process.argv.slice(2);
const i = Number(index), ADMIN = 4600 + i, APP = 4700 + i, ENGINE = `http://127.0.0.1:${3100 + i}`;
const PHONE = role === 'researcher' ? 'Organiser' : `Judge ${i}`;
/** The name this judge gives when joining. */
let me = PHONE;
/** People take their time over scoring. The other waits are for phones only. */
const SCREENS = process.env.SCREENS === '1', SCORING_MS = SCREENS ? 12 * 3600000 : 60000;
const DISCIPLINE = { type: 'Other', content: 'Judging contest' };

const lib = p => import(pathToFileURL(`${dir}/node_modules/${p}`));
const C = await lib('@holochain/client/lib/index.js');
const { decode } = await lib('@msgpack/msgpack/dist.esm/index.mjs')
  .catch(() => lib('@msgpack/msgpack/dist.es5+esm/index.mjs'));

const say = (ev, x = {}) => { if (ev === 'goes quiet') gone.add(x.cid); console.log(JSON.stringify({ at: Date.now(), who: PHONE, ev, ...x })); };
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
let ws, myKey, wake = () => {}, isWarm;
const warm = new Promise(r => { isWarm = r; });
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

/** Sends a note once, with no retry, and never two at a time to one phone. A slow phone must not bury itself in its own notes. */
const nudging = new Set();
function nudge(to, m) {
  for (const k of to) {
    const id = `${k} ${m.t}`;
    if (k === myKey || nudging.has(id)) continue;
    nudging.add(id);
    call('courier', 'tell', { to: [keyBytes(k)], text: JSON.stringify(m) }).catch(() => {}).finally(() => nudging.delete(id));
  }
}
/** Asks the shared network at most once every `ms`; in between, the answer is "not yet". More judges ask less often each. */
const now = () => Date.now();
const paced = (g, f) => { let next = 0; return async () => { if (now() < next) return null; const x = await f(); next = now() + 50 * g.card.judges.length; return x; }; };

// ── Joining ─────────────────────────────────────────────────────────────────
let roster = [], boss = null, online = null, welcome = null, asking = 0;
function sayRoster() { say('judges', { names: roster.map(j => j.name) }); }
/** The organiser's phone makes the group and shows its code. */
async function openRoom() {
  const secret = J.newSecret();
  await (online = goOnline(secret));
  boss = myKey;
  say('QR', { code: J.makeCode({ secret, organiser: myKey }) });
}
/** A judge scanned a code and typed a name. After a refused name, only the name is new. */
async function join({ code, name }) {
  const invite = J.readCode(code), clean = J.tidyName(name), t = Date.now();
  const why = J.nameProblem(clean) ?? (!invite && !boss ? 'That is not a judging code. Scan the one on the organiser’s phone.' : null);
  if (why) { say('join refused', { why }); return; }
  me = clean;
  boss ??= invite.organiser;
  say('joining', { name: me });
  await (online ??= goOnline(invite.secret));
  await askToJoin(t);
}
/** Asks until the organiser's phone answers. Asking twice does no harm. */
async function askToJoin(t = Date.now()) {
  const turn = ++asking;
  welcome = null;
  const got = await until(() => { if (turn === asking && !welcome) nudge([boss], { t: 'hello', name: me }); return turn !== asking || welcome; }, 120000, 2000);
  if (turn !== asking) return;
  if (!got) say('join refused', { why: 'The organiser’s phone did not answer. Check it is on, then try again.' });
  else if (!welcome.ok) say('join refused', { why: String(welcome.why).slice(0, 200) });
  else say('joined', { name: me, secs: (Date.now() - t) / 1000 });
}
/** The organiser takes a name off the list. That phone is told, and may ask again. */
function takeOff(name) {
  const j = roster.find(x => x.name === name);
  if (!j) return;
  roster = roster.filter(x => x !== j);
  sayRoster();
  tell([j.key], { t: 'taken off' });
}
async function goOnline(secret) {
  await warm;
  const t = Date.now();
  await setUpNode(`judging-${secret}`, role, 'setup.log');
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
    const anyText = await call('courier', 'sign_result', 'please sign this').then(() => false, () => true);
    say(anyText ? 'refuses to sign other text' : 'FAULT', anyText ? {} : { e: 'signed something that is not a result' });
  }
}

/** A contest this phone has left: its new number, or null if this judge was left out. What was waiting in it stops with MOVED. */
const movedTo = new Map(), MOVED = new Error('this contest goes on elsewhere');
const latest = cid => { while (movedTo.get(cid)) cid = movedTo.get(cid); return cid; };
const needHere = async (cid, f, ...rest) => { const x = await need(async () => movedTo.has(cid) || f(), ...rest); if (movedTo.has(cid)) throw MOVED; return x; };
const contests = new Map(), heardAt = {}, waitingSince = {}, answered = {};
/** Contests in which this phone plays one that stopped. */
const gone = new Set();
/** Is this judge's phone still sending notes, or not silent for long enough yet? */
const alive = cid => N.stillThere(heardAt[cid] ?? {}, waitingSince[cid] ?? Date.now(), Date.now());
const contest = cid => contests.get(cid) ?? contests.set(cid, Object.assign(N.newContest(), { organiser: boss })).get(cid);
/** For the screens: who has handed in their scores. */
function sayLocks(cid, g) {
  if (SCREENS && g.card) say('locks', { cid, names: g.card.judges.filter(j => g.locks[j.key]).map(j => j.name), of: g.card.judges.length });
}
function heard(from, m) {
  if (m?.t === 'hello') {
    if (role !== 'researcher') return;
    const was = roster, { judges, answer } = J.hello(roster, from, m, N.MAX_JUDGES);
    roster = judges;
    if (roster !== was) { if (roster.length > was.length) say('sees judge', { name: m.name, n: roster.length }); sayRoster(); }
    nudge([from], answer);
  } else if (m?.t === 'welcome') {
    if (from === boss && m.name === me) welcome ??= m;
  } else if (m?.t === 'taken off') {
    if (from === boss) say('taken off');
  } else if (typeof m?.cid === 'string') {
    const g = contest(m.cid), isNew = m.t === 'roster' && !g.card;
    N.hear(g, from, m);
    if (m.t === 'lock' || isNew) sayLocks(m.cid, g);
    if (m.t === 'leave out' && role !== 'researcher') { const answer = N.leaveAnswer(g, myKey); if (answer) nudge([from], answer); }
    if (m.t === 'left out' && from === g.organiser && g.card && !movedTo.has(m.cid)) { movedTo.set(m.cid, null); say('left out', { cid: m.cid, locked: !!g.locks[myKey] }); }
    // Somebody locked too late, and may not know the others have gone on.
    if (m.t === 'lock' && role === 'researcher' && movedTo.has(m.cid) && g.leaving.keys.includes(from)) nudge([from], { t: 'left out', cid: m.cid });
    if (m.t === 'pass on' && !goesQuiet(g)) passOn(m.cid, g);
    (heardAt[m.cid] ??= {})[from] = Date.now();
    if (m.t === 'ask' && !muted && !gone.has(m.cid) && N.inContest(g, from) && !(Date.now() - answered[m.cid + from] < 2000)) {
      answered[m.cid + from] = Date.now();
      for (const note of N.sayAgain(g, myKey)) nudge([from], note);
    }
    if (isNew && role !== 'researcher') {
      const stop = watchForSilence(m.cid, g);
      judge(m.cid, g).catch(e => e !== MOVED && say('FAULT', { cid: m.cid, e: e.message })).finally(stop);
    }
  }
  wake();
}

// ── A contest ───────────────────────────────────────────────────────────────
let trick = 'honest', dies = false, muted = false;
/** Games where somebody goes quiet: do not sit out the full waits. */
const patience = ms => (/finish|late|tap|come back/.test(trick) ? Math.min(ms, 40000) : /quiet|vanish|wrong piece|dies/.test(trick) ? Math.min(ms, 9000) : ms);
const sheetWait = () => (/decided/.test(trick) ? 9000 : patience(30000));
/** Is this phone the one that goes quiet in this game? The last judge, or the last two. */
const goesQuiet = g => /quiet|vanish|wrong piece/.test(trick)
  && g.card.judges.slice(/^two go quiet/.test(trick) ? -2 : -1).some(j => j.key === myKey);
/** Shares every sheet this phone holds, once. Done when this phone gives up on a sheet, or hears that another has. */
const shared = new Set();
function passOn(cid, g, again) {
  if ((shared.has(cid) && !again) || !g.card) return;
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
  if (N.announceWithout(g)) {
    say('already decided', { cid, blamed, shut: g.card.judges.filter(j => !g.sheets[j.key]).map(j => j.name), choice: role === 'researcher', certain: (N.announceWithout(g).order ?? [0]).length, places: g.card.places ?? 1 });
    return 'decided';
  }
  say('NO RESULT', { cid, blamed, shut: g.card.judges.filter(j => !g.sheets[j.key]).map(j => j.name) });
  return false;
}
const extOf = hex => C.hashFrom32AndType(Buffer.from(hex, 'hex'), C.HoloHashType.External);
const sheetsOf = N.sheetsToCheck;
/** How long phones wait for the organiser to choose. Real phones would wait as long as people like. */
const CHOICE_MS = 600000;
const finishNow = new Set();
/** The organiser chooses: finish now, or wait for the missing sheets. Returns when either has happened. */
async function finishOrWait(cid, g, keys) {
  const every = async () => { await N.rebuildSheets(g); return keys.every(k => g.sheets[k]); };
  await need(async () => finishNow.has(cid) || await every(), 'the choice to finish or wait', CHOICE_MS);
  if (await every()) { say('every sheet arrived', { cid }); return; }
  const note = { t: 'closing', cid };
  say('finishing', { cid });
  N.hear(g, myKey, note);
  tell(keys, note);
  // Any sheet that reached somebody just now is passed on before anything is announced.
  // A judge answers only when its own wait is over, which can be seconds after ours.
  await until(async () => { await N.rebuildSheets(g); return N.allClosed(g); }, 20000);
  N.closeSheets(g, true);
}
/**
 * A judge who has every sheet, or has waited its full time: answer the organiser's `closing`, and wait for
 * the announcement. One who has every sheet must answer too, or the organiser never learns of a late one.
 */
async function awaitChoice(cid, g, others, ms) {
  await need(async () => {
    await N.rebuildSheets(g);
    const closed = N.closeSheets(g, true);
    if (closed) { passOn(cid, g, true); tell(others, closed); }
    return g.said;
  }, 'the announcement', ms);
}
const isOpen = async ext => JSON.stringify(await quiet('attestation_coordinator', 'get_current_phase', ext))?.includes('RevealOpen');
const outcomeName = o => o?.type ?? (typeof o === 'string' ? o : Object.keys(o ?? {})[0]);

/** Names anyone this phone has been waiting for more than a few seconds, and offers the tap to finish. Returns a stop button. */
function watchForSilence(cid, g) {
  let last = null, since = Date.now(), shown = false, offered = '', beat = 0, asked = 0;
  const timer = setInterval(() => {
    const w = N.waitingFor(g), now = JSON.stringify(w);
    if (now !== last) { last = now; since = waitingSince[cid] = Date.now(); shown = false; }
    if (w && !shown && Date.now() - since > 5000) { shown = true; say('waiting for', { cid, ...w }); }
    // The others are waiting for me: let them know this phone is alive.
    if (w?.names.includes(me) && !muted && Date.now() - beat > 3000) {
      beat = Date.now();
      nudge([...g.card.judges.map(j => j.key), g.organiser], { t: 'here', cid });
    }
    if (w && shown && Date.now() - asked > 4000) {
      asked = Date.now();
      nudge(g.card.judges.filter(j => w.names.includes(j.name)).map(j => j.key), { t: 'ask', cid });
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

/** Signs the result, if this phone's own check agreed with it, and tells everyone. */
async function signResult(cid, g, others, outcome) {
  let f = await S.toSign(g, outcome);
  if (!f) { say('does not sign', { cid, outcome }); return; }
  if (trick === 'signs something else' && myKey === g.card.judges[0].key) f = await K.fingerprint({ ...await S.resultStatement(g), winner: 3 });
  const note = { t: 'signed', cid, signature: S.toBase64(await call('courier', 'sign_result', f)) };
  N.hear(g, myKey, note);
  tell(others, note);
  wake();
}

/** Keeps "4 of 5 signed" up to date for three minutes, and saves the signed result. */
async function showSigned(cid, g) {
  const name = k => g.card.judges.find(j => j.key === k).name;
  for (let t = Date.now(), had = -1; Date.now() - t < 180000; await nap(250)) {
    const n = Object.keys(g.signatures).length;
    if (n === had) continue;
    had = n;
    const file = await S.signedFile(g), { of, signed, bad, missing } = await S.checkSigned(file);
    fs.writeFileSync(`${dir}/signed-${cid}.json`, JSON.stringify(file));
    // Every score goes in only if the card said so, which each judge saw before scoring.
    const link = await L.toLink('https://example.org/result.html', await L.shareable(file, g.card.share === 'full' ? { list: g.list, opened: sheetsOf(g) } : undefined));
    fs.writeFileSync(`${dir}/link-${cid}.txt`, link);
    const read = await L.readShared(await L.fromLink(link));
    say('signed', { cid, n: signed.length, of, bad: bad.map(name), missing: missing.map(name), page: read.problem ?? `${read.signatures?.signed} signed${read.scores ? ', scores added up' : ''}` });
    if (signed.length === of) return;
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
  const anyRecord = paced(g, async () => {
    for (const r of rounds) { const record = await recordOf(r.ext); if (record) return { r, record }; }
    return null;
  });
  for (;;) {
    const n = left(), keys = N.checkers(g), list = n ? await N.secondList(g) : g.list;
    const hash = await K.fingerprint(list), ext = extOf(hash), external_hash_b64 = keyText(ext);
    rounds.push({ ext, list, keys });
    if (n) say('smaller round', { cid, checkers: list.second.checkers, missing: list.second.missing });
    /** Waits for f. False if the judges have moved on to a smaller round meanwhile. */
    const reach = async (f, what) => { const ask = paced(g, f); return (await need(async () => ((await ask()) ? 'yes' : left() !== n && 'moved'), what, ms)) === 'yes'; };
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

/** Has sitting out left an entry with too few judges? Every phone says so, and stops before any score opens. */
function tooFewLeft(cid, g) {
  const few = N.tooFewJudges(g);
  if (few.length) say('REFUSED', { cid, why: `too few judges left for ${few.join(', ')}` });
  return few.length > 0;
}

async function organise(cid, entries, rules, { title, share, guide } = { title: 'Pretend village show', share: 'full' }) {
  const g = contest(cid);
  g.organiser = myKey;
  g.card = { cid, title, ...(share && { share }), ...(guide && { guide }), entries, ...rules, judges: [...roster].sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true })) };
  const problem = N.cardProblem(g.card);
  if (problem) { say('REFUSED', { cid, why: problem }); return; }
  await conduct(cid, g);
}

/** The organiser presses "carry on without", or changes their mind (nobody). */
function leaveOut(cid, names) {
  const g = contests.get(cid);
  if (!g?.card || movedTo.has(cid) || g.holding[myKey]) return;
  const keys = g.card.judges.filter(j => names.includes(j.name)).map(j => j.key), why = keys.length ? N.leaveProblem(g, keys) : null;
  if (why) { say('cannot leave out', { cid, why }); return; }
  if (keys.length || g.leaving?.keys.length) askToLeave(cid, g, keys);
}
function askToLeave(cid, g, keys, why) {
  const m = { t: 'leave out', cid, n: (g.leaving?.n ?? 0) + 1, keys };
  N.hear(g, myKey, m);
  say('leaving', { cid, names: g.card.judges.filter(j => keys.includes(j.key)).map(j => j.name), ...(why && { why }) });
  tell(g.card.judges.map(j => j.key), m);
  wake();
}
/** Has everybody agreed to carry on without somebody? Asks again meanwhile, and takes it back if that judge has locked after all. */
let askedAt = 0;
function canMove(cid, g) {
  const cheat = /^hides a lock/.test(trick);
  // This organiser has everybody's lock, and tries to be rid of the last judge anyway.
  if (cheat && !g.leaving && g.card.judges.every(j => g.locks[j.key])) askToLeave(cid, g, [g.card.judges.at(-1).key]);
  if (!g.leaving?.keys.length) return false;
  const why = N.mustWait(g);
  if (cheat) return Object.keys(g.objects).length >= g.card.judges.length - 1;
  if (why) { askToLeave(cid, g, [], why); return false; }
  const waiting = N.stillToAgree(g);
  if (!waiting.length) return true;
  if (Date.now() - askedAt > 2000) { askedAt = Date.now(); nudge(g.card.judges.filter(j => waiting.includes(j.name)).map(j => j.key), { t: 'leave out', cid, ...g.leaving }); }
  return false;
}

/** Runs a contest whose card is ready, from asking for scores to the saved record. */
async function conduct(cid, g) {
  const { entries } = g.card, rules = N.rulesOf(g.card), { criteria } = rules, keys = g.card.judges.map(j => j.key);
  say('starts contest', { cid, trick, ...(g.card.instead && { instead: g.card.instead }), ...(SCREENS && { card: g.card }) });
  sayLocks(cid, g);
  const stop = watchForSilence(cid, g);
  setTimeout(stop, SCORING_MS + 60000);
  tell(keys, { t: 'roster', cid, card: g.card });
  const held = await need(() => canMove(cid, g) || N.holdingNote(g, myKey), 'locks', SCORING_MS);
  if (held === true) {
    stop();
    const next = `c-${crypto.randomBytes(4).toString('hex')}`, g2 = contest(next);
    g2.organiser = myKey;
    g2.card = N.nextCard(g, next);
    movedTo.set(cid, next);
    tell(g.leaving.keys, { t: 'left out', cid });
    await conduct(next, g2);
    return;
  }
  if (tooFewLeft(cid, g)) { stop(); return; }
  if (held.bad) { say('REFUSED', { cid, why: `bad key piece from ${held.bad.join(', ')}` }); return; }
  N.hear(g, myKey, held.note);
  tell(keys, held.note);
  await need(() => N.allHolding(g), 'everyone to hold their pieces');

  const locks = Object.fromEntries(g.card.judges.map(j => [j.name, g.locks[j.key].f]));
  if (trick === 'swap a judge') {
    const name = g.card.judges[1].name;
    locks[name] = await K.fingerprint({ judge: name, scores: Object.fromEntries(entries.map(e => [e, 1])), secret: K.newSecret() });
  }
  g.list = { contest: cid, entries, ...rules, ...N.sittingOut(g), locks };
  if (trick === 'sits out, drops it') g.list.out = {};
  const [first, second, ...rest] = criteria ?? [];
  const twisted = criteria && [{ ...first, weight: first.weight - 10 }, { ...second, weight: second.weight + 10 }, ...rest];
  if (trick === 'weights, changes a weight') g.list.criteria = twisted;
  if (trick === 'weights, drops them') delete g.list.criteria;
  if (trick === 'picks, changes the points') g.list.picks = [100, ...rules.picks.slice(1)];
  if (trick === 'picks, fewer places') g.list.places = 1;
  if (trick === 'shuffles entries') g.list.entries = [...entries].reverse();
  const hash = await K.fingerprint(g.list), ext = extOf(hash);
  await engine('/submit-request', { data_hash_hex: hash, discipline: DISCIPLINE, num_validators_required: keys.length });
  tell(keys, { t: 'list', cid, list: g.list });
  const handIn = { t: 'pieces', cid, pieces: N.piecesToHandIn(g, myKey) };
  N.hear(g, myKey, handIn);
  tell(keys, handIn);
  const got = await allSheets(cid, g, /swap a judge|changes a weight|drops them|shuffles|fewer places|changes the points|drops it/.test(trick) ? 8000 : sheetWait());
  if (got === 'decided') await finishOrWait(cid, g, keys);
  if (!got) {
    say('STOPPED', { cid, opened: Object.keys(g.sheets).length });
    return;
  }
  if (trick === 'hides a sheet') delete g.sheets[keys.at(-1)];
  const totals = K.totals(sheetsOf(g), entries, trick === 'weights, wrong sums' ? twisted : criteria, rules.drop && trick !== 'olympic, drops nothing');
  const truth = N.announceWithout(g) ?? N.announceAll(totals, trick === 'sits out, wrong winner' ? { ...g.list, sitOut: undefined } : g.list, sheetsOf(g)), lie = { totals, winner: totals.indexOf(Math.min(...totals)) };
  g.said = trick === 'wrong winner' ? lie : truth;
  if (trick === 'picks, wrong order') g.said.order = [truth.order[0], truth.order[2], truth.order[1]];
  if (trick === 'olympic, forgets the tie-break') g.said = { ...truth, winner: 1, order: [1, 0, 2] };
  const metrics = totals.map((t, j) => ({ metric_name: `entry ${j + 1} total`, produced_value: String(t), expected_value: String(t), within_tolerance: true }));
  await engine('/lock-result', { data_hash_hex: hash, metrics });
  say('announces', { cid, ...(SCREENS && { said: g.said }) });
  const last = trick === 'two stories' ? keys.at(-1) : null;
  tell(keys.filter(k => k !== last), { t: 'announce', cid, said: g.said });
  if (last) tell([last], { t: 'announce', cid, said: lie });
  showQuick(cid, g);
  showSigned(cid, g);
  await saveRecord(cid, g, metrics, trick === 'two stories' ? 10000 : patience(120000));
  stop();
}

const filledIn = new Map();
/** A person has pressed "Lock them". The phone reads the answers itself, so a faulty screen cannot lock a sheet that breaks the rules. */
function handIn(pressed, answers) {
  const cid = latest(pressed);
  if (movedTo.has(cid)) return;
  const card = contests.get(cid)?.card;
  if (!card || filledIn.has(cid)) return;
  const { problems, ...sheet } = fillSheet(card, answers);
  if (problems.length) { say('sheet refused', { cid, why: problems[0].text }); return; }
  filledIn.set(cid, sheet);
  say('sheet taken', { cid });
  wake();
}

async function judge(cid, g) {
  const mine = g.card.judges.find(j => j.key === myKey), keys = g.card.judges.map(j => j.key), others = [...keys, g.organiser];
  if (mine?.name !== me) { say('REFUSED', { cid, why: 'I am not on the list of judges' }); return; }
  const problem = N.cardProblem(g.card);
  if (problem) { say('REFUSED', { cid, why: problem }); return; }
  const before = g.card.instead?.cid;
  if (before) {
    const why = N.moveProblem(contests.get(before), g.card);
    if (why) { say('REFUSED', { cid: before, why }); return; }
    if (filledIn.has(before)) filledIn.set(cid, filledIn.get(before)); // locked already: the same scores, locked again for the new list
    movedTo.set(before, cid);
    say('goes on without', { cid, left: g.card.instead.left });
  }
  const card = await K.fingerprint(g.card);
  const clear = /decided|hides/.test(trick); // everybody loves the first entry
  const mark = (j, c) => (clear ? (j ? 1 : 10) : (i * 3 + j * 2 + c + cid.length) % 6 + 4);
  // Sitting out: Judge 2 knows somebody. Lemon has the best average, Carrot the biggest total.
  const knows = !g.card.sitOut ? -1 : i === 2 ? (clear ? 1 : 0) : i === 3 && trick === 'sits out, too few left' ? 0 : -1;
  // Picks: this judge's favourites, best first.
  const n = g.card.entries.length, best = Array.from({ length: g.card.picks?.length ?? 0 }, (_, p) => (clear ? (p ? 1 + (i + p) % (n - 1) : 0) : p === 2 ? 3 : (p + (i > 1)) % 2));
  const sheet = { judge: me, scores: Object.fromEntries(g.card.entries.map((e, j) => [e, j === knows ? K.SAT_OUT : g.card.sitOut && !clear ? [9, 7, 3, 1][j] : g.card.picks ? (best.includes(j) ? g.card.picks[best.indexOf(j)] : 0) : g.card.criteria ? g.card.criteria.map((_, c) => mark(j, c)) : mark(j, 0)])), secret: K.newSecret() };
  if (/^olympic/.test(trick)) {
    const row = [[10, 15, 15, 15, 20], [14, 14, 15, 16, 16], [8, 8, 8, 8, 8], [2, 2, 2, 2, 2]];
    sheet.scores = Object.fromEntries(g.card.entries.map((e, j) => [e, row[j][i - 1]]));
    sheet.notes = { [g.card.entries[0]]: `A comment from ${me}` };
  }
  if (SCREENS) {
    say('card', { cid, card: g.card });
    sayLocks(cid, g);
    const { scores, notes } = await needHere(cid, () => filledIn.get(cid), 'the scoresheet', SCORING_MS);
    Object.assign(sheet, { scores, ...(notes && { notes }) });
  }
  if (/^never locks|^hides a lock/.test(trick) && !before && myKey === keys.at(-1)) {
    if (/just in time/.test(trick)) await needHere(cid, () => g.leaving, 'the organiser to ask');
    else if (/after the rest/.test(trick)) await until(() => movedTo.has(cid));
    else if (/^never/.test(trick)) { await needHere(cid, () => false, 'nothing', 60000).catch(e => { if (e === MOVED) throw e; }); return; }
  }
  if (movedTo.has(cid) && !/after the rest/.test(trick)) throw MOVED;
  const { note, pieces } = await N.lockSheet(g, myKey, sheet);
  N.hear(g, myKey, note);
  sayLocks(cid, g);
  for (const [k, piece] of Object.entries(pieces)) tell([k], { ...note, piece });
  await needHere(cid, () => keys.every(k => g.locks[k]), 'everyone to lock', SCORING_MS);
  if (tooFewLeft(cid, g)) return;
  // Scores are locked only once everybody holds their piece of everybody's key.
  const held = await needHere(cid, () => N.holdingNote(g, myKey), 'everyone to lock', SCREENS ? SCORING_MS : 60000);
  if (held.bad) { say('REFUSED', { cid, why: `bad key piece from ${held.bad.join(', ')}` }); return; }
  N.hear(g, myKey, held.note);
  tell(others, held.note);
  await need(() => N.allHolding(g), 'everyone to hold their pieces');
  if (!N.sawSameLocks(g)) { say('REFUSED', { cid, why: 'somebody sent phones different locks' }); return; }
  say('locked', { cid });
  await need(() => g.list, 'the locked list');

  // Before opening: same judges for everyone, the list holds the very locks each
  // judge sent ME and the entries and weights I was shown, and the network already holds that list's fingerprint.
  const same = keys.every(k => g.locks[k].card === card);
  if (!same || !N.listIsAsAgreed(g)) { say('REFUSED', { cid, why: 'the organiser changed the list' }); return; }
  const hash = await K.fingerprint(g.list), ext = extOf(hash);
  await need(paced(g, () => quiet('attestation_coordinator', 'get_validation_request_for_data_hash', ext)), 'the list on the shared record');
  if (trick === 'peek and vanish' && goesQuiet(g)) await need(() => keys.every(k => k === myKey || g.sheets[k]), 'the others to open');
  if (dies && trick === 'dies locked') { say('phone dies', { cid }); switchOff(); return; }
  const handIn = N.piecesToHandIn(g, myKey);
  if (/^wrong piece/.test(trick) && myKey === keys[0]) handIn[keys.at(-1)] = 'ab'.repeat(32);
  const open = { t: 'sheet', cid, sheet, pieces: handIn };
  if (goesQuiet(g)) {
    if (/come back/.test(trick)) { await nap(18000); say('comes back', { cid }); }
    else {
      say('goes quiet', { cid });
      // Its scores reach one phone only, at the very moment the organiser finishes.
      if (/last second/.test(trick) && myKey === keys.at(-1)) { await need(() => g.closing, 'the organiser to finish', CHOICE_MS); await tell([keys[0]], open); }
      return;
    }
  }
  N.hear(g, myKey, open);
  const delivered = tell(others, open);
  if (dies) { await delivered; say('phone dies', { cid }); switchOff(); return; }
  const got = await allSheets(cid, g, sheetWait());
  if (!got) return;
  await awaitChoice(cid, g, others, got === 'decided' ? CHOICE_MS : 90000);
  // Left out? An honest organiser says it is closing before it finishes without anybody.
  // With no such note, my scores were hidden: carry on, and the check fails.
  if (g.said.unopened?.includes?.(me) && await until(() => g.closing, 3000)) { say('finished without my scores', { cid }); return; }

  // My own check, then the quick exchange: seal, hold every seal, only then open.
  const said = { list: g.list, opened: sheetsOf(g), announced: g.said };
  let { outcome } = await K.checkContest(said, hash);
  const straggler = /late/.test(trick) && myKey === keys.at(-1);
  muted = straggler; // out of signal: not even "still here" gets through
  if (straggler) await need(() => N.finishedWithout(g).length, 'the others to finish without me', 40000);
  muted = false;
  if (trick === 'slow but here' && myKey === keys.at(-1)) await nap(22000);
  if (straggler && trick === 'late and different') outcome = 'UnableToAssess';
  if (trick === 'one disagrees' && myKey === keys[0]) outcome = 'UnableToAssess';
  say('checks', { cid, outcome, totals: g.said.totals, order: g.said.order, winner: g.said.winner, comments: N.sheetsToCheck(g).filter(s => s.notes).length });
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
  // Only now: signing earlier would show how this judge voted before every check is sealed.
  showSigned(cid, g);
  if (!/^half heard/.test(trick) || myKey !== keys.at(-1)) await signResult(cid, g, others, outcome);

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
  if (c.open) openRoom().catch(fault);
  if (c.join) join(c.join).catch(fault);
  if (c.again && boss && myKey) askToJoin().catch(fault);
  if (c.takeOff) takeOff(c.takeOff);
  if (Array.isArray(c.leaveOut)) leaveOut(c.cid, c.leaveOut);
  if (c.finishNow) { finishNow.add(c.cid); wake(); }
  if (c.start) organise(c.cid, c.start, c.rules ?? {}).catch(fault);
  if (c.card) organise(c.cid, c.card.entries, N.rulesOf(c.card), c.card).catch(fault);
  if (c.answers) try { handIn(c.cid, c.answers); } catch (e) { fault(e); }
  if (c.tap) tapFinish(c.cid);
  if (c.off) switchOff();
});

run(`${BIN}/holochain.exe`, ['--config-path', `${dir}/cc.yaml`, '--piped'], { RUST_LOG: 'warn', WASM_LOG: 'warn' }, 'conductor.log').stdin.end('phone-passphrase');
// Get the slow first start out of the way before anyone scans a code.
setUpNode(`warm-${Math.random()}`, 'warm', 'warm.log').catch(() => {}).then(() => { say('switched on'); isWarm(); });
