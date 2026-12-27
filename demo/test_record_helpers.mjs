// demo/test_record_helpers.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  numericMatch, parseCommittedInterval, buildNumericConvergence, executionAgreementNote,
  validatorModelMetric, summariseValidators, countReachablePeers, retryUntilArrived,
  ensureSealAnnounced, ensureProfile, keepLookingForSeals,
} from './node-lib.mjs';

test('numericMatch ports Python match_value: coercion + inclusive bounds', () => {
  assert.equal(numericMatch('0.9158', 0.9148, 0.9167), true);
  assert.equal(numericMatch('91.58%', 0.9148, 0.9167), false); // % strip => 91.58, out of band
  assert.equal(numericMatch('  0.9148  ', 0.9148, 0.9167), true); // whitespace + exactly on lower bound (inclusive)
  assert.equal(numericMatch('0.9167', 0.9148, 0.9167), true);     // exactly on upper bound (inclusive)
  assert.equal(numericMatch('not-a-number', 0, 1), false);
  assert.equal(numericMatch('', -0.01, 0.01), false); // empty string is not a match even when interval contains 0
  assert.equal(numericMatch('   ', -1, 1), false);     // whitespace-only too
});

test('parseCommittedInterval reads "[l, u] (basis)"; null on malformed', () => {
  assert.deepEqual(parseCommittedInterval('[0.9148, 0.9167] (explicit_tolerance)'), { lower: 0.9148, upper: 0.9167 });
  assert.equal(parseCommittedInterval('no brackets here'), null);
});

test('buildNumericConvergence pairs validator values to researcher interval', () => {
  const researcherMetrics = [{ metric_name: 'AUC', expected_value: '[0.9148, 0.9167] (x)', produced_value: '0.9158' }];
  const atts = [
    { outcome_summary: { key_metrics: [{ metric_name: 'AUC', produced_value: '0.9158' }] } },
    { outcome_summary: { key_metrics: [{ metric_name: 'AUC', produced_value: '0.5000' }] } },
  ];
  const rows = buildNumericConvergence(researcherMetrics, atts);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], { validator: 1, metric: 'AUC', value: '0.9158', lower: 0.9148, upper: 0.9167, match: true });
  assert.equal(rows[1].match, false);
});

test('buildNumericConvergence empty attestations => [] (pre-reveal)', () => {
  assert.deepEqual(buildNumericConvergence([{ metric_name: 'AUC', expected_value: '[0,1] (x)' }], []), []);
});

test('executionAgreementNote names the level and disclaims numeric agreement', () => {
  const note = executionAgreementNote('ExactMatch');
  assert.match(note, /ExactMatch/);
  assert.match(note, /NOT a claim that/i);
});

// The note used to end "see numeric_convergence" on every record, including the
// ones where that field is an empty array. It is empty on every path except
// CORE-Bench, and correctly so, which made a correct record look like a broken
// one. These four pin the note to what the field actually holds.
test('executionAgreementNote points at numeric_convergence only when it has rows', () => {
  const rows = [{ validator: 1, metric: 'AUC', value: '0.9158', lower: 0.9148, upper: 0.9167, match: true }];
  assert.match(executionAgreementNote('ExactMatch', rows), /see numeric_convergence/);
});

test('executionAgreementNote explains an empty numeric_convergence', () => {
  const note = executionAgreementNote('ExactMatch', []);
  assert.doesNotMatch(note, /see numeric_convergence/);
  assert.match(note, /empty by construction, not by failure/);
});

test('executionAgreementNote reports the pending sentinel as pending', () => {
  const note = executionAgreementNote('ExactMatch', 'pending');
  assert.match(note, /pending/);
  assert.doesNotMatch(note, /empty by construction/);
});

test('executionAgreementNote still disclaims numeric agreement in every case', () => {
  for (const c of [undefined, [], 'pending', [{ match: true }]]) {
    assert.match(executionAgreementNote('Divergent', c), /NOT a claim that their numbers/i);
    assert.match(executionAgreementNote('Divergent', c), /Divergent/);
  }
});

test('validatorModelMetric builds a label row; empty model gives null', () => {
  assert.deepEqual(validatorModelMetric('z-ai/glm-5.3:free'), {
    metric_name: 'validator_model', produced_value: 'z-ai/glm-5.3:free',
    expected_value: '', within_tolerance: true,
  });
  assert.equal(validatorModelMetric(''), null);
  assert.equal(validatorModelMetric(null), null);
  assert.equal(validatorModelMetric('x'.repeat(500)).produced_value.length, 120);
});

test('summariseValidators reads outcome, confidence and model label', () => {
  const atts = [
    { outcome: { type: 'Reproduced' }, confidence: 'High',
      outcome_summary: { key_metrics: [{ metric_name: 'slope', produced_value: '2.4' },
                                       { metric_name: 'validator_model', produced_value: 'gemini-flash-latest' }] } },
    { outcome: { type: 'FailedToReproduce', content: { details: 'd' } }, confidence: 'Medium',
      outcome_summary: { key_metrics: [] } },
  ];
  assert.deepEqual(summariseValidators(atts), [
    { outcome: 'Reproduced', confidence: 'High', model: 'gemini-flash-latest' },
    { outcome: 'FailedToReproduce', confidence: 'Medium', model: null },
  ]);
  assert.deepEqual(summariseValidators(null), []);
});

