/**
 * validator-node.mjs — HTTP API for a validator conductor in the
 * decentralised demo.
 *
 * Each validator container runs its own Holochain conductor with its own
 * keypair. This process connects only to the LOCAL conductor (localhost) and
 * exposes a simple HTTP API that ai_validator.py calls to drive one validator's
 * side of the commit-reveal protocol.
 *
 * Endpoints:
 *   GET  /health                   — liveness probe (no auth)
 *   GET  /progress                 — what this node can see (peers, commitments, …)
 *   POST /commit                   — profile + claim + receive_task + seal + extract nonce
 *   POST /reveal                   — submit_attestation (SHA-256 checked at reveal)
 *   POST /create-harmony-record    — check_and_create_harmony_record (governance DNA)
 *
 * State is held in memory keyed by external_hash_b64 (unique per demo run).
 */

import { createServer } from 'node:http';
import {
  withSession, retryOnNetworkError, retryUntilArrived, isNotYetArrived, ensureSealAnnounced, keepLookingForSeals, ensureProfile, readBody, loadHcClient, externalHashFromB64,
  checkNodeKey, capMap, validatorModelMetric, handleProgress,
} from './node-lib.mjs';
import { checkContest } from './contest-check.mjs';

const PORT = parseInt(process.env.NODE_API_PORT || '3001', 10);

// In-memory store: external_hash_b64 → { taskHash, nonce, validationAttestation }
const tasks = new Map();

// Disciplines this node's published profile already covers.
const profiled = [];

