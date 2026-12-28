//! DUPLICATE-STUDY TRIPWIRE — added 2026-12-27
//!
//! submit_validation_request refuses a second request for a data hash, but that is
//! coordinator code: a member running altered coordinators has the same DNA hash and
//! can write one anyway. Every reader used to follow the LATEST request, so a copy
//! took over the study: the next seal pointed at the copy, the reveal never opened,
//! and a badge issued afterwards went to the copier.
//!
//! The copy is written through `test_force_submit_copy` (attestation_coordinator,
//! `--features test_utils`). Run with the tripwire bundles:
//!
//! ```text
//! ./build-test-dnas.sh
//! cd sweettest_integration
//! VALICHORD_DNA_DIR=../workdir-test cargo test --test duplicate_request -- --test-threads=1
//! ```
//!
//! ⚠️ Not covered: a copy whose link is backdated to before the real one. Only an
//! integrity change can stop that.

use governance_integrity::ReproducibilityBadge;
use valichord_sweettest::*;

async fn commit(conductor: &SweetConductor, app: &ValiChordApp, request_ref: ExternalHash) {
    let _: () = conductor
        .call(
            &app.attestation_zome(),
            "notify_commitment_sealed",
            CommitmentSealedInput { request_ref, commitment_hash: vec![0u8; 32] },
        )
        .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_copied_submission_does_not_take_over_a_study() {
    let mut conductors =
        SweetConductorBatch::from_config_rendezvous(3, SweetConductorConfig::rendezvous(true)).await;
    let dnas = dnas_with_roles().await;
    let apps: Vec<ValiChordApp> = conductors
        .setup_app("valichord", &dnas)
        .await
        .unwrap()
        .into_inner()
        .into_iter()
        .map(ValiChordApp::from_sweet_app)
        .collect();
    let (alice, bob) = (&apps[0], &apps[1]);
    let att = [&apps[0].attestation, &apps[1].attestation, &apps[2].attestation];
    let gov = [&apps[0].governance, &apps[1].governance, &apps[2].governance];

    // Alice is the researcher. (Dev network: she may validate too.)
    let request_ref = fake_external_hash(0xd7);
    let mut request = make_validation_request(request_ref.clone());
    request.num_validators_required = 3;
    let original: ActionHash = conductors[0]
        .call(&alice.attestation_zome(), "submit_validation_request", request.clone())
        .await;
    await_consistency_s(60, att).await.unwrap();

    commit(&conductors[0], alice, request_ref.clone()).await;
    await_consistency_s(60, att).await.unwrap();

    // Between two seals, Bob submits a copy that asks for nine validators.
    request.num_validators_required = 9;
    let copy: ActionHash = conductors[1]
        .call(&bob.attestation_zome(), "test_force_submit_copy", request)
        .await;
    assert_ne!(copy, original);
    await_consistency_s(60, att).await.unwrap();

    for (i, app) in apps.iter().enumerate() {
        let owner: Option<Record> = conductors[i]
            .call(
                &app.attestation_zome(),
                "get_validation_request_for_data_hash",
                request_ref.clone(),
            )
            .await;
        assert_eq!(
            owner.expect("request exists").action_address(),
            &original,
            "conductor {i} must keep following the first request"
        );
    }

    // The round carries on: the other two seals count, and the reveal opens.
    for i in [1, 2] {
        commit(&conductors[i], &apps[i], request_ref.clone()).await;
        await_consistency_s(60, att).await.unwrap();
    }
    for (i, app) in apps.iter().enumerate() {
        let _: ActionHash = conductors[i]
            .call(
                &app.attestation_zome(),
                "submit_attestation",
                RevealInput {
                    attestation: make_validation_attestation(request_ref.clone()),
                    nonce: vec![], // empty = dev bypass
                },
            )
            .await;
        await_consistency_s(60, att).await.unwrap();
    }

    // The badge goes to Alice. The call is repeated because it also repairs a badge
    // that was deferred, and an index can lag it by a gossip round.
    let mut badges: Vec<Record> = Vec::new();
    for _ in 0..5 {
        await_consistency_s(60, gov).await.unwrap();
        let _: Option<ActionHash> = conductors[0]
            .call(
                &alice.governance_zome(),
                "check_and_create_harmony_record",
                request_ref.clone(),
            )
            .await;
        badges = conductors[0]
            .call(&alice.governance_zome(), "get_badges_for_study", request_ref.clone())
            .await;
        if !badges.is_empty() {
            break;
        }
    }
    assert!(!badges.is_empty(), "a finished three-validator round earns a badge");
    for record in badges {
        let badge: ReproducibilityBadge = record
            .entry()
            .to_app_option()
            .expect("badge decodes")
            .expect("badge entry present");
        assert_eq!(
            &badge.issued_to,
            alice.attestation.agent_pubkey(),
            "the badge must go to the researcher, not to whoever copied the submission"
        );
    }
}
