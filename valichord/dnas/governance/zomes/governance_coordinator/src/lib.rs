use hdk::prelude::*;
use std::collections::HashSet;
use valichord_coordinator_utils::{call_other_role_opt, records_for_links};
use governance_integrity::{
    AttestationEvidence, DnaProperties, EntryTypes, GovernanceDecision, HarmonyRecord,
    LinkTypes, ReproducibilityBadge, RequestAuthorship, Supersession, SupersessionReason,
    SupersessionRole, ValidatorReputation,
};
use valichord_shared_types::{
    AttestationOutcome, BadgeType, CertificationTier, Discipline,
    ValidationAttestation, ValidatorAgentType, ValidatorCertification, ValidatorType,
    derive_agreement_level, derive_majority_outcome, evaluate_badge, discipline_tag,
};

// ---------------------------------------------------------------------------
// init() — capability grants for public read functions
// ---------------------------------------------------------------------------
//
// ALL read functions are unrestricted — this DNA is the HTTP Gateway target.
// Write functions are NOT listed here; they are validated by validate() author
// checks (system_coordinator_key). Only the authorised conductor may
// successfully call them.

#[hdk_extern]
pub fn init(_: ()) -> ExternResult<InitCallbackResult> {
    let zome = zome_info()?.name;
    let mut public_fns: HashSet<GrantedFunction> = HashSet::new();
    // force_finalize_round is intentionally NOT listed here — it is a write
    // function (creates a HarmonyRecord) and must not be callable by anonymous
    // HTTP Gateway clients.  Participants call it via the author grant from
    // their own conductor (same-agent cross-DNA call from the attestation cell).
    for fn_name in &[
        "get_harmony_record",
        "get_harmony_record_by_hash",
        "get_harmony_records_by_discipline",
        "get_validator_reputation",
        "get_badges_for_study",
        "get_badges_by_type",
        "get_all_governance_decisions",
        "get_supersessions",
    ] {
        public_fns.insert((zome.clone(), FunctionName::from(*fn_name)));
    }
    // Holochain 0.7.1 (#5820) restructured capability grants: `ZomeCallCapGrant`
    // became `CapGrant { tag, constraint, capability }` and `CapAccess` became
    // `GrantConstraint`. Grants written by 0.7.0 cannot be read by 0.7.1 and must
    // be re-issued, so an existing chain needs a fresh install, not an in-place
    // upgrade.
    create_cap_grant(CapGrant::new_zome_call_grant(
        "public-read".into(),
        GrantConstraint::Unrestricted,
        GrantedFunctions::Listed(public_fns),
    ))?;

    // Register the hourly sweep that finalises timed-out rounds without requiring
    // a live client.  schedule() is idempotent — safe to call on every init.
    // NOTE: init is lazy; the schedule fires only after the cell's first zome call.
    schedule("sweep_timed_out_rounds")?;

    Ok(InitCallbackResult::Pass)
}

// ---------------------------------------------------------------------------
// Input structs
// ---------------------------------------------------------------------------

/// Input for update_validator_reputation — the coordinator derives all other
/// fields from existing reputation records + this delta.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReputationUpdateInput {
    pub validator:           AgentPubKey,
    pub discipline:          Discipline,
    pub outcome:             AttestationOutcome,
    pub time_invested_secs:  u64,
    /// `Human` → round-based tier progression (default).
    /// `AI`    → issuer-granted tier only; `initial_tier` sets the tier on the first call.
    /// `#[serde(default)]` allows callers written before this field was added to omit it
    /// (treated as Human — preserves existing behaviour).
    #[serde(default)]
    pub validator_type:      ValidatorType,
    /// Only used on the first call for an AI validator (when no reputation record exists).
    /// Ignored for Human validators and for AI validators who already have a record.
    /// `None` defaults to `Provisional` if no existing record is found.
    #[serde(default)]
    pub initial_tier:        Option<CertificationTier>,
}

// ---------------------------------------------------------------------------
// Write functions
// ---------------------------------------------------------------------------

// ROUND_TIMEOUT_SECS is now a DNA property (round_timeout_secs in DnaProperties).
// Default: 604800 s (7 days). Set to 0 in test DNA properties to bypass the clock.

// ---------------------------------------------------------------------------
// Cross-DNA call helper
// ---------------------------------------------------------------------------

/// Call a function on the attestation coordinator and decode the response.
///
/// Returns `Ok(None)` on any cross-DNA failure — callers use the None path to
/// abort conservatively without failing the calling function.  Matches the
/// documented design intent: "if the quorum count cannot be determined, return
/// None conservatively — do NOT default to 1."
fn call_attestation_zome_opt<I, O>(fn_name: &str, input: I) -> ExternResult<Option<O>>
where
    I: serde::Serialize + std::fmt::Debug,
    O: serde::de::DeserializeOwned + std::fmt::Debug,
{
    call_other_role_opt("attestation", "attestation_coordinator", fn_name, input)
}

/// Idempotent — called automatically from DNA 3 submit_attestation.
///
/// Algorithm:
///   1. Short-circuit if a HarmonyRecord already exists.
///   2. Fetch attestations from DNA 3.
///   3. Require ≥ num_validators_required attestations (completeness gate).
///   4-7. Delegate to write_harmony_record.
///
/// TOCTOU note: two concurrent last-validator submissions can both pass the
/// idempotency check and each write a HarmonyRecord.  write_harmony_record
/// sorts participating_validators by key bytes before writing, so two concurrent
/// calls that see the *same* set of attestations (regardless of gossip order)
/// produce identical entry content — content-addressing collapses them to the
/// same entry hash, making that case benign.  The remaining risk is two calls
/// that see *different* counts (N vs N+1): they write structurally different
/// entries and the N-validator record's badge may be orphaned.  Proper fix
/// (single-shot finalisation trigger or countersigning) is Phase 1 work.
#[hdk_extern]
pub fn check_and_create_harmony_record(
    request_ref: ExternalHash,
) -> ExternResult<Option<ActionHash>> {
    // 1. Idempotency.
    let anchor_key = anchor_for_request(&request_ref)?;
    let existing = get_links(
        LinkQuery::try_new(anchor_key.clone(), LinkTypes::RequestToHarmonyRecord)?,
        GetStrategy::Network,
    )?;
    if !existing.is_empty() {
        // Already exists — return the existing hash rather than None.
        let existing_hash = existing
            .into_iter()
            .max_by_key(|l| l.timestamp)
            .and_then(|l| l.target.into_action_hash());
        // Badge may be absent if the original write happened via the auto-call path
        // (submit_attestation → check_and_create_harmony_record → get_validation_request…)
        // where the back-call into DNA 3 fails because that cell is already executing
        // submit_attestation (Holochain prevents reentrant same-cell calls).
        // This retry runs from a direct governance call where DNA 3 is free, so it succeeds.
        if let Some(ref h) = existing_hash {
            if let Err(e) = issue_badge_if_missing(&request_ref, h) {
                warn!("check_and_create_harmony_record: badge retry failed: {e}");
            }
        }
        return Ok(existing_hash);
    }

    // 2. Fetch attestations from attestation DNA.
    let attestation_records: Vec<Record> =
        match call_attestation_zome_opt("get_attestations_for_request", request_ref.clone())? {
            Some(records) => records,
            None => return Ok(None),
        };
    if attestation_records.is_empty() {
        return Ok(None);
    }

    // 3. Completeness gate: require all expected attestations before writing.
    // If the quorum count cannot be determined (ValidationRequest not found or
    // cross-DNA call fails), return None conservatively — do NOT default to 1,
    // as that would allow a single attestation to finalise any study.
    let min_validators: u8 =
        match call_attestation_zome_opt("get_num_validators_required", request_ref.clone())? {
            Some(n) => n,
            None => return Ok(None), // Cannot determine quorum — abort conservatively.
        };
    if attestation_records.len() < min_validators as usize {
        return Ok(None);
    }

    // Filter out attestations from warranted agents — a validator who received
    // warrants after claiming should not contribute to a permanent HarmonyRecord.
    //
    // unwrap_or(true) — include on activity-check failure — is intentionally
    // asymmetric with reject_if_warranted() in DNA 3 (which propagates errors).
    // At claim time a validator can retry; here a transient network failure that
    // excludes a legitimate validator could permanently strand a completed round
    // (no automatic retry trigger exists once all attestations are written).
    // Including on failure is the safer default at finalisation time.
    let attestation_records: Vec<Record> = attestation_records
        .into_iter()
        .filter(|r| {
            let author = r.action().author().clone();
            get_agent_activity(author, ChainQueryFilter::new(), ActivityRequest::Full, GetOptions::network())
                .map(|a| a.warrants.is_empty())
                .unwrap_or(true)
        })
        .collect();
    if attestation_records.len() < min_validators as usize {
        return Ok(None); // Not enough unwarranted attestations to meet quorum.
    }

    // Verify every attestation actually belongs to this study.
    // get_attestations_for_request should already enforce this, but an
    // extra check here prevents a forged or mismatched attestation set
    // from being written into a permanent HarmonyRecord.
    //
    // Deserialisation failure returns a hard Err — not Ok(None) — so it is
    // distinguishable from "quorum not yet met".  A None from to_app_option()
    // means the link points to a non-ValidationAttestation entry (DHT corruption),
    // not a gossip delay (missing records are filtered out by records_for_links).
    for r in &attestation_records {
        let att = r.entry()
            .to_app_option::<ValidationAttestation>()
            .map_err(|e| wasm_error!(WasmErrorInner::Guest(
                format!("Attestation deserialisation failed — possible DHT corruption: {e}")
            )))?
            .ok_or_else(|| wasm_error!(WasmErrorInner::Guest(
                "An attestation index link points to a non-ValidationAttestation entry".into()
            )))?;
        if att.request_ref != request_ref {
            return Ok(None); // Forged or mismatched — abort conservatively.
        }
    }

    // 4-7. Assemble and write. min_validators IS the requested cohort size — this
    // path only writes once the full set has reported, so requested == participating
    // here and the record reads "N of N".
    let hash = write_harmony_record(
        request_ref,
        attestation_records,
        anchor_key,
        min_validators as u32,
    )?;
    Ok(Some(hash))
}

