/**
 * node-lib.mjs — Shared Holochain session helpers for decentralised demo nodes.
 *
 * Imported by researcher-node.mjs and validator-node.mjs.
 */

import { pathToFileURL } from 'node:url';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';

export const ADMIN_PORT = parseInt(process.env.ADMIN_PORT || '4444', 10);
export const APP_PORT   = parseInt(process.env.APP_PORT   || '4500', 10);

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_DIR  = resolve(__dirname, '..');

// ── @holochain/client lazy loader ─────────────────────────────────────────────

let _hcClient = null;
export async function loadHcClient() {
  if (_hcClient) return _hcClient;
  const localPath  = resolve(__dirname, 'node_modules/@holochain/client/lib/index.js');
  const testPath   = resolve(REPO_DIR,  'valichord/tests/node_modules/@holochain/client/lib/index.js');
  const clientPath = existsSync(localPath) ? localPath : testPath;
  _hcClient = await import(pathToFileURL(clientPath).href);
  return _hcClient;
}

// ── Uint8Array ↔ JSON serialisation ──────────────────────────────────────────
// Mirrors the _serialize/_deserialize convention in serve.mjs so that in-memory
// values can be passed through zome call payloads without manual conversion.

export function serialize(v) {
  if (v instanceof Uint8Array) return { __bytes: Buffer.from(v).toString('base64') };
  if (Array.isArray(v))        return v.map(serialize);
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v).map(([k, w]) => [k, serialize(w)]));
  }
  return v;
}

export function deserialize(v) {
  // Uint8Array (and Buffer) pass through unchanged — Object.entries on a typed
  // array destroys the byte values.
  if (v instanceof Uint8Array) return v;
  if (v && typeof v === 'object' && typeof v.__bytes === 'string') {
    return Buffer.from(v.__bytes, 'base64');
  }
  if (Array.isArray(v))        return v.map(deserialize);
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v).map(([k, w]) => [k, deserialize(w)]));
  }
  return v;
}

// ── Utilities ─────────────────────────────────────────────────────────────────

export const sleep = ms => new Promise(r => setTimeout(r, ms));

// ── Write-endpoint auth (optional) ───────────────────────────────────────────
//
// The node APIs are exposed on public Oracle ports. When NODE_API_KEY is set,
// write endpoints require a matching X-ValiChord-Node-Key header. Empty/unset
// key = open mode (current behaviour) so existing deployments keep working
// until the secret is rolled out to both Oracle (containers) and callers
// (Render app / ai_validator env).

const NODE_API_KEY = process.env.NODE_API_KEY || '';

export function checkNodeKey(req, res) {
  if (!NODE_API_KEY) return true;
  const supplied = Buffer.from(String(req.headers['x-valichord-node-key'] || ''));
  const expected = Buffer.from(NODE_API_KEY);
  const ok = supplied.length === expected.length && timingSafeEqual(supplied, expected);
  if (!ok) {
    res.writeHead(401);
    res.end(JSON.stringify({ error: 'Invalid or missing X-ValiChord-Node-Key' }));
  }
  return ok;
}

// Cap an in-memory Map by evicting oldest-inserted entries. The node APIs key
// run state by external_hash_b64; unauthenticated spam must not grow memory
// without bound.
export function capMap(map, max = 200) {
  while (map.size > max) map.delete(map.keys().next().value);
}

export function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end',  () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

// Retry wrapper for zome calls that touch the shared DHT.
// Under iroh/QUIC (Holochain 0.6.1+) transport errors are rare but gossip lag
// can still cause transient network timeouts on first DHT read.
/** True when Holochain says the data simply has not reached this node yet.
 *  A commit refused this way wrote nothing, so calling again is safe. */
export function isNotYetArrived(err) {
  const msg = String(err?.message ?? err);
  return msg.includes('No ValidationRequest found')
    || (msg.includes('may be retried') && msg.includes('DepMissingFromDht'));
}

/** Calls fn again while the only problem is data that has not arrived yet. */
export async function retryUntilArrived(fn, attempts = 30, delayMs = 2000) {
  for (let attempt = 1; ; attempt++) {
    try { return await fn(); }
    catch (err) {
      if (attempt >= attempts || !isNotYetArrived(err)) throw err;
      await new Promise(r => setTimeout(r, delayMs));
    }
  }
}

/**
 * Makes sure this validator's public "I have sealed" notice (CommitmentAnchor) exists.
 *
 * Sealing writes it in post_commit, where a failure is only logged. When that happens
 * the seal call still succeeds, no error reaches anyone, and the round waits for ever:
 * seen 2026-12-22, 1 contest in 47, private seal on the chain and no notice.
 * Asking again is safe: the coordinator refuses a second notice from the same validator,
 * and that refusal is how we know the first one is there.
 */
