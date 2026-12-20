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

export async function withSession(fn) {
  const configPath = resolve(__dirname, 'app-config.json');
  if (!existsSync(configPath)) {
    throw new Error('app-config.json not found — run node-setup.mjs first');
  }
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  const { AdminWebsocket, AppWebsocket } = await loadHcClient();

  // Authorise signing credentials for all cells (required by Holochain 0.6.x).
  const admin = await AdminWebsocket.connect({
    url: new URL(`ws://localhost:${ADMIN_PORT}`),
    wsClientOptions: { origin: 'valichord-node' },
    defaultTimeout: 60_000,
  });
  const apps    = await admin.listApps({});
  const appInfo = apps.find(a => a.installed_app_id === config.appId);
  if (!appInfo) throw new Error(`App '${config.appId}' not installed in conductor`);
  for (const cells of Object.values(appInfo.cell_info)) {
    for (const cell of cells) {
      const cellId = cell.value?.cell_id;
      if (cellId) await admin.authorizeSigningCredentials(cellId);
    }
  }
  await admin.client.close();

  const appWs = await AppWebsocket.connect({
    url: new URL(`ws://localhost:${APP_PORT}`),
    token: new Uint8Array(config.token),
    wsClientOptions: { origin: 'valichord-node' },
    defaultTimeout: 120_000,
  });

  const call = (role_name, zome_name, fn_name, payload) =>
    appWs.callZome({ role_name, zome_name, fn_name, payload: deserialize(payload) })
         .then(serialize);

  try {
    return await fn({ call });
  } finally {
    await appWs.client.close();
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