/// Force-finalise a stuck round after `round_timeout_secs` (DNA property) have elapsed.
///
/// Called by any participant (researcher, validator, or operator) when a round
/// is stuck because a validator claimed a study and then went dark.  The absent
/// validator's slot should first be freed via `reclaim_abandoned_claim` in DNA 3
/// so a replacement can be found; if no replacement arrives before the timeout,
/// this function closes the round with whatever attestations are present.
///
/// Requires:
///   - No HarmonyRecord already exists (idempotency).
///   - At least one attestation has been submitted.
///   - The ValidationRequest was created ≥ `round_timeout_secs` ago.
///
/// The resulting HarmonyRecord is identical in structure to one created by the
/// normal path. Readers can identify reduced-quorum completion by comparing
/// `participating_validators.len()` against the study's `num_validators_required`.
///
/// Returns None if the conditions above are not met.
#[hdk_extern]
pub fn force_finalize_round(
    request_ref: ExternalHash,
) -> ExternResult<Option<ActionHash>> {
    // 1. Idempotency.
    let anchor_key = anchor_for_request(&request_ref)?;
    let existing = get_links(
        LinkQuery::try_new(anchor_key.clone(), LinkTypes::RequestToHarmonyRecord)?,
        GetStrategy::Network,
    )?;
    if !existing.is_empty() {
        return Ok(None);
    }

    // 2. Fetch attestations and apply min_attestations_for_finalization threshold.
    let attestation_records: Vec<Record> =
        match call_attestation_zome_opt("get_attestations_for_request", request_ref.clone())? {
            Some(records) => records,
            None => return Ok(None),
        };
    if attestation_records.is_empty() {
        return Ok(None);
    }
    let props = DnaProperties::try_from_dna_properties()?;
    let min_required = if props.min_attestations_for_finalization == 0 {
        1u32
    } else {
        props.min_attestations_for_finalization
    };
    if (attestation_records.len() as u32) < min_required {
        return Ok(None);
    }

    // Verify every attestation belongs to this study (same guard as full-quorum path).
    let all_match = attestation_records.iter().all(|r| {
        r.entry()
            .to_app_option::<ValidationAttestation>()
            .ok()
            .flatten()
            .map(|a| a.request_ref == request_ref)
            .unwrap_or(false)
    });
    if !all_match {
        return Ok(None);
    }

    // 3. Check round age via the ValidationRequest's action timestamp.
    // If the VR cannot be found or the call fails, abort conservatively —
    // we cannot verify the round has timed out, so we must not finalise.
    let maybe_vr: Option<Record> = call_attestation_zome_opt(
        "get_validation_request_for_data_hash",
        request_ref.clone(),
    )?
    .flatten(); // call_attestation_zome_opt returns Option<Option<Record>> here
    match maybe_vr {
        Some(vr) => {
            let now = sys_time()?;
            let vr_time = vr.action().timestamp();
            let elapsed_secs = (now.0 - vr_time.0) / 1_000_000;
            if elapsed_secs < props.round_timeout_secs as i64 {
                return Ok(None); // Round has not timed out yet.
            }
            // Age check passed — fall through to write.
        }
        None => return Ok(None), // VR not found — cannot verify age; abort conservatively.
    }

    // 3a. The requested cohort size, for the honest-record field.
    //
    // Fetched the same way the quorum gate fetches it, rather than decoded from the
    // ValidationRequest above, because `ValidationRequest` is an attestation-DNA type
    // and this crate does not depend on that integrity zome.
    //
    // ⚠️ A failure here aborts rather than writing 0. Writing 0 would mean "not
    // recorded", which is exactly the ambiguity this field exists to remove — and it
    // would do so on the ONE path that can produce a short record. Aborting matches
    // how this function already treats a missing ValidationRequest: an unfinalised
    // round can be closed later, a permanently misleading record cannot be fixed.
    let validators_requested: u32 =
        match call_attestation_zome_opt::<ExternalHash, u8>(
            "get_num_validators_required",
            request_ref.clone(),
        )? {
            Some(n) => n as u32,
            None => return Ok(None),
        };

    // 3b. LIVENESS GATE — do not finalise while a validator still holds a live claim.
    //
    // Age is not evidence of abandonment. Reproduction legitimately takes days or
    // weeks, and a validator doing that work emits NO DHT activity between claiming
    // a slot and revealing — so "old" and "abandoned" are indistinguishable by time
    // alone. Without this gate the hourly sweep closes slow-but-healthy rounds and
    // orphans the late attestations permanently, because a HarmonyRecord is
    // immutable: participation is understated forever and the badge tier derived
    // from that count is wrong. See architecture doc, Phase 0 limitation 6.
    //
    // A live StudyClaim is the validator asserting "I hold this slot". It stays
    // live until they reveal or someone explicitly releases it via
    // release_claim / reclaim_abandoned_claim. So "is anyone still working?" is
    // answerable exactly, without guessing from a clock — and the decision to
    // declare a validator absent stays where it belongs: a deliberate, auditable
    // act governed by min_claim_timeout_secs, not an inference by a scheduled job.
    //
    // ⚠️ An idle timeout ("time since the last event for this round") is the
    // obvious-looking alternative and it does NOT work: it fails on precisely the
    // case this protects, because the silent stretch IS the work. Do not swap this
    // for one.
    let claim_records: Vec<Record> =
        match call_attestation_zome_opt("get_claims_for_request", request_ref.clone())? {
            Some(records) => records,
            // Cannot determine who still holds a slot — abort conservatively, the
            // same way the age check above treats a missing ValidationRequest. An
            // open round can still be resolved later; a wrongly-closed one is
            // permanent and publicly wrong.
            None => return Ok(None),
        };
    // get_claims_for_request already filters out released claims, so every record
    // here is a slot someone still holds. A claimant who has revealed has finished,
    // and their claim being un-released is normal — match on the author rather than
    // requiring a release.
    let attested: HashSet<AgentPubKey> = attestation_records
        .iter()
        .map(|r| r.action().author().clone())
        .collect();
    let still_working = claim_records
        .iter()
        .any(|c| !attested.contains(c.action().author()));
    if still_working {
        return Ok(None); // A validator is still on this round — it is not abandoned.
    }

    // Filter out attestations from warranted agents — mirrors the same guard in
    // check_and_create_harmony_record (lines 184-195).  Without this, a validator
    // who received a warrant after claiming would still contribute to the immutable
    // HarmonyRecord on the timeout path, skewing outcome/agreement_level and
    // inflating validator_count for badge evaluation.
    // unwrap_or(true) — include on activity-check failure — same rationale as the
    // normal path: a transient network failure is less harmful than permanently
    // excluding a legitimate validator from an already-reduced-quorum record.
    let attestation_records: Vec<Record> = attestation_records
        .into_iter()
        .filter(|r| {
            let author = r.action().author().clone();
            get_agent_activity(author, ChainQueryFilter::new(), ActivityRequest::Full, GetOptions::network())
                .map(|a| a.warrants.is_empty())
                .unwrap_or(true)
        })
        .collect();
    if (attestation_records.len() as u32) < min_required {
        return Ok(None); // Not enough unwarranted attestations to meet the threshold.
    }

    // 4-7. Assemble and write with whatever attestations are present.
    //
    // ⚠️ THIS is the path the requested count exists for. It writes a record with
    // FEWER validators than were asked for, and until now the shortfall was
    // invisible: the result was indistinguishable from a smaller round that
    // completed in full. Recording the request makes an early close read as
    // "3 of 7" instead of silently as "3".
    let hash = write_harmony_record(
        request_ref,
        attestation_records,
        anchor_key,
        validators_requested,
    )?;
    Ok(Some(hash))
}