export async function ensureSealAnnounced(call, sealed, attempts = 20, delayMs = 500) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await call('attestation', 'attestation_coordinator', 'notify_commitment_sealed', sealed);
    } catch (err) {
      const msg = String(err?.message ?? err);
      // The reveal opens only once every notice is there, ours included.
      if (msg.includes('already submitted a commitment') || msg.includes('reveal phase has opened')) return;
      if (attempt >= attempts) throw new Error(`sealed, but the notice could not be written: ${msg}`);
      await new Promise(r => setTimeout(r, delayMs));
    }
  }
}

/**
 * After sealing, keeps asking whether every validator has now sealed, until the
 * reveal opens. Each seal looks only once, so when the last ones are written close
 * together they can miss each other and the round would stay shut for good.
 * Returns true once open; false if it gives up or this bundle is too old to ask.
 */
export async function keepLookingForSeals(call, requestRef, waits = SEAL_WAITS, sleepFor = sleep) {
  for (const ms of waits) {
    await sleepFor(ms);
    try {
      if (await call('attestation', 'attestation_coordinator', 'open_reveal_if_sealed', requestRef)) return true;
    } catch (err) {
      if (/doesn't exist|does not exist|not found in zome/i.test(String(err?.message ?? err))) return false;
    }
  }
  return false;
}
// 8 s, 16 s, 30 s, then once a minute for 20 minutes: AI validators can be that far apart.
const SEAL_WAITS = [8000, 16000, 30000, ...Array(20).fill(60000)];

export async function retryOnNetworkError(fn, label, maxRetries = 5, delayMs = 4000) {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const msg = err?.message ?? String(err);
      const isTransient = msg.includes('response channel dropped') || msg.includes('response timeout') ||
                          msg.includes('network') || msg.includes('connection');
      if (!isTransient || attempt === maxRetries) throw err;
      console.error(`[${label}] network error (attempt ${attempt}/${maxRetries}), retrying in ${delayMs}ms…`);
      await sleep(delayMs);
    }
  }
}

// ── Authenticated session factory ─────────────────────────────────────────────
// Opens one AppWebsocket session, runs fn({ call }), then closes.
// call(role, zome, fn, payload) applies deserialize to payload before callZome
// and serialize to the result — matching serve.mjs behaviour exactly.

// Signing credentials, authorised once per process rather than once per request.
// Each authorizeSigningCredentials call writes a capability grant to that cell's
// source chain, so doing it on every request (every poll included) both cost time
// and grew the chains. @holochain/client keeps the credentials in module memory,
// so they last as long as this process does.
let _credentials = null;

async function authoriseCells(appId) {
  const { AdminWebsocket } = await loadHcClient();
  const admin = await AdminWebsocket.connect({
    url: new URL(`ws://localhost:${ADMIN_PORT}`),
    wsClientOptions: { origin: 'valichord-node' },
    defaultTimeout: 60_000,
  });
  try {
    const apps    = await admin.listApps({});
    const appInfo = apps.find(a => a.installed_app_id === appId);
    if (!appInfo) throw new Error(`App '${appId}' not installed in conductor`);
    for (const cells of Object.values(appInfo.cell_info)) {
      for (const cell of cells) {
        const cellId = cell.value?.cell_id;
        if (cellId) await admin.authorizeSigningCredentials(cellId);
      }
    }
  } finally {
    await admin.client.close();
  }
}

// Concurrent first requests share one attempt; a failed attempt is forgotten so
// the next request tries again.
function ensureCredentials(appId) {
  _credentials ??= authoriseCells(appId).catch(err => { _credentials = null; throw err; });
  return _credentials;
}

export async function withSession(fn) {
  const configPath = resolve(__dirname, 'app-config.json');
  if (!existsSync(configPath)) {
    throw new Error('app-config.json not found — run node-setup.mjs first');
  }
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  const { AppWebsocket } = await loadHcClient();
  await ensureCredentials(config.appId);

  const appWs = await AppWebsocket.connect({
    url: new URL(`ws://localhost:${APP_PORT}`),
    token: new Uint8Array(config.token),
    wsClientOptions: { origin: 'valichord-node' },
    defaultTimeout: 120_000,
  });

  const call = (role_name, zome_name, fn_name, payload) =>
    appWs.callZome({ role_name, zome_name, fn_name, payload: deserialize(payload) })
         .then(serialize);

  // How many other nodes this conductor can currently reach on the shared
  // Attestation network.
  const peerCount = async () => {
    const appInfo = await appWs.appInfo();
    const dnaHash = appInfo?.cell_info?.attestation?.[0]?.value?.cell_id?.[0];
    if (!dnaHash) throw new Error('attestation cell not found');
    const infos = await appWs.agentInfo({ dna_hashes: [dnaHash] });
    return countReachablePeers(infos, appInfo.agent_pub_key);
  };

  try {
    return await fn({ call, peerCount, agentKey: appWs.myPubKey });
  } finally {
    await appWs.client.close();
  }
}