test('the model label never enters numeric convergence', () => {
  const researcher = [{ metric_name: 'slope', expected_value: '[2.0, 3.0] (x)' }];
  const atts = [{ outcome_summary: { key_metrics: [
    { metric_name: 'slope', produced_value: '2.5' },
    { metric_name: 'validator_model', produced_value: 'some-model' }] } }];
  const rows = buildNumericConvergence(researcher, atts);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].metric, 'slope');
});

test('countReachablePeers skips itself, tombstones, expired and unreachable agents', () => {
  const now = 1_000_000;                       // ms
  const key = (n) => Buffer.alloc(32, n);
  const info = (n, extra = {}) => JSON.stringify({ agentInfo: JSON.stringify({
    agent: key(n).toString('base64url'), url: 'http://relay/x', isTombstone: false,
    expiresAt: String((now + 1000) * 1000), ...extra,
  }) });
  const own = Buffer.concat([Buffer.alloc(3), key(1), Buffer.alloc(4)]); // 39-byte HoloHash
  const infos = [
    info(1), info(2), info(2), info(3),
    info(4, { isTombstone: true }), info(5, { url: null }),
    info(6, { expiresAt: String((now - 1000) * 1000) }), 'not json',
  ];
  assert.equal(countReachablePeers(infos, own, now), 2);
  assert.equal(countReachablePeers(undefined, own, now), 0);
});

test('retryUntilArrived waits for missing data, and only for that', async () => {
  // The message Holochain 0.7.2 gave when validators committed together.
  const late = 'Source chain error: The commit could not be completed but may be retried: DepMissingFromDht([AnyDhtHash(uhCkk)])';
  let calls = 0;
  const flaky = async () => { if (++calls < 3) throw new Error(late); return 'ok'; };
  assert.equal(await retryUntilArrived(flaky, 5, 0), 'ok');
  assert.equal(calls, 3);

  calls = 0;
  await assert.rejects(retryUntilArrived(async () => { calls++; throw new Error('Commitment mismatch'); }, 5, 0), /mismatch/);
  assert.equal(calls, 1);

  calls = 0;
  await assert.rejects(retryUntilArrived(async () => { calls++; throw new Error(late); }, 3, 0), /DepMissing/);
  assert.equal(calls, 3);
});

test('a lost "I have sealed" notice is written again, and a second one is never needed', async () => {
  const sealed = { request_ref: 1, commitment_hash: 2 };
  const seen = [];
  const answers = ['may be retried: DepMissingFromDht', null];
  await ensureSealAnnounced(async (...a) => { seen.push(a); const e = answers.shift(); if (e) throw new Error(e); }, sealed, 5, 0);
  assert.equal(seen.length, 2);
  assert.deepEqual(seen[1], ['attestation', 'attestation_coordinator', 'notify_commitment_sealed', sealed]);

  // Already there: the normal case. One call, no error.
  for (const msg of ['Validator has already submitted a commitment for this study', 'Cannot commit after the reveal phase has opened']) {
    let calls = 0;
    await ensureSealAnnounced(async () => { calls++; throw new Error(msg); }, sealed, 5, 0);
    assert.equal(calls, 1);
  }
  // Never silent: if it cannot be written, the caller hears about it.
  await assert.rejects(ensureSealAnnounced(async () => { throw new Error('nope'); }, sealed, 2, 0), /notice could not be written: nope/);
});

test('ensureProfile publishes once, again only for a new discipline or a changed profile', async () => {
  const bio = { type: 'ComputationalBiology' }, judging = { type: 'Other', content: 'Judging' };
  const profile = { institution: 'Demo', agent_type: 'AutomatedTool' };
  const decode = buf => JSON.parse(buf.toString());
  let stored = null, published = [];
  const call = async (_role, _zome, fn, payload) => {
    if (fn === 'publish_validator_profile') { stored = payload; published.push(payload); return null; }
    assert.equal(fn, 'get_validator_profile'); assert.equal(payload, 'me');
    return stored && { entry: { Present: { entry: { __bytes: Buffer.from(JSON.stringify(stored)).toString('base64') } } } };
  };
  let known = [];
  const ensure = (d, p = profile) => ensureProfile(call, 'me', p, d, known, decode);

  assert.equal(await ensure(bio), true);
  assert.equal(await ensure(bio), false);
  assert.equal(await ensure(judging), true);               // keeps the first discipline
  assert.deepEqual(published[1].disciplines, [bio, judging]);
  known = [];                                              // the node program restarts
  assert.equal(await ensure(judging), false);
  assert.equal(await ensure(bio), false);
  known = [];                                              // the profile itself changed
  assert.equal(await ensure(bio, { ...profile, institution: 'New' }), true);
  assert.deepEqual(published[2], { ...profile, institution: 'New', disciplines: [bio] });
  assert.equal(published.length, 3);
});

test('after sealing, a node keeps looking until the round opens', async () => {
  const slept = [], answers = [false, new Error('network'), true];
  const call = async (...a) => { assert.equal(a[2], 'open_reveal_if_sealed'); const x = answers.shift(); if (x instanceof Error) throw x; return x; };
  assert.equal(await keepLookingForSeals(call, 'ref', [1, 2, 3, 4], async ms => { slept.push(ms); }), true);
  assert.deepEqual(slept, [1, 2, 3]);
});

test('a node with an older bundle stops looking at once', async () => {
  let asked = 0;
  const call = async () => { asked++; throw new Error("Attempted to call a zome function that doesn't exist"); };
  assert.equal(await keepLookingForSeals(call, 'ref', [1, 1, 1], async () => {}), false);
  assert.equal(asked, 1);
});