/// Core assembly: derive fields, write HarmonyRecord + links, issue badge,
/// update reputations.  Called by both check_and_create_harmony_record
/// (full quorum) and force_finalize_round (reduced quorum after timeout).
///
/// `anchor_key` is pre-computed by the caller (avoiding a redundant
/// `anchor_for_request` call — each call does `path.ensure()` on the DHT).
/// Pair every attestation record with its author, decoding the entry.
///
/// ⚠️ **Every input record MUST appear in the output.** Both callers of
/// `write_harmony_record` gate on `attestation_records.len()` *before* calling —
/// the quorum gate in `check_and_create_harmony_record`, the reduced threshold in
/// `force_finalize_round` — so anything dropped here silently invalidates a gate
/// that has already passed.
///
/// This was a `filter_map` with `.ok().flatten()?` until 2026-08-01. A record whose
/// entry would not decode, or that arrived as `RecordEntry::NotStored` (upstream's
/// own docs: *"the Action has an entry but was stored without it — this can happen
/// when you receive gossip of just an action"*), was dropped without a trace.
///
/// CI caught it as `gold_badge_issued_with_seven_validators`, `left: 6, right: 7`.
/// Both consequences are permanent, because a HarmonyRecord is immutable:
/// participation is understated forever, and the count feeds `evaluate_badge`, so a
/// genuine 7/7 ExactMatch round silently issues **Silver instead of Gold**.
///
/// Erroring is correct, not merely cautious. A missing entry on a public entry type
/// is transient, so the error propagates, the round stays unfinalised, and a later
/// call retries — whereas writing the record commits the undercount forever. This is
/// the principle the `validator_types` comment in the caller already states; the
/// `filter_map` had quietly broken it.
///
/// Split out of `write_harmony_record` so it can be unit-tested without a conductor:
/// nothing here calls a host function.
fn validator_attestation_pairs(
    records: &[Record],
) -> ExternResult<Vec<(AgentPubKey, ValidationAttestation)>> {
    let mut pairs: Vec<(AgentPubKey, ValidationAttestation)> = Vec::with_capacity(records.len());
    for r in records.iter() {
        let att = r
            .entry()
            .to_app_option::<ValidationAttestation>()
            .map_err(|e| wasm_error!(WasmErrorInner::Guest(format!(
                "write_harmony_record: a ValidationAttestation failed to decode ({e}). \
                 Refusing to write an incomplete HarmonyRecord — it is immutable and \
                 the missing validator could never be added."
            ))))?
            .ok_or_else(|| wasm_error!(WasmErrorInner::Guest(
                "write_harmony_record: a ValidationAttestation record carried no entry \
                 (not stored, or not yet fetched). Refusing to write an incomplete \
                 HarmonyRecord — retry once the entry is retrievable.".to_string()
            )))?;
        pairs.push((r.action().author().clone(), att));
    }
    // Belt and braces, and deliberately NOT a debug_assert!: these zomes ship as
    // release wasm, where debug assertions are stripped — so a debug_assert would be
    // a check that cannot fail in the only build that matters, which is the exact
    // defect this function exists to remove. The loop pushes once per input and can
    // only exit early via `?`, so this is structurally unreachable today; it costs
    // one comparison and survives someone "tidying" the loop later.
    if pairs.len() != records.len() {
        return Err(wasm_error!(WasmErrorInner::Guest(format!(
            "write_harmony_record: {} attestations for {} records — refusing to write an \
             incomplete HarmonyRecord. Every input record must be represented; both \
             callers' quorum gates count records, not pairs.",
            pairs.len(),
            records.len()
        ))));
    }
    Ok(pairs)
}