// ── Validator profile: publish once, not every round ─────────────────────────
// Every node on the network checks every profile entry and its links, so
// repeating an unchanged profile each round is work for everyone and adds nothing.

const sameDiscipline = (a, b) =>
  a?.type === b?.type && JSON.stringify(a?.content ?? null) === JSON.stringify(b?.content ?? null);

/**
 * Publish `profile` (without disciplines) unless this node's latest profile already
 * matches it and covers `discipline`. A new discipline is added to the existing ones.
 * `known` is this process's memory of disciplines already covered. Returns true if
 * it published. `decodeEntry` is for tests, which run without npm packages.
 */
export async function ensureProfile(call, agentKey, profile, discipline, known, decodeEntry) {
  if (known.some(d => sameDiscipline(d, discipline))) return false;
  let current = null;
  const record = await call('attestation', 'attestation_coordinator', 'get_validator_profile', agentKey);
  const b64 = record?.entry?.Present?.entry?.__bytes;
  if (b64) {
    const decode = decodeEntry ?? (await import('@msgpack/msgpack')).decode;
    current = decode(Buffer.from(b64, 'base64'));
  }
  const upToDate = !!current && current.institution === profile.institution && current.agent_type === profile.agent_type;
  const covered = upToDate ? (current.disciplines ?? []) : [];
  const publish = !covered.some(d => sameDiscipline(d, discipline));
  if (publish) {
    await call('attestation', 'attestation_coordinator', 'publish_validator_profile',
      { ...profile, disciplines: [...covered, discipline] });
  }
  known.push(discipline);
  return publish;
}

// ── Progress: what this node can see right now ────────────────────────────────
// The round runner used to sleep for fixed times and hope data had arrived. It
// now asks. Read-only.

// Agent infos arrive as JSON strings wrapping a second JSON string. Tombstoned,
// expired and unreachable (no url) agents do not count, nor does this node.
export function countReachablePeers(infos, ownPubKey, nowMs = Date.now()) {
  const own = ownPubKey ? Buffer.from(ownPubKey).subarray(3, 35).toString('hex') : null;
  const seen = new Set();
  for (const raw of infos ?? []) {
    try {
      const outer = typeof raw === 'string' ? JSON.parse(raw) : raw;
      const info  = JSON.parse(outer.agentInfo);
      if (info.isTombstone || !info.url) continue;
      // expiresAt is in microseconds, sent as a string.
      if (info.expiresAt && Number(info.expiresAt) / 1000 < nowMs) continue;
      const agent = Buffer.from(info.agent, 'base64url').subarray(0, 32).toString('hex');
      if (agent !== own) seen.add(agent);
    } catch { /* unreadable entry: not a peer we can count */ }
  }
  return seen.size;
}

const PROGRESS_READS = {
  request:      'get_validation_request_for_data_hash',
  commitments:  'get_commitment_anchor_hashes',
  attestations: 'get_attestations_for_request',
};

// GET /progress?what=peers | request | commitments | attestations [&hash=<b64>]
// Returns { what, count }.
export async function handleProgress(params, res) {
  const what = params.get('what');
  const hash = params.get('hash');
  const fnName = Object.hasOwn(PROGRESS_READS, what ?? '') ? PROGRESS_READS[what] : null;
  if (what !== 'peers' && (!fnName || !hash)) {
    res.writeHead(400);
    res.end(JSON.stringify({ error: 'Need what=peers, or what=request|commitments|attestations with hash' }));
    return;
  }
  try {
    const count = await withSession(async ({ call, peerCount }) => {
      if (what === 'peers') return peerCount();
      const out = await call('attestation', 'attestation_coordinator', fnName, externalHashFromB64(hash));
      return Array.isArray(out) ? out.length : (out ? 1 : 0);
    });
    res.writeHead(200);
    res.end(JSON.stringify({ what, count }));
  } catch (err) {
    console.error('[/progress]', err.message);
    res.writeHead(502);
    res.end(JSON.stringify({ error: err.message }));
  }
}

// ── ExternalHash reconstruction ───────────────────────────────────────────────
// encodeHashToBase64 returns 'u' + base64url(39-byte HoloHash).
// This reverses the encoding to get back the raw Uint8Array usable as a zome payload.
export function externalHashFromB64(b64) {
  const stripped = b64.startsWith('u') ? b64.slice(1) : b64;
  return Buffer.from(stripped, 'base64url');
}