const server = createServer(async (req, res) => {
  const parsedUrl = new URL(req.url ?? '/', `http://localhost`);
  const url       = parsedUrl.pathname;

  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-ValiChord-Node-Key');
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

  // Write endpoints require the shared node key when NODE_API_KEY is set.
  // /health stays open as a liveness probe.
  if (req.method === 'POST' && !checkNodeKey(req, res)) return;

  // ── GET /health ─────────────────────────────────────────────────────────────
  if (req.method === 'GET' && url === '/health') {
    res.writeHead(200);
    res.end(JSON.stringify({ status: 'ok', role: 'validator' }));
    return;
  }

  // ── GET /progress ───────────────────────────────────────────────────────────
  // What this node can see right now; the runner polls it instead of sleeping.
  if (req.method === 'GET' && url === '/progress') {
    await handleProgress(parsedUrl.searchParams, res);
    return;
  }

  // ── POST /commit ────────────────────────────────────────────────────────────
  // Runs the full blind commit sequence:
  //   profile (first time only) → claim_study → receive_task →
  //   seal_private_attestation (post_commit → CommitmentAnchor on shared DHT) →
  //   get_private_attestation_for_task (extract nonce for reveal)
  //
  // Body:   { external_hash_b64, verdict: { outcome, confidence, reasoning },
  //           metrics: MetricResult[], discipline? }
  // Returns { ok: true }
  if (req.method === 'POST' && url === '/commit') {
    let body;
    try { body = JSON.parse(await readBody(req)); }
    catch { res.writeHead(400); res.end(JSON.stringify({ error: 'Invalid JSON' })); return; }

    // A judging contest: this node does the check itself, from what the organiser
    // published, and seals its own answer. Any verdict sent along is ignored.
    // Bytes 3 to 35 of the ExternalHash are the SHA-256 of the locked list.
    if (body.contest && body.external_hash_b64) {
      const listHash = externalHashFromB64(body.external_hash_b64).subarray(3, 35).toString('hex');
      const { outcome, reasoning, metrics } = await checkContest(body.contest, listHash);
      body.metrics = metrics;
      body.verdict = { outcome, reasoning, confidence: 'High' };
    }

    if (!body.external_hash_b64 || !body.verdict || !Array.isArray(body.metrics)) {
      res.writeHead(400);
      res.end(JSON.stringify({ error: 'Missing external_hash_b64, verdict, or metrics' }));
      return;
    }

    try {
      const hashBytes = externalHashFromB64(body.external_hash_b64);
      const disc      = body.discipline ?? { type: 'ComputationalBiology' };
      const verdict   = body.verdict;
      // AttestationOutcome uses adjacent-tag serde. Only Reproduced is a unit
      // variant. All others are struct variants that require a content field.
      const details = verdict.reasoning || 'See validator notes';
      const outcome = verdict.outcome === 'Reproduced'
        ? { type: 'Reproduced' }
        : verdict.outcome === 'PartiallyReproduced'
          ? { type: 'PartiallyReproduced', content: { details } }
          : verdict.outcome === 'FailedToReproduce'
            ? { type: 'FailedToReproduce', content: { details } }
            : { type: 'UnableToAssess', content: { reason: details } };
      const conf      = verdict.confidence;
      const agreementLevel = {
        Reproduced:          'ExactMatch',
        PartiallyReproduced: 'DirectionalMatch',
        FailedToReproduce:   'Divergent',
        UnableToAssess:      'UnableToAssess',
      }[verdict.outcome] ?? 'ExactMatch';

      const nowSecs = Math.floor(Date.now() / 1000);

      // This is the public ValidationAttestation — the SAME object is used for
      // both seal and reveal so the SHA-256(msgpack(attestation) || nonce) hash
      // computed at seal time matches the recomputed hash at reveal time.
      const va = {
        request_ref: hashBytes,
        outcome,
        outcome_summary: {
          // Optional model label (multi-model panel demo): one extra row,
          // asserted by this validator, ignored by numeric convergence.
          key_metrics:                 validatorModelMetric(verdict.model)
                                         ? [...body.metrics, validatorModelMetric(verdict.model)]
                                         : body.metrics,
          effect_direction_matches:    null,
          confidence_interval_overlap: null,
          overall_agreement:           agreementLevel,
        },
        time_invested_secs: 0,
        time_breakdown: {
          environment_setup_secs: 0,
          data_acquisition_secs:  0,
          code_execution_secs:    0,
          troubleshooting_secs:   0,
        },
        confidence:          conf,
        deviation_flags:     [],
        computational_resources: {
          personal_hardware_sufficient: true,
          hpc_required:                 false,
          gpu_required:                 false,
          cloud_compute_required:       false,
          estimated_compute_cost_pence: null,
        },
        discipline:             disc,
        commitment_anchor_hash: null,
      };

      let taskHashSerialized = null;
      let nonce              = null;

      await withSession(async ({ call, agentKey }) => {
        // Profile required before claim_study. Published once, then left alone.
        await ensureProfile(call, agentKey, {
          institution:          'ValiChord Demo',
          certification_tier:   'Provisional',
          available:            true,
          max_concurrent_tasks: 4,
          orcid:                null,
          // Every validator this node serves is an AI validator (driven by
          // ai_validator.py). On a dev network — no joining certificate, which is
          // how the demo runs — this self-declared type is the only thing that
          // tells governance to use the AI reputation path (issuer-granted tier,
          // no round-based progression). It was `null` until 2026-10-18, so demo
          // AI validators were progressed as humans. On a credentialed network the
          // certificate decides instead (#8).
          agent_type:           'AutomatedTool',
          person_key:           null,
        }, disc, profiled);

        // Until the ValidationRequest arrives, claim_study returns null (link here,
        // record not) or throws "No ValidationRequest found" (no link yet), or its commit
        // is refused with DepMissingFromDht (link here, the action it needs not yet: about
        // 1 round in 5 when validators commit together). All mean "not yet", so all retry. Inner retry handles transient network errors.
        let claimed = null;
        for (let attempt = 0; attempt < 30 && !claimed; attempt++) {
          if (attempt > 0) await new Promise(r => setTimeout(r, 2000));
          try {
            claimed = await retryOnNetworkError(
              () => call('attestation', 'attestation_coordinator', 'claim_study', hashBytes),
              'claim_study', 3, 3000,
            );
          } catch (err) {
            if (!isNotYetArrived(err)) throw err;
          }
        }
        if (!claimed) throw new Error('claim_study: ValidationRequest not yet gossiped after 60s');

        taskHashSerialized = await call(
          'validator_workspace', 'validator_workspace_coordinator', 'receive_task', {
            request_ref:       hashBytes,
            assigned_at_secs:  nowSecs,
            discipline:        disc,
            deadline_secs:     nowSecs + 86400 * 14,
            validation_focus:  'ComputationalReproducibility',
            time_cap_secs:     3600,
            compensation_tier: { Tier1: { amount_pence: 5000 } },
          },
        );

        // post_commit fires notify_commitment_sealed → CommitmentAnchor on DNA 3.
        await call(
          'validator_workspace', 'validator_workspace_coordinator', 'seal_private_attestation',
          { task_hash: taskHashSerialized, attestation: va },
        );

        // Retrieve nonce from the private entry for use in reveal.
        const privateRecord = await call(
          'validator_workspace', 'validator_workspace_coordinator',
          'get_private_attestation_for_task', taskHashSerialized,
        );
        if (!privateRecord) throw new Error('get_private_attestation_for_task returned null');

        const { decode: msgpackDecode } = await import('@msgpack/msgpack');
        const privB64 = privateRecord?.entry?.Present?.entry?.__bytes ?? null;
        if (!privB64) throw new Error('ValidatorPrivateAttestation entry bytes not found');
        const privateAttestation = msgpackDecode(Buffer.from(privB64, 'base64'));
        nonce = privateAttestation.nonce;

        await ensureSealAnnounced(call, { request_ref: hashBytes, commitment_hash: privateAttestation.commitment_hash });
      });

      tasks.set(body.external_hash_b64, { taskHash: taskHashSerialized, nonce, va });
      capMap(tasks);
      // In the background: the answer below does not wait for it.
      keepLookingForSeals((...a) => withSession(({ call }) => call(...a)), hashBytes)
        .catch(err => console.error('[/commit] looking for seals:', err.message));

      console.log(`[/commit] sealed commitment for ${body.external_hash_b64.slice(0, 20)}…`);
      res.writeHead(200);
      res.end(JSON.stringify({ ok: true, ...(body.contest ? { outcome: verdict.outcome, reasoning: verdict.reasoning } : {}) }));
    } catch (err) {
      console.error('[/commit]', err.message);
      res.writeHead(502);
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  // ── POST /reveal ────────────────────────────────────────────────────────────
  // Calls submit_attestation which recomputes SHA-256(msgpack(attestation) || nonce)
  // in the app's coordinator and verifies it against CommitmentAnchor.commitment_hash.
  //
  // Body:   { external_hash_b64 }
  // Returns { ok: true }
  if (req.method === 'POST' && url === '/reveal') {
    let body;
    try { body = JSON.parse(await readBody(req)); }
    catch { res.writeHead(400); res.end(JSON.stringify({ error: 'Invalid JSON' })); return; }

    const task = tasks.get(body.external_hash_b64);
    if (!task) {
      res.writeHead(400);
      res.end(JSON.stringify({ error: `No committed task for ${body.external_hash_b64}` }));
      return;
    }

    try {
      await withSession(async ({ call }) => {
        await retryUntilArrived(() => call('attestation', 'attestation_coordinator', 'submit_attestation', {
          attestation: task.va,
          nonce:       task.nonce,
        }));
      });

      console.log(`[/reveal] attestation submitted for ${body.external_hash_b64.slice(0, 20)}…`);
      res.writeHead(200);
      res.end(JSON.stringify({ ok: true }));
    } catch (err) {
      console.error('[/reveal]', err.message);
      res.writeHead(502);
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  // ── POST /create-harmony-record ─────────────────────────────────────────────
  // Calls check_and_create_harmony_record on the Governance DHT.
  // Must be called by a participating validator — governance integrity requires
  // the HarmonyRecord author to be listed in participating_validators.
  //
  // Body:   { external_hash_b64 }
  // Returns { harmony_record_hash: string | null }
  if (req.method === 'POST' && url === '/create-harmony-record') {
    let body;
    try { body = JSON.parse(await readBody(req)); }
    catch { res.writeHead(400); res.end(JSON.stringify({ error: 'Invalid JSON' })); return; }

    try {
      const hashBytes = externalHashFromB64(body.external_hash_b64);
      const { encodeHashToBase64 } = await loadHcClient();

      // Retry until attestations have gossiped to this node (up to 60s).
      let harmonyRecordHash = null;
      for (let attempt = 0; attempt < 30 && harmonyRecordHash === null; attempt++) {
        if (attempt > 0) await new Promise(r => setTimeout(r, 2000));
        const result = await withSession(async ({ call }) => {
          return call(
            'governance', 'governance_coordinator',
            'check_and_create_harmony_record', hashBytes,
          );
        });
        harmonyRecordHash = result?.__bytes
          ? encodeHashToBase64(Buffer.from(result.__bytes, 'base64'))
          : null;
        console.log(`[/create-harmony-record] attempt ${attempt + 1}: ${harmonyRecordHash?.slice(0, 20) ?? 'null'}`);
      }

      console.log(`[/create-harmony-record] final hash: ${harmonyRecordHash?.slice(0, 20) ?? 'null'}…`);

      // Read the just-authored record locally (gossip-free on the authoring node)
      // so the runner can display the AUTHORITATIVE outcome/agreement_level
      // instead of recomputing them.
      let recOutcome = null, recAgreement = null;
      if (harmonyRecordHash) {
        try {
          const rec = await withSession(async ({ call }) =>
            call('governance', 'governance_coordinator', 'get_harmony_record', hashBytes));
          const { decode: msgpackDecode } = await import('@msgpack/msgpack');
          const b64 = rec?.entry?.Present?.entry?.__bytes ?? null;
          const hr = b64 ? (msgpackDecode(Buffer.from(b64, 'base64')) ?? {}) : {};
          recOutcome = hr.outcome ?? null;
          recAgreement = hr.agreement_level ?? null;
        } catch (e) {
          console.error('[/create-harmony-record] local record read failed:', e.message);
        }
      }
      res.writeHead(200);
      res.end(JSON.stringify({
        harmony_record_hash: harmonyRecordHash,
        outcome: recOutcome,
        agreement_level: recAgreement,
      }));
    } catch (err) {
      console.error('[/create-harmony-record]', err.message);
      res.writeHead(502);
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  res.writeHead(404);
  res.end(JSON.stringify({ error: 'Not found' }));
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Validator node API → http://0.0.0.0:${PORT}`);
});