fn write_harmony_record(
    request_ref: ExternalHash,
    attestation_records: Vec<Record>,
    anchor_key: EntryHash,
    // How many validators the ValidationRequest asked for. Both callers already
    // hold this: the quorum gate reads it, and force_finalize_round fetches the
    // ValidationRequest for its age check. Passing it in keeps this function free
    // of cross-DNA calls on the write path.
    validators_requested: u32,
) -> ExternResult<ActionHash> {
    // Build (validator, attestation) pairs in a single pass — guarantees that
    // participating_validators and attestations are always the same length so
    // the zip used for reputation updates is never silently misaligned.
    // Sort by validator key bytes before building the record.
    // Two concurrent calls that see the same attestation set but receive links
    // in different gossip orders would otherwise produce entries with different
    // content (and therefore different entry hashes).  Sorting makes the content
    // deterministic: Holochain's content-addressing then collapses concurrent
    // writes to the same entry hash, making the TOCTOU race on the idempotency
    // link check benign.
    // ⚠️ EVERY record handed in MUST appear in the output. Do not reintroduce a
    // filter here.
    //
    // This was a `filter_map` with `.ok().flatten()?` until 2026-08-01, which
    // silently dropped any record whose entry would not decode or was not stored.
    // Both callers gate on `attestation_records.len()` BEFORE calling — the
    // quorum gate in check_and_create_harmony_record, the reduced threshold in
    // force_finalize_round — and then this narrowed the set afterwards with no
    // re-check, so the count that reached the record was smaller than the count
    // that was approved.
    //
    // CI caught it: gold_badge_issued_with_seven_validators, `left: 6, right: 7`.
    // Two consequences, both permanent, because a HarmonyRecord is immutable:
    // participation is understated forever, and `validator_count` below feeds
    // evaluate_badge — so a genuine 7/7 ExactMatch round silently issues Silver
    // instead of Gold.
    //
    // Erroring is the correct behaviour rather than merely the safe one. A
    // missing entry on a public DHT entry type is transient, so `?` propagates,
    // the round stays unfinalised, and a later call retries — whereas writing
    // the record commits the undercount forever. This is the same principle the
    // validator_types comment below already states; the filter_map above had
    // quietly broken it.
    let pairs = validator_attestation_pairs(&attestation_records)?;

    // Carry each validator's signed action alongside their attestation, so peers can
    // verify participation in validate() (#11). validator_attestation_pairs emits one
    // pair per input record, in input order, and errors otherwise — so zipping with
    // the records BEFORE the sort keeps every action next to its own attestation.
    let mut triples: Vec<(AgentPubKey, ValidationAttestation, AttestationEvidence)> = pairs
        .into_iter()
        .zip(attestation_records.iter())
        .map(|((validator, attestation), record)| {
            let evidence = AttestationEvidence {
                action:      record.action().clone(),
                signature:   record.signature().clone(),
                attestation: attestation.clone(),
            };
            (validator, attestation, evidence)
        })
        .collect();
    triples.sort_by(|(a, _, _), (b, _, _)| a.get_raw_39().cmp(b.get_raw_39()));

    let participating_validators: Vec<AgentPubKey> =
        triples.iter().map(|(v, _, _)| v.clone()).collect();
    let attestation_evidence: Vec<AttestationEvidence> =
        triples.iter().map(|(_, _, e)| e.clone()).collect();
    let attestations: Vec<ValidationAttestation> =
        triples.into_iter().map(|(_, a, _)| a).collect();

    let outcome         = derive_majority_outcome(&attestations);
    let agreement_level = derive_agreement_level(&attestations);

    // Single pass for discipline (first) + max duration — avoids two separate iterations.
    let mut validation_duration_secs: u64 = 0;
    let mut discipline_opt: Option<Discipline> = None;
    for a in &attestations {
        validation_duration_secs = validation_duration_secs.max(a.time_invested_secs);
        if discipline_opt.is_none() {
            discipline_opt = Some(a.discipline.clone());
        }
    }
    let discipline = discipline_opt.ok_or_else(|| wasm_error!(WasmErrorInner::Guest(
        "write_harmony_record called with zero attestations — cannot derive discipline".into()
    )))?;

    // Look up each validator's declared agent type — parallel to participating_validators.
    // Wasm-level errors (host failure, decode error) propagate and fail the entire write —
    // an incomplete HarmonyRecord is immutable and the missing data can never be recovered.
    // Network timeouts within ZomeCallResponse are still mapped to Ok(None) by
    // call_attestation_zome_opt (validator may genuinely have no agent_type set).
    let validator_types: Vec<Option<ValidatorAgentType>> = participating_validators
        .iter()
        .map(|v| call_attestation_zome_opt::<AgentPubKey, ValidatorAgentType>(
            "get_validator_agent_type",
            v.clone(),
        ))
        .collect::<ExternResult<Vec<_>>>()?;

    // Pre-compute before discipline/validators are moved into the struct.
    let disc_anchor    = discipline_anchor(&discipline)?;
    let validator_count = participating_validators.len();

    // #24 and backlog 02: the network's own name, and the researcher's hardware as
    // the validators' signed attestations state it. Peers check both against exactly
    // these sources, so neither is this writer's choice.
    let network_name = DnaProperties::try_from_dna_properties()?.network_name;
    let request_hash = attestation_evidence
        .first()
        .and_then(|ev| ev.attestation.request_action_hash.clone());
    let researcher_hardware = attestation_evidence
        .first()
        .and_then(|ev| ev.attestation.request_researcher_hardware.clone());

    // Write HarmonyRecord entry and indexes.
    // Clone validator_types before moving into the record so the rep update loop can use it.
    let record = HarmonyRecord {
        request_ref: request_ref.clone(),
        outcome,
        agreement_level,
        participating_validators: participating_validators.clone(),
        validator_types: validator_types.clone(),
        validation_duration_secs,
        discipline,                 // moved — no clone
        validators_requested,
        attestation_evidence,
        network_name,
        researcher_hardware,
    };
    let record_hash = create_entry(EntryTypes::HarmonyRecord(record))?;

    create_link(anchor_key, record_hash.clone(), LinkTypes::RequestToHarmonyRecord, ())?;
    create_link(disc_anchor, record_hash.clone(), LinkTypes::DisciplinePath, ())?;

    // Issue badge.  May fail on the auto-call path (submit_attestation → governance →
    // attestation) due to Holochain's reentrant-cell block.  The idempotency retry in
    // check_and_create_harmony_record calls issue_badge_if_missing to repair.
    if let Some(badge_type) = evaluate_badge(&agreement_level, validator_count) {
        if let Err(e) = try_issue_badge(request_ref.clone(), request_hash, record_hash.clone(), badge_type) {
            warn!("write_harmony_record: badge deferred (reentrant call — will retry via issue_badge_if_missing): {e}");
        }
    }

    // Automatic reputation update — runs in two cases:
    //   (a) dev/test mode (system_coordinator_key is empty), or
    //   (b) this cell IS the system coordinator — validate() accepts it and the
    //       auto-update runs as a side-effect of write_harmony_record.
    // In production deployments where a separate reputation service writes updates
    // via update_validator_reputation(), this block is skipped (the current agent is
    // not the coordinator) and the explicit update path is used instead.
    let coord_props = DnaProperties::try_from_dna_properties()?;
    let current_agent_str = agent_info()?.agent_initial_pubkey.to_string();
    if coord_props.system_coordinator_key.is_empty()
        || current_agent_str == coord_props.system_coordinator_key
    {
        // Use participating_validators + attestations (both sorted from pairs) so the
        // validator key and their assessment data are always aligned after the sort.
        // attestation_records is in original gossip order and would mismatch after sort.
        // validator_types[i] is parallel to participating_validators[i] (same sort order).
        for ((validator, attestation), vtype_opt) in participating_validators.iter()
            .zip(attestations.iter())
            .zip(validator_types.iter())
        {
            // Human vs AI, and an AI validator's tier, come from the issuer-signed
            // joining certificate the validator's profile carries (#8, 2026-10-17).
            // Until then this read the SELF-DECLARED agent_type and always passed
            // `initial_tier: None` — on the stated assumption that AI validators
            // "should already have an issuer-created record", which nothing ever
            // created. So every AI validator sat at Provisional whatever the issuer
            // granted, and one that never set agent_type was progressed as a human.
            // Falls back to the self-declared type only if the lookup fails. Errors
            // are swallowed, not propagated: this loop is a side effect whose result
            // is already ignored, and `?` here would roll back the HarmonyRecord
            // itself over a reputation detail.
            let certification = call_attestation_zome_opt::<AgentPubKey, Option<ValidatorCertification>>(
                "get_validator_certification",
                validator.clone(),
            )
            .ok()
            .flatten()
            .flatten();
            let (vt, initial_tier) = match certification {
                Some(c) => (c.validator_type, Some(c.tier)),
                None => match vtype_opt {
                    Some(ValidatorAgentType::AutomatedTool) => (ValidatorType::AI, None),
                    _ => (ValidatorType::Human, None),
                },
            };
            let _ = _update_reputation_internal(
                validator.clone(),
                attestation.discipline.clone(),
                attestation.outcome.clone(),
                attestation.time_invested_secs,
                vt,
                initial_tier, // used only to create an AI validator's first record
            );
        }
    }

    Ok(record_hash)
}

/// Record a governance vote outcome on-chain.
///
/// Only the system_coordinator_key agent may write GovernanceDecision
/// entries — validate() enforces the authorship check.  The entry is
/// immutable after creation (validate() blocks updates and deletes).
#[hdk_extern]
pub fn create_governance_decision(
    input: GovernanceDecision,
) -> ExternResult<ActionHash> {
    let hash = create_entry(EntryTypes::GovernanceDecision(input))?;
    // Index under a global anchor for bulk retrieval.
    let anchor = decisions_anchor()?;
    create_link(anchor, hash.clone(), LinkTypes::AllDecisions, ())?;
    Ok(hash)
}

/// Update a validator's reputation record.
///
/// Only the system_coordinator_key agent may call this successfully — the
/// validate() callback enforces the authorship check on-chain.
#[hdk_extern]
pub fn update_validator_reputation(
    input: ReputationUpdateInput,
) -> ExternResult<ActionHash> {
    _update_reputation_internal(
        input.validator,
        input.discipline,
        input.outcome,
        input.time_invested_secs,
        input.validator_type,
        input.initial_tier,
    )
}

// ---------------------------------------------------------------------------
// Read functions (unrestricted — HTTP Gateway targets)
// ---------------------------------------------------------------------------

/// Look up the HarmonyRecord for a given ValidationRequest.
#[hdk_extern]
pub fn get_harmony_record(
    request_ref: ExternalHash,
) -> ExternResult<Option<Record>> {
    let anchor = anchor_for_request(&request_ref)?;
    let links = get_links(
        LinkQuery::try_new(anchor, LinkTypes::RequestToHarmonyRecord)?,
        GetStrategy::Network,
    )?;
    // max_by_key(timestamp) is deterministic under concurrent gossip;
    // last() is DHT-order-dependent and unreliable under concurrent writes.
    match links.iter().max_by_key(|l| l.timestamp) {
        Some(link) => {
            let target = link
                .target
                .clone()
                .into_action_hash()
                .ok_or(wasm_error!(WasmErrorInner::Guest(
                    "Invalid RequestToHarmonyRecord link target".into()
                )))?;
            get(target, GetOptions::network())
        }
        None => Ok(None),
    }
}