// ── /record numeric-convergence helpers (Unit 2) ────────────────────────────
// numericMatch is a direct port of Python report_to_verdict.match_value:
// produced_value/expected_value are String in the protocol entries, so coerce before comparing.
// Inclusive bounds, NaN => false. A raw-string compare would render every row
// OUTSIDE on the trustworthy surface.
export function numericMatch(value, lower, upper) {
  const s = String(value).replace('%', '').trim();
  if (s === '') return false;            // Python float('') raises -> match_value returns False
  const v = Number(s);
  if (Number.isNaN(v)) return false;
  return lower <= v && v <= upper;
}

export function parseCommittedInterval(expectedValueStr) {
  const m = String(expectedValueStr).match(/\[\s*([-\d.eE+]+)\s*,\s*([-\d.eE+]+)\s*\]/);
  if (!m) return null;
  const lower = Number(m[1]);
  const upper = Number(m[2]);
  if (Number.isNaN(lower) || Number.isNaN(upper)) return null;
  return { lower, upper };
}

// `convergence` is whatever landed in the record's numeric_convergence field:
// an array of rows, an empty array, or the string 'pending'. It is passed in so
// the note can describe what is actually there.
//
// It used to say "see numeric_convergence" unconditionally. That field is empty
// on every path except CORE-Bench, and correctly so - it pairs each validator's
// OWN produced value against the researcher's committed interval, and only
// CORE-Bench has validators that independently produce numbers. The claim demo
// judges free text; the synthetic-study demo posts one shared metrics list to
// all three validators (ai_validator_cma.py -> /commit -> key_metrics), so
// filling the field there would manufacture exactly the numeric agreement this
// sentence disclaims.
//
// So the field was right and the sentence was wrong: it pointed readers at an
// empty array with no way to tell "nothing to compare" from "something broke".
export function executionAgreementNote(level, convergence) {
  const base = `agreement_level='${level}' is independent EXECUTION agreement: all participating `
             + `validators independently produced a result. It is NOT a claim that their numbers `
             + `agree`;
  if (convergence === 'pending') {
    return `${base} — numeric_convergence is pending until the reveal completes.`;
  }
  if (Array.isArray(convergence) && convergence.length > 0) {
    return `${base} — see numeric_convergence.`;
  }
  if (Array.isArray(convergence)) {
    return `${base}. numeric_convergence is empty because this round committed no numeric `
         + `interval for validators to be measured against — empty by construction, not by `
         + `failure. Rounds where validators independently produce numbers (the CORE-Bench `
         + `reproduction) populate it.`;
  }
  return `${base}.`;
}

export function buildNumericConvergence(researcherMetrics, attestationEntries) {
  const intervals = new Map();
  for (const rm of researcherMetrics || []) {
    const iv = parseCommittedInterval(rm.expected_value);
    if (iv) intervals.set(rm.metric_name, iv);
  }
  const rows = [];
  (attestationEntries || []).forEach((att, i) => {
    const km = att?.outcome_summary?.key_metrics ?? [];
    for (const m of km) {
      const iv = intervals.get(m.metric_name);
      if (!iv) continue;
      rows.push({
        validator: i + 1,
        metric: m.metric_name,
        value: m.produced_value,
        lower: iv.lower,
        upper: iv.upper,
        match: numericMatch(m.produced_value, iv.lower, iv.upper),
      });
    }
  });
  return rows;
}

// ── Validator labels (multi-model panel demo) ───────────────────────────────
// A validator may say which AI model formed its verdict. The label rides in the
// attestation's own key_metrics as one extra row named VALIDATOR_MODEL_METRIC,
// so no entry type or integrity rule changes. It is ASSERTED by the validator,
// not checked by anything: a label, not a measurement. buildNumericConvergence
// ignores it because the researcher commits no interval under that name.
export const VALIDATOR_MODEL_METRIC = 'validator_model';

export function validatorModelMetric(model) {
  const label = String(model ?? '').trim().slice(0, 120);
  if (!label) return null;
  return {
    metric_name:      VALIDATOR_MODEL_METRIC,
    produced_value:   label,
    expected_value:   '',
    within_tolerance: true,
  };
}

// One row per revealed attestation: outcome, confidence, and the model label if
// the validator gave one. Order follows the attestation list, not the validator
// numbering used when the round was run.
export function summariseValidators(attestationEntries) {
  return (attestationEntries || []).map((att) => {
    const km = att?.outcome_summary?.key_metrics ?? [];
    const label = km.find((m) => m?.metric_name === VALIDATOR_MODEL_METRIC);
    const out = att?.outcome;
    const outcome = typeof out === 'string' ? out : (out?.type ?? null);
    return {
      outcome,
      confidence: att?.confidence ?? null,
      model: label ? String(label.produced_value) : null,
    };
  });
}
