# Testing ValiChord

ValiChord is tested at four layers. Everything above the conductor-free unit tests runs against real Holochain conductors — there are no mocked network or DHT interactions anywhere in the test stack.

| Layer | Suite | Tool | Count | What it proves |
| :--- | :--- | :--- | :--- | :--- |
| Unit | `valichord/shared_types` + coordinators | `cargo test` | 38, conductor-free (35 + 3) | Pure outcome functions (`derive_majority_outcome`, `derive_agreement_level`, `evaluate_badge`), joining-certificate tier grants, the commitment encoding, the hardware-digest check, `validator_attestation_pairs` |
| Integration | `valichord/sweettest_integration/` | Sweettest (Rust, native conductor) | 94 | Zome logic, validation rules, cross-DNA calls, badge issuance |
| Membrane | `sweettest_integration/tests/membrane_proof.rs` | Sweettest + real Ed25519 issuer | 6 | DNA 3's credentialed membrane — the only tests that do NOT use the dev bypass; since v0.6.6 one check runs at genesis, in every peer's `validate()` and in `init()`, so a bad proof is rejected at install |
| Immutability + forgery | `immutability_tripwire.rs`, `harmony_record_forgery.rs`, `validator_tier_forgery.rs`, `reveal_phase_forgery.rs`, `supersession_forgery.rs`, `duplicate_request.rs` (in `sweettest_integration/tests/`) | Sweettest + `--features test_utils` | 20 (15 + 1 + 1 + 1 + 1 + 1) | That the integrity zomes REJECT forbidden updates and deletes, forged HarmonyRecords, self-assigned validator tiers, an early RevealOpen marker or a mis-pointed researcher reveal, and supersession links made in a role their author does not hold; and that a copied submission does not take over a study |
| Browser E2E | `valichord-ui/tests/e2e/` | Playwright + real conductor | 6 | The real Svelte UI driving real zome calls in a real browser |
| Performance | `valichord/wind-tunnel/` | Wind-Tunnel (Rust) | 5 scenarios | Throughput, DHT propagation latency, load behaviour |

**Totals: 164 automated tests, none skipped — 120 sweettest (including 20 tripwire/forgery tests and 6 membrane-proof), 38 Rust unit, 6 Playwright browser e2e. All run in CI on every push to `main` and every PR into it that changes code** (documentation-only changes skip the matrix — see `paths-ignore` in `tests.yml`). Counted from the source on 2026-10-27; the 38 unit tests were also run that day (35 + 3 passed).

> **The Tryorama suite (TypeScript, 92 tests) was retired on 2026-08-03**, not lost. Upstream `@holochain/tryorama` is unmaintained and will not support Holochain 0.7. Roughly 69 of its tests were already duplicated in sweettest; every unique one was ported and run green *before* the suite was deleted. That audit found three guards with no working coverage at all — the conflict-of-interest rule, DNA 2's cross-agent privacy, and `link_agent_identity`'s signature checks — each now covered by a test that has been **seen to fail**. The headline count drops because a suite of duplicates was removed, not because coverage did.

⚠️ **Counts here are derived from the source, not from memory.** The retired suite was quoted as "97 passing" for months while the source declared 98 then 92, and eleven tests across two culls turned out to pass on *"function not found"* — asserting against zome functions that were never written. A test count is only worth as much as the last time somebody checked it against the files.

> **ValiChord has been demonstrated running as a real multi-node network.** Integration tests launch up to 7 independent Holochain conductors — each with its own agent identity, source chain, and DHT participation — executing the full blind commit-reveal protocol and producing a Harmony Record on a shared live DHT. This is not a simulation: each conductor is an independent process with separate state, communicating over a real peer-to-peer network. The constraint is infrastructure RAM, not architecture.

---

## Running the suites