/// Fetch a HarmonyRecord directly by its ActionHash.
///
/// Complement to `get_harmony_record` (which looks up by request_ref / data hash).
/// Useful when a caller already holds the ActionHash — e.g. from a capability slot
/// link target — and wants to verify the record content without a path lookup.
#[hdk_extern]
pub fn get_harmony_record_by_hash(
    action_hash: ActionHash,
) -> ExternResult<Option<Record>> {
    get(action_hash, GetOptions::network())
}

// ---------------------------------------------------------------------------
// Supersession (protocol-backlog 01, 2026-10-19)
// ---------------------------------------------------------------------------

#[derive(Serialize, Deserialize, Debug)]
pub struct SupersedeInput {
    /// The older HarmonyRecord.
    pub superseded:  ActionHash,
    /// The newer HarmonyRecord.
    pub superseding: ActionHash,
    pub reason:      SupersessionReason,
    /// The role the caller makes the link in. Peers check it is true.
    pub asserted_as: SupersessionRole,
}

/// Link a newer HarmonyRecord to an older one. Neither record changes; the link is
/// permanent. See `governance_integrity::Supersession` for who may make it and
/// what it does and does not mean.
///
/// As the researcher, this fetches the caller's own signed ValidationRequest action
/// from the Attestation DNA (same agent, author grant) and carries it as proof —
/// the action only, never the entry.
#[hdk_extern]
pub fn supersede_harmony_record(input: SupersedeInput) -> ExternResult<ActionHash> {
    let me = agent_info()?.agent_initial_pubkey;
    let researcher_proof = match input.asserted_as {
        SupersessionRole::Validator => None,
        SupersessionRole::Researcher => {
            let mut proof = None;
            for hr_hash in [&input.superseded, &input.superseding] {
                let Some(request_hash) = request_action_hash_of(hr_hash)? else { continue };
                let Some(rec) = call_attestation_zome_opt::<ActionHash, Option<Record>>(
                    "get_validation_request",
                    request_hash,
                )?
                .flatten()
                else {
                    continue;
                };
                if rec.action().author() == &me {
                    proof = Some(RequestAuthorship {
                        action:    rec.action().clone(),
                        signature: rec.signature().clone(),
                    });
                    break;
                }
            }
            Some(proof.ok_or_else(|| wasm_error!(WasmErrorInner::Guest(
                "supersede_harmony_record: you did not make the ValidationRequest behind \
                 either record, so you cannot link them as the researcher"
                    .into()
            )))?)
        }
    };
    let s = Supersession {
        superseded:  input.superseded.clone(),
        superseding: input.superseding.clone(),
        reason:      input.reason,
        asserted_as: input.asserted_as,
        researcher_proof,
    };
    let s_hash = create_entry(EntryTypes::Supersession(s))?;
    create_link(input.superseded, s_hash.clone(), LinkTypes::SupersededBy, ())?;
    create_link(input.superseding, s_hash.clone(), LinkTypes::Supersedes, ())?;
    Ok(s_hash)
}

/// The ValidationRequest action hash a HarmonyRecord's validators stated.
fn request_action_hash_of(hr_hash: &ActionHash) -> ExternResult<Option<ActionHash>> {
    let Some(rec) = get(hr_hash.clone(), GetOptions::network())? else { return Ok(None) };
    let hr: Option<HarmonyRecord> = rec.entry().to_app_option().ok().flatten();
    Ok(hr.and_then(|hr| {
        hr.attestation_evidence
            .first()
            .and_then(|ev| ev.attestation.request_action_hash.clone())
    }))
}

#[derive(Serialize, Deserialize, Debug)]
pub struct SupersessionsOf {
    /// Supersessions naming this record as the OLDER one — newer attempts.
    pub superseded_by: Vec<Record>,
    /// Supersessions naming this record as the NEWER one — earlier attempts.
    pub supersedes:    Vec<Record>,
}

/// Both directions for one HarmonyRecord. A reader of either record sees the whole
/// story; neither record changes. Public read.
#[hdk_extern]
pub fn get_supersessions(record: ActionHash) -> ExternResult<SupersessionsOf> {
    let by = get_links(
        LinkQuery::try_new(record.clone(), LinkTypes::SupersededBy)?,
        GetStrategy::Network,
    )?;
    let of = get_links(
        LinkQuery::try_new(record, LinkTypes::Supersedes)?,
        GetStrategy::Network,
    )?;
    Ok(SupersessionsOf {
        superseded_by: records_for_links(by)?,
        supersedes:    records_for_links(of)?,
    })
}

/// Return all HarmonyRecords indexed under a discipline path.
#[hdk_extern]
pub fn get_harmony_records_by_discipline(
    discipline: Discipline,
) -> ExternResult<Vec<Record>> {
    let anchor = discipline_anchor(&discipline)?;
    let links = get_links(
        LinkQuery::try_new(anchor, LinkTypes::DisciplinePath)?,
        GetStrategy::Network,
    )?;
    records_for_links(links)
}

/// Return the most recent ValidatorReputation record for a given validator.
///
/// Uses the `total_validations` count encoded as 8 big-endian bytes in the
/// link tag to find the highest-count record deterministically.  This avoids
/// a race condition where two concurrent reputation updates written in the
/// same DHT gossip batch could cause `.last()` to return a stale record
/// depending on non-deterministic gossip ordering.
///
/// Links written before this scheme (empty or short tags) are treated as
/// count = 0 and will always lose to any tagged link.
#[hdk_extern]
pub fn get_validator_reputation(
    validator: AgentPubKey,
) -> ExternResult<Option<Record>> {
    let links = get_links(
        LinkQuery::try_new(validator, LinkTypes::ValidatorToReputation)?,
        GetStrategy::Network,
    )?;
    // Find the link whose tag encodes the highest total_validations count.
    let best = links.iter().max_by_key(|l| reputation_link_count(l));
    match best {
        Some(link) => {
            let target = link
                .target
                .clone()
                .into_action_hash()
                .ok_or(wasm_error!(WasmErrorInner::Guest(
                    "Invalid ValidatorToReputation link target".into()
                )))?;
            get(target, GetOptions::network())
        }
        None => Ok(None),
    }
}

/// Extract the total_validations count from a ValidatorToReputation link tag.
///
/// Tags are written as 8 big-endian bytes of the `u64` total_validations.
/// Old links (written before this scheme) have empty or short tags and
/// return 0, ensuring they sort below any tagged link.
fn reputation_link_count(link: &Link) -> u64 {
    let tag = link.tag.as_ref();
    if tag.len() >= 8 {
        if let Ok(bytes) = tag[..8].try_into() {
            return u64::from_be_bytes(bytes);
        }
    }
    0
}

/// Return all ReproducibilityBadge records of a given type across all studies.
///
/// Uses the BadgePath index (written by check_and_create_harmony_record).
/// Useful for analytics: "how many Gold badges have been issued globally?".
#[hdk_extern]
pub fn get_badges_by_type(badge_type: BadgeType) -> ExternResult<Vec<Record>> {
    let anchor = badge_type_anchor(&badge_type)?;
    let links = get_links(
        LinkQuery::try_new(anchor, LinkTypes::BadgePath)?,
        GetStrategy::Network,
    )?;
    records_for_links(links)
}

/// Return all GovernanceDecision records (insertion order).
#[hdk_extern]
pub fn get_all_governance_decisions(_: ()) -> ExternResult<Vec<Record>> {
    let anchor = decisions_anchor()?;
    let links = get_links(
        LinkQuery::try_new(anchor, LinkTypes::AllDecisions)?,
        GetStrategy::Network,
    )?;
    records_for_links(links)
}