Build and pack the hApp first (see the [README Quickstart](README.md#-quickstart--clone-to-passing-tests)), then:

```bash
# Unit — pure outcome functions, < 1 s
cargo test -p valichord_shared_types                  # from valichord/ — 35 tests
cargo test -p governance_coordinator                  #  3 tests

# Sweettest (100 tests across these six; separate Cargo workspace — native conductor deps)
# Use ./run-sweettest.sh, not a hand-rolled `| grep -v`: under memory pressure
# SQLCipher ENOMEM spam splices into the MIDDLE of a result line, and an
# exclusive filter deletes the result along with the noise. The script keeps the
# raw log and cross-checks named results against cargo's own summary.
cd valichord
./run-sweettest.sh attestation
./run-sweettest.sh governance
./run-sweettest.sh researcher_repository
./run-sweettest.sh validator_workspace
./run-sweettest.sh security
./run-sweettest.sh membrane_proof

# Immutability tripwires + forgery tests (19 tests; well over an hour — the CI job took ~90 min
# on 2026-10-19 before supersession_forgery was added) — need their own build, because no
# production coordinator exposes update_entry or delete_entry (or a way to write a forged record).
cd valichord && ./build-test-dnas.sh
VALICHORD_DNA_DIR=../workdir-test ./run-sweettest.sh immutability_tripwire
VALICHORD_DNA_DIR=../workdir-test ./run-sweettest.sh harmony_record_forgery
VALICHORD_DNA_DIR=../workdir-test ./run-sweettest.sh validator_tier_forgery
VALICHORD_DNA_DIR=../workdir-test ./run-sweettest.sh reveal_phase_forgery
VALICHORD_DNA_DIR=../workdir-test ./run-sweettest.sh supersession_forgery
VALICHORD_DNA_DIR=../workdir-test ./run-sweettest.sh duplicate_request

# Browser e2e (6 tests, ~1.5 min once built; needs the packed hApp + chromium)
cd valichord-ui && npm install
npx playwright install --with-deps chromium           # one-time
npm run test:e2e

# Wind-Tunnel performance scenarios
cd valichord/wind-tunnel
cargo run -p validation_request_throughput -- --agents 4 --duration 60
```

Before any conductor-based run, kill stale conductors: `pkill -x holochain; pkill -x lair-keystore; sleep 2` (use `-x`, not `-f`: `-f` also matches the shell running the command and kills it).

In CI (`.github/workflows/tests.yml`): five jobs run on every push to `main` and every PR into it that touches code — a dependency-free supply-chain guard (`no-test-hooks`, seconds), the conductor-free `unit` job, the browser e2e job, the sweettest suite as **six** parallel matrix legs (one per test binary), and the `tripwire` job, which runs the immutability tripwires plus the four forgery tests against the `test_utils` build. Since 2026-10-17 the e2e job builds and packs the hApp from source rather than testing the committed `valichord/workdir/valichord.happ`, so a stale committed bundle can no longer pass or fail it by accident (the bundles Oracle and the Docker demo run are refreshed by the separate **Repack bundles** workflow).

---

## Coverage inventory

### Commit-reveal protocol

- Full blind commit-reveal protocol end-to-end across all four DNAs
- Cross-DNA post_commit chain: DNA 2 seal (generates nonce + SHA-256 commitment_hash) → DNA 3 notify (CommitmentAnchor carries hash) → phase open
- Full symmetric commit-reveal: researcher `lock_researcher_result` (DNA 1) → `publish_researcher_commitment` (DNA 3 hash only) → `reveal_researcher_result` (DNA 3, hash-verified) → `ResearcherReveal` on DHT for comparison against validator outputs
- Reveal enforcement proven by test: a real-nonce reveal passes hash verification, and a verdict altered between sealing and reveal is rejected with a hash mismatch (security sweettests S7/S8, added v0.6.0)
- DHT-poll-driven phase transitions (CommitmentAnchor → PhaseMarker)
- Commit phase state detection — `check_all_commitments_sealed` verified at partial and full threshold
- Mixed outcome HarmonyRecord assembly — Divergent agreement level from split validator results

### Identity, membrane, and privacy

- Real Ed25519 membrane proof verification — issuer-signed proofs accepted, forged signatures rejected at install (genesis), and checked again by every peer in `validate()` (v0.6.6, #37)
- Privacy across agents — private attestations are not readable by peers
- Validator tier forgery (v0.6.6, #8) — a `ValidatorProfile` whose `certification_tier` differs from what its joining certificate grants is refused by peers (`validator_tier_forgery.rs`)
- Author key enforcement on GovernanceDecision. (HarmonyRecords and badges have no fixed writer: any participating validator may write them, and peers check the evidence they carry. `ValidatorReputation`, like GovernanceDecision, may be written only by `system_coordinator_key` — or by anyone when that key is empty, as on dev/test networks.)
- HarmonyRecord forgery (v0.6.6, #11) — a record whose validators' signed attestations do not back its participants, outcome, agreement level or cohort size (`validators_requested`) is refused by peers; a short record only after `round_timeout_secs` (`harmony_record_forgery.rs`)
- Reveal-phase forgery (2026-10-19, #51/#53) — a RevealOpen marker that lists fewer than `num_validators_required` committed validators, and a researcher reveal that does not name the study's real ValidationRequest and an earlier researcher commitment for the same study, are refused by peers (`reveal_phase_forgery.rs`; it runs on a dev-bypass network, so the credentialed-only checks — that the revealer authored both — are not exercised there)
- Supersession forgery (2026-10-19, protocol-backlog 01) — a link between two HarmonyRecords made by someone outside both rounds, or claiming a role its author does not hold, is refused by peers; the production path for both roles is the positive control (`supersession_forgery.rs`)

### Immutability

- Immutability enforcement on ValidationAttestation, CommitmentAnchor, PhaseMarker, ResearcherResultCommitment, ResearcherReveal, PreRegisteredProtocol, and StudyClaim (v0.6.0)
- Delete-immutability proven by forcing the deletes (`immutability_tripwire.rs`): deletes of HarmonyRecord, GovernanceDecision, ReproducibilityBadge, ValidationRequest, ValidationAttestation, StudyClaim, ValidatorPrivateAttestation and PreRegisteredProtocol are rejected by `validate()`; a `LockedResult` delete is rejected in `OpenAudit` mode and allowed in `Gdpr` mode. (An API-level "no delete function exists" check proves nothing — it passes against a DNA with no guards at all — which is why these tests force the write.)

### Study lifecycle

- Validator self-assignment (`StudyClaim`) — validators claim studies from the queue via `claim_study(request_ref)`; coordinator enforces capacity and duplicate checks; integrity zome's `validate()` enforces conflict-of-interest (same institution as researcher → rejected); `release_claim` frees the slot while preserving the audit record
- Dropout recovery — `reclaim_abandoned_claim` frees a slot held by a validator who has gone dark (any participant, after configurable timeout); `force_finalize_round` closes a stuck round after 7 days subject to `min_attestations_for_finalization` (governance DNA property — set equal to panel size for ≤4-validator panels, one lower for larger panels), and only once no validator still holds a live claim (`live_claim_blocks_force_finalize` / `released_claim_allows_force_finalize`). The HarmonyRecord it writes is visibly reduced-quorum: it records `validators_requested` beside the participant count ("k of n")
- Deliberate abstention (v0.6.0) — a validator can record a reasoned recusal as a first-class immutable private entry, distinct from simply never showing up
- Reproducibility badge issuance (Gold/Silver/Bronze/Failed thresholds), including the 7-validator GoldReproducible round

### Indexes and discovery

- Validator discovery by discipline via real path index
- `InstitutionPath` index — validators indexed by institution for conflict-of-interest detection (`get_validators_for_institution`)
- `DisciplinePath` attestation index — attestations indexed by discipline for cross-study analytics (`get_attestations_for_discipline`)
- BadgePath cross-study analytics index — written at badge issuance, queryable by type via `get_badges_by_type`
- Difficulty assessment storage and retrieval via DifficultyPath link index
- `get_validation_request_for_data_hash` — resolves ValidationRequest from study path anchor by data hash
- Source-chain list queries (`get_all_studies`, `get_all_tasks`, `get_all_private_attestations`) using type-safe deserialization filter — no hardcoded ZomeIndex
- Governance decision creation, multi-record listing, and author enforcement

### Security guards

- Duplicate attestation rejection, duplicate commitment rejection, researcher commitment idempotency
- Reclaim timeout floor enforcement; `force_finalize_round` conservative abort
- Self-claim prevention (researcher cannot validate own study — no dev bypass)
- Researcher reveal authorisation
- PhaseMarker write idempotency (TOCTOU-safe)
- Deterministic link resolution (all `links.last()` → `max_by_key(timestamp)`)
- O(N) DHT round-trip elimination in claim functions

### Browser E2E (valichord-ui)

- Playwright drives the real Svelte UI against a live conductor (no mocks): connection bootstrap via URL-hash injection (the Holochain Launcher channel), validator profile creation through the UI form, validation request submission through the researcher form, pending-request rendering, zome-seeded data rendering, governance view
- One throwaway conductor per run (`tests/e2e/setup/conductor-manager.ts`), installed with the dev-mode membrane-proof bypass; hybrid seeding via a Node-side AppWebsocket client
- Caught a real production bug on its first run: a Svelte-mangled `pattern` attribute silently blocked every form submission

### Performance (Wind-Tunnel)

- `validation_request_throughput` — CommitmentAnchor write throughput
- `phase_observation_latency` — commit → RevealOpen DHT lag
- `concurrent_reveal_throughput` — full round under N-agent load
- `dht_sync_lag` — cross-agent entry propagation (live 3-conductor run: median ≈ 185 ms)
- `kitsune_dht_propagation` — raw Kitsune2 substrate baseline (prototype)
- Separate Cargo workspace (same isolation pattern as sweettest); live multi-conductor runs are a local/well-resourced-machine activity — CI gates on compile + unit tests (see `valichord/wind-tunnel/README.md`)