/// Return all badges linked from a study_ref.
#[hdk_extern]
pub fn get_badges_for_study(
    study_ref: ExternalHash,
) -> ExternResult<Vec<Record>> {
    let links = get_links(
        LinkQuery::try_new(study_ref, LinkTypes::StudyToBadge)?,
        GetStrategy::Network,
    )?;
    records_for_links(links)
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/// Compute the DHT anchor entry hash for a given request_ref.
///
/// Path format: "request.{hex_encoded_core_32_bytes}"
fn anchor_for_request(request_ref: &ExternalHash) -> ExternResult<EntryHash> {
    use std::fmt::Write as FmtWrite;
    let mut hex = String::with_capacity(64);
    for b in request_ref.get_raw_32() {
        write!(hex, "{:02x}", b).ok();
    }
    let path = Path::from(format!("request.{}", hex))
        .typed(LinkTypes::RequestToHarmonyRecord)?;
    path.ensure()?;
    path.path_entry_hash()
}

/// Compute the DHT anchor entry hash for a badge-type path.
fn badge_type_anchor(badge_type: &BadgeType) -> ExternResult<EntryHash> {
    let tag = match badge_type {
        BadgeType::GoldReproducible   => "gold",
        BadgeType::SilverReproducible => "silver",
        BadgeType::BronzeReproducible => "bronze",
        BadgeType::FailedReproduction => "failed",
    };
    let path = Path::from(format!("badge.{}", tag)).typed(LinkTypes::BadgePath)?;
    path.ensure()?;
    path.path_entry_hash()
}

/// Compute the DHT anchor entry hash for the global decisions index.
fn decisions_anchor() -> ExternResult<EntryHash> {
    let path = Path::from("decisions.all").typed(LinkTypes::AllDecisions)?;
    path.ensure()?;
    path.path_entry_hash()
}

/// Compute the DHT anchor entry hash for a discipline path.
fn discipline_anchor(discipline: &Discipline) -> ExternResult<EntryHash> {
    let path = Path::from(format!("harmony.{}", discipline_tag(discipline)))
        .typed(LinkTypes::DisciplinePath)?;
    path.ensure()?;
    path.path_entry_hash()
}

/// Issue a badge for `request_ref` if no complete badge exists yet.
///
/// Handles two edge-case failure modes left by a prior try_issue_badge call:
///
/// • Partial badge (StudyToBadge link exists, BadgePath link missing): repairs the
///   BadgePath link in-place — no new badge entry is created, so nothing is duplicated.
///   This can happen if try_issue_badge committed the first link but then the conductor
///   crashed or the DHT write for the second link was rejected.
///
/// • Missing badge (no StudyToBadge link): full creation via try_issue_badge with one
///   retry on transient cross-DNA call failure (Err return from try_issue_badge).
///
/// No-ops ONLY when the quorum doesn't meet a badge threshold (a correct outcome).
///
/// ⚠️ Returns `Err` — it does NOT no-op — when the HarmonyRecord or the
/// ValidationRequest cannot be fetched or decoded. Those are transient and
/// repairable, and silently succeeding on them is what left rounds permanently badge-less. The caller treats `Err` as a warning, so
/// the round still finalises; the failure is simply no longer invisible.
fn issue_badge_if_missing(
    request_ref: &ExternalHash,
    record_hash: &ActionHash,
) -> ExternResult<()> {
    let badge_links = get_links(
        LinkQuery::try_new(request_ref.clone(), LinkTypes::StudyToBadge)?,
        GetStrategy::Network,
    )?;
    if !badge_links.is_empty() {
        // StudyToBadge exists — verify BadgePath was also written.
        // It can be absent if try_issue_badge was interrupted after the first create_link.
        if let Some(badge_hash) = badge_links[0].target.clone().into_action_hash() {
            if let Some(badge_record) = get(badge_hash.clone(), GetOptions::network())? {
                if let Ok(Some(badge)) = badge_record.entry().to_app_option::<ReproducibilityBadge>() {
                    let type_anchor = badge_type_anchor(&badge.badge_type)?;
                    let path_links = get_links(
                        LinkQuery::try_new(type_anchor.clone(), LinkTypes::BadgePath)?,
                        GetStrategy::Network,
                    )?;
                    let already_indexed = path_links.iter().any(|l| {
                        l.target.clone().into_action_hash()
                            .map(|h| h == badge_hash)
                            .unwrap_or(false)
                    });
                    if !already_indexed {
                        create_link(type_anchor, badge_hash, LinkTypes::BadgePath, ())?;
                    }
                }
            }
        }
        return Ok(());
    }
    // ⚠️ This fetch is genuinely REMOTE, and a miss here used to be silent.
    //
    // The HarmonyRecord is authored by whichever validator's reveal met quorum,
    // while this repair usually runs on a *different* agent — so a miss is ordinary,
    // not exotic. Until 2026-08-01 both this and the decode below did
    // `return Ok(())`, which meant: no badge issued, no error, no log, and the
    // caller still returning Some(harmony_hash). A repair function that declines to
    // repair and reports success. Nothing upstream could tell, and the badge tests'
    // retry loops only re-READ badges, so one miss left the round permanently
    // badge-less no matter how many times they retried.
    //
    // Erroring is safe here and does not fail the round: the sole caller is
    // `if let Err(e) = issue_badge_if_missing(..) { warn!(..) }`, so the
    // HarmonyRecord hash is still returned and finalisation still succeeds — the
    // failure just stops being invisible, and the round can be repaired by calling
    // again once the record is retrievable.
    let Some(record) = get(record_hash.clone(), GetOptions::network())? else {
        return Err(wasm_error!(WasmErrorInner::Guest(format!(
            "issue_badge_if_missing: HarmonyRecord {record_hash:?} not retrievable — badge \
             NOT issued. This is usually transient (the record is authored by another \
             agent); call check_and_create_harmony_record again to repair."
        ))));
    };
    let Some(harmony) = record
        .entry()
        .to_app_option::<HarmonyRecord>()
        .map_err(|e| wasm_error!(WasmErrorInner::Guest(
            format!("HarmonyRecord decode failed in issue_badge_if_missing: {e}")
        )))?
    else {
        // Same class as the miss above: the record exists but carried no entry, so
        // the badge tier cannot be determined. Not a "no badge earned" case — that
        // is decided by evaluate_badge below, on data we actually have.
        return Err(wasm_error!(WasmErrorInner::Guest(format!(
            "issue_badge_if_missing: HarmonyRecord {record_hash:?} carried no entry — badge \
             NOT issued. Retry once the entry is retrievable."
        ))));
    };
    let validator_count = harmony.participating_validators.len();
    // Not a diagnostic case: no badge is the CORRECT outcome below the Bronze
    // threshold. Logged at debug so it can be told apart from the failure above,
    // which looks identical from outside.
    let Some(badge_type) = evaluate_badge(&harmony.agreement_level, validator_count) else {
        debug!(
            "issue_badge_if_missing: no badge earned ({:?}, {} validators) — correct, not a failure",
            harmony.agreement_level, validator_count
        );
        return Ok(());
    };
    let request_hash = harmony
        .attestation_evidence
        .first()
        .and_then(|ev| ev.attestation.request_action_hash.clone());
    // Retry once — try_issue_badge returns Err when the ValidationRequest cannot be
    // read (cell busy on first attempt, or the record has not arrived yet).
    let result = try_issue_badge(
        request_ref.clone(), request_hash.clone(), record_hash.clone(), badge_type.clone(),
    );
    if result.is_err() {
        return try_issue_badge(request_ref.clone(), request_hash, record_hash.clone(), badge_type);
    }
    result
}

/// Write a ReproducibilityBadge entry and its two index links.
///
/// The badge goes to the author of the request the round's validators answered:
/// `request_hash` is the hash they each signed, which peers checked against their
/// commitment. Looking the study up by its data hash instead let a second, copied
/// submission collect the badge (found 2026-12-27).
///
/// Returns Err if that request cannot be read yet — the caller can retry.
/// Mis-attributing a badge to a validator pubkey is worse than skipping issuance.
fn try_issue_badge(
    request_ref: ExternalHash,
    request_hash: Option<ActionHash>,
    record_hash: ActionHash,
    badge_type: BadgeType,
) -> ExternResult<()> {
    // validate() refuses a HarmonyRecord whose attestations do not state this.
    let request_hash = request_hash.ok_or_else(|| wasm_error!(WasmErrorInner::Guest(
        "try_issue_badge: the round's attestations do not name their ValidationRequest".into()
    )))?;
    let issued_to: AgentPubKey = call_attestation_zome_opt::<_, Option<Record>>(
        "get_validation_request",
        request_hash,
    )?
    .flatten()
    .ok_or_else(|| wasm_error!(WasmErrorInner::Guest(
        "try_issue_badge: the ValidationRequest is not readable yet (attestation cell busy, \
         or the record has not arrived)".into()
    )))?
    .action()
    .author()
    .clone();
    let type_anchor = badge_type_anchor(&badge_type)?;
    let badge = ReproducibilityBadge {
        study_ref:          request_ref.clone(),
        issued_to,
        badge_type,
        harmony_record_ref: record_hash,
    };
    let badge_hash = create_entry(EntryTypes::ReproducibilityBadge(badge))?;
    create_link(request_ref, badge_hash.clone(), LinkTypes::StudyToBadge, ())?;
    create_link(type_anchor, badge_hash, LinkTypes::BadgePath, ())?;
    Ok(())
}

/// Internal reputation update — creates a new ValidatorReputation entry that
/// supersedes the previous one (links accumulate; highest count wins).
///
/// AI validators bypass round-based progression entirely: if a reputation record
/// already exists, its hash is returned unchanged; if none exists, an initial
/// record is created with `initial_tier` (defaulting to Provisional).
///
/// The link tag encodes `total_validations` as 8 big-endian bytes so that
/// `get_validator_reputation` can find the correct record by max-tag rather
/// than relying on gossip-ordering (.last()), which is non-deterministic
/// when two updates arrive in the same DHT batch.
fn _update_reputation_internal(
    validator: AgentPubKey,
    discipline: Discipline,
    outcome: AttestationOutcome,
    time_invested_secs: u64,
    validator_type: ValidatorType,
    initial_tier: Option<CertificationTier>,
) -> ExternResult<ActionHash> {
    // AI validators use issuer-granted tier only — no round-based progression.
    if validator_type == ValidatorType::AI {
        let links = get_links(
            LinkQuery::try_new(validator.clone(), LinkTypes::ValidatorToReputation)?,
            GetStrategy::Network,
        )?;
        if let Some(link) = links.iter().max_by_key(|l| reputation_link_count(l)) {
            // Existing record — return its hash; tier is frozen.
            return link
                .target
                .clone()
                .into_action_hash()
                .ok_or_else(|| wasm_error!(WasmErrorInner::Guest(
                    "Invalid ValidatorToReputation link target".into()
                )));
        }
        // No record yet — create the initial reputation with the issuer-granted tier.
        let tier = initial_tier.unwrap_or(CertificationTier::Provisional);
        let rep = ValidatorReputation {
            validator: validator.clone(),
            discipline,
            total_validations:      0,
            successful_validations: 0,
            agreement_rate:         0.0,
            avg_time_secs:          0,
            tier,
            person_key: None,
        };
        let rep_hash = create_entry(EntryTypes::ValidatorReputation(rep))?;
        let tag = LinkTag::new(0u64.to_be_bytes().to_vec());
        create_link(validator, rep_hash.clone(), LinkTypes::ValidatorToReputation, tag)?;
        return Ok(rep_hash);
    }

    // Human validators: fetch existing reputation if any, using max-tag for correctness.
    let links = get_links(
        LinkQuery::try_new(validator.clone(), LinkTypes::ValidatorToReputation)?,
        GetStrategy::Network,
    )?;

    let is_success = matches!(
        &outcome,
        AttestationOutcome::Reproduced | AttestationOutcome::PartiallyReproduced { .. }
    );

    // (total_validations, successful_validations, agreement_rate, avg_time_secs, tier)
    let (total_validations, successful_validations, agreement_rate, avg_time_secs, tier) =
        if let Some(link) = links.iter().max_by_key(|l| reputation_link_count(l)) {
            let target = link
                .target
                .clone()
                .into_action_hash()
                .ok_or(wasm_error!(WasmErrorInner::Guest(
                    "Invalid ValidatorToReputation link target".into()
                )))?;
            if let Some(record) = get(target, GetOptions::network())? {
                if let Some(existing) = record
                    .entry()
                    .to_app_option::<ValidatorReputation>()
                    .ok()
                    .flatten()
                {
                    let new_total = existing.total_validations + 1;
                    // Use the stored integer count directly — avoids floating-point
                    // reconstruction drift: (rate * total) as u32 truncates incorrectly,
                    // e.g. 2/3 → 0.666 * 3 = 1.999 → 1, losing a success permanently.
                    let new_successes =
                        existing.successful_validations + if is_success { 1 } else { 0 };
                    let new_rate = new_successes as f64 / new_total as f64;
                    let new_avg = (existing.avg_time_secs * existing.total_validations as u64
                        + time_invested_secs)
                        / new_total as u64;
                    let new_tier = cert_tier(new_total, new_rate);
                    (new_total, new_successes, new_rate, new_avg, new_tier)
                } else {
                    let s = if is_success { 1 } else { 0 };
                    (1, s, initial_rate(&outcome), time_invested_secs, CertificationTier::Provisional)
                }
            } else {
                let s = if is_success { 1 } else { 0 };
                (1, s, initial_rate(&outcome), time_invested_secs, CertificationTier::Provisional)
            }
        } else {
            let s = if is_success { 1 } else { 0 };
            (1, s, initial_rate(&outcome), time_invested_secs, CertificationTier::Provisional)
        };

    let rep = ValidatorReputation {
        validator: validator.clone(),
        discipline,
        total_validations,
        successful_validations,
        agreement_rate,
        avg_time_secs,
        tier,
        person_key: None,
    };
    let rep_hash = create_entry(EntryTypes::ValidatorReputation(rep))?;
    // Encode total_validations as 8 big-endian bytes in the link tag so
    // get_validator_reputation can find the highest-count record without
    // relying on non-deterministic gossip ordering.
    let tag = LinkTag::new(total_validations.to_be_bytes().to_vec());
    create_link(
        validator,
        rep_hash.clone(),
        LinkTypes::ValidatorToReputation,
        tag,
    )?;
    Ok(rep_hash)
}

fn initial_rate(outcome: &AttestationOutcome) -> f64 {
    match outcome {
        AttestationOutcome::Reproduced | AttestationOutcome::PartiallyReproduced { .. } => 1.0,
        _ => 0.0,
    }
}

fn cert_tier(total: u32, rate: f64) -> CertificationTier {
    // Placeholder thresholds — to be calibrated with real-world data.
    if total >= 25 && rate >= 0.80 {
        CertificationTier::Certified
    } else if total >= 10 && rate >= 0.60 {
        CertificationTier::Advanced
    } else if total >= 3 {
        CertificationTier::Standard
    } else {
        CertificationTier::Provisional
    }
}

// ---------------------------------------------------------------------------
// Scheduled sweep — closes stuck rounds without a live client
// ---------------------------------------------------------------------------

/// Hourly background sweep that finalises validation rounds whose timeout has
/// elapsed but whose last validator went offline before triggering finalization.
///
/// Algorithm:
///   1. Read all completed HarmonyRecords to discover which disciplines are
///      active on this DHT instance.
///   2. For each discipline, fetch all ValidationAttestation records from the
///      attestation DNA and collect unique request_refs.
///   3. Call force_finalize_round for each — it is idempotent (returns None if
///      already finalised) and enforces the timeout gate internally, so no study
///      is closed prematurely.
///
/// Limitation: studies in a discipline where NO round has EVER completed will
/// not appear in step 1 and therefore will not be swept.  This is acceptable
/// for the current phase; a global "active studies" index is Phase 1 work.
///
/// The function is infallible: any error causes a silent no-op and the schedule
/// continues running on the next tick.  If the function call itself panics,
/// Holochain drops the schedule automatically — the conductor log will show the
/// reason.
#[hdk_extern(infallible)]
fn sweep_timed_out_rounds(schedule: Option<Schedule>) -> Option<Schedule> {
    let hourly = Some(Schedule::Persisted("0 0 * * * * *".into()));

    // Seed invocation (called from init() with None) — return the schedule
    // without doing any work.  The first real sweep runs on the next hourly tick.
    // Without this guard the seed fires immediately after init(), while the
    // calling agent's local DHT already holds their attestation, and the sweep
    // can write the HarmonyRecord before a direct force_finalize_round call.
    if schedule.is_none() {
        return hourly;
    }

    // Step 1: fetch all known study request_refs from the global PendingStudiesPath
    // index.  This index is written by submit_validation_request for every study
    // regardless of discipline, so Discipline::Other studies are now covered.
    let request_refs: Vec<ExternalHash> = match call_attestation_zome_opt(
        "get_pending_request_refs",
        (),
    ) {
        Ok(Some(refs)) => refs,
        _ => return hourly, // attestation cell not ready — skip this tick
    };

    // Step 2: attempt finalization for each candidate study.
    // force_finalize_round is idempotent (returns Ok(None) for already-done or
    // not-yet-timed-out studies) and handles all precondition checks internally.
    for request_ref in request_refs {
        let _ = force_finalize_round(request_ref);
    }

    hourly
}

// ---------------------------------------------------------------------------
// Unit tests — no conductor required
// ---------------------------------------------------------------------------
//
// These run natively (`cargo test -p governance_coordinator --lib`) because
// `validator_attestation_pairs` calls no host functions. That matters: the bug
// it guards was found by a 7-conductor sweettest that takes over two hours and
// only fails when a record happens to arrive without its entry. A deterministic
// unit test costs milliseconds and fails every time.

#[cfg(test)]
mod tests {
    use super::*;
    use valichord_shared_types::{
        AgreementLevel, AttestationConfidence, AttestationOutcome, ComputationalResources,
        OutcomeSummary, TimeBreakdown,
    };

    fn attestation() -> ValidationAttestation {
        ValidationAttestation {
            request_ref: ExternalHash::from_raw_36(vec![0u8; 36]),
            outcome: AttestationOutcome::Reproduced,
            outcome_summary: OutcomeSummary {
                key_metrics: vec![],
                effect_direction_matches: Some(true),
                confidence_interval_overlap: None,
                overall_agreement: AgreementLevel::ExactMatch,
            },
            time_invested_secs: 1,
            time_breakdown: TimeBreakdown {
                environment_setup_secs: 0,
                data_acquisition_secs: 0,
                code_execution_secs: 0,
                troubleshooting_secs: 0,
            },
            confidence: AttestationConfidence::High,
            deviation_flags: vec![],
            computational_resources: ComputationalResources {
                personal_hardware_sufficient: true,
                hpc_required: false,
                gpu_required: false,
                cloud_compute_required: false,
                estimated_compute_cost_pence: None,
            },
            discipline: Discipline::ComputationalBiology,
            commitment_anchor_hash: None,
            reproduction_bundle_hash: None,
            request_num_validators: None, // stamped by submit_attestation
            request_created_at: None,
            hardware: None,
            request_action_hash: None,
            request_researcher_hardware: None,
            hash_algorithm: None,
        }
    }

    /// Build a Record whose entry slot we control.
    ///
    /// `RecordEntry::NotStored` is not a contrived value — it is upstream's own
    /// name for "the Action has an entry but was stored without it… you receive
    /// gossip of just an action", which is exactly what arrives under load and
    /// exactly what the old `filter_map` discarded in silence.
    fn record_with(entry: RecordEntry<Entry>) -> Record {
        let action = Action {
            header: ActionHeader {
                author: AgentPubKey::from_raw_36(vec![1u8; 36]),
                timestamp: Timestamp(0),
                action_seq: 1,
                prev_action: Some(ActionHash::from_raw_36(vec![2u8; 36])),
            },
            data: ActionData::Create(CreateData {
                entry_type: EntryType::App(AppEntryDef {
                    entry_index: 0.into(),
                    zome_index: 0.into(),
                    visibility: EntryVisibility::Public,
                }),
                entry_hash: EntryHash::from_raw_36(vec![3u8; 36]),
            }),
        };
        Record::new(
            SignedHashed::with_presigned(HoloHashed::from_content_sync(action), Signature([0u8; 64])),
            entry,
        )
    }

    fn present() -> Record {
        let entry = Entry::App(
            AppEntryBytes(SerializedBytes::try_from(attestation()).unwrap()),
        );
        record_with(RecordEntry::Present(entry))
    }

    #[test]
    fn every_decodable_record_is_paired() {
        let records = vec![present(), present(), present()];
        let pairs = validator_attestation_pairs(&records).expect("all decodable");
        assert_eq!(pairs.len(), 3, "every input record must be represented");
    }

    /// THE REGRESSION TEST. Before 2026-08-01 this returned 2 pairs for 3 records
    /// and no error, so a caller that had already passed a quorum gate on 3 wrote
    /// an immutable HarmonyRecord claiming 2 participants.
    #[test]
    fn a_record_without_its_entry_is_an_error_not_a_silent_drop() {
        let records = vec![present(), record_with(RecordEntry::NotStored), present()];

        let err = validator_attestation_pairs(&records)
            .expect_err("a record whose entry is absent must abort the write");

        let msg = format!("{err:?}");
        assert!(
            msg.contains("Refusing to write an incomplete HarmonyRecord"),
            "must fail for the documented reason, not incidentally: {msg}"
        );
    }

    /// `Hidden` and `NA` are the other ways an entry can be absent. Neither should
    /// be silently dropped either — the point is that ANY absence aborts, not that
    /// one specific variant was special-cased.
    #[test]
    fn other_absent_entry_variants_also_abort() {
        for variant in [RecordEntry::Hidden, RecordEntry::NA] {
            let records = vec![present(), record_with(variant)];
            assert!(
                validator_attestation_pairs(&records).is_err(),
                "an absent entry must abort regardless of which RecordEntry variant it is"
            );
        }
    }
}

// ===========================================================================
// TEST-ONLY IMMUTABILITY TRIPWIRE HOOK
// ===========================================================================
//
// Compiled ONLY under `--features test_utils`. Absent from every production
// build, packed only to `workdir-test/`, and caught by `./check-no-test-hooks.sh`
// if it ever reaches a committed bundle.
//
// WHY IT EXISTS. `validate()` in governance_integrity refuses deletes of
// HarmonyRecord, GovernanceDecision and ReproducibilityBadge (lines 431-460).
// Until 2026-08-03 nothing could fail if those three arms were removed. What
// looked like coverage were three Tryorama tests asserting only that "no delete
// function exists in the coordinator API" — an API-surface check that says
// nothing about whether the integrity zome would refuse a delete, and which
// passes just as happily against a DNA with no guards at all.
//
// The gap surfaced while auditing the Tryorama suite for retirement: those
// three tests were the *only* thing naming these guards, and they were about to
// be deleted along with the suite. The guards are the reason a HarmonyRecord is
// a permanent public record rather than a retractable claim — the whole point
// of publishing one.
//
// See `sweettest_integration/tests/immutability_tripwire.rs`.

#[cfg(feature = "test_utils")]
#[hdk_extern]
pub fn test_force_delete_entry(hash: ActionHash) -> ExternResult<ActionHash> {
    delete_entry(hash)
}

// ---------------------------------------------------------------------------
// HarmonyRecord forgery tripwire — test builds only (issue #11)
// ---------------------------------------------------------------------------
//
// write_harmony_record always attaches genuine evidence, so the integrity zome's
// evidence check can never be reached by a forged record through the production
// API. This hook writes a caller-supplied HarmonyRecord directly — standing in for
// a node running a modified coordinator, which is exactly the attacker #11
// describes. See `sweettest_integration/tests/harmony_record_forgery.rs`.

#[cfg(feature = "test_utils")]
#[hdk_extern]
pub fn test_force_create_harmony_record(record: HarmonyRecord) -> ExternResult<ActionHash> {
    create_entry(EntryTypes::HarmonyRecord(record))
}

// Supersession forgery tripwire — test builds only (protocol-backlog 01). Same
// reason: supersede_harmony_record only ever attaches the caller's own genuine
// request proof, so a forged role or proof can reach validate() only this way.
// See `sweettest_integration/tests/supersession_forgery.rs`.
#[cfg(feature = "test_utils")]
#[hdk_extern]
pub fn test_force_create_supersession(s: Supersession) -> ExternResult<ActionHash> {
    create_entry(EntryTypes::Supersession(s))
}

// Writes a supersession index link with caller-chosen base and target, standing in
// for a modified coordinator that points the index at the wrong record.
#[cfg(feature = "test_utils")]
#[derive(Serialize, Deserialize, Debug)]
pub struct ForceLinkInput {
    pub base:        ActionHash,
    pub target:      ActionHash,
    pub superseding: bool,
}

#[cfg(feature = "test_utils")]
#[hdk_extern]
pub fn test_force_create_supersession_link(input: ForceLinkInput) -> ExternResult<ActionHash> {
    let lt = if input.superseding { LinkTypes::Supersedes } else { LinkTypes::SupersededBy };
    create_link(input.base, input.target, lt, ())
}
