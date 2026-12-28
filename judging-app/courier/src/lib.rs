//! Courier: short notes passed straight from one member's device to another's.
//!
//! A coordinator zome that sits beside ValiChord's own and changes none of its
//! rules. It writes nothing to the shared network. A note is a hint that arrives
//! early; the shared record is still what counts.
//!
//! The receiver learns who sent a note from Holochain, never from the note.

use hdk::prelude::*;
use std::collections::HashSet;

/// Must match the name this zome is installed under. Written in rather than looked
/// up: `zome_info` fails ("Missing dependencies") for a zome added with
/// `update_coordinators` (seen on Holochain 0.7.2).
const ZOME: &str = "courier";
const GRANT_TAG: &str = "courier";
/// Must match LABEL in `signed-result.mjs`.
const RESULT_LABEL: &str = "ValiChord judging result v1\n";
const MAX_NOTE_BYTES: usize = 64 * 1024;
const MAX_RECIPIENTS: usize = 64;

// HDK supplies randomness through the host; this stub is never called.
#[unsafe(no_mangle)]
unsafe extern "Rust" fn __getrandom_v03_custom(
    _dest: *mut u8,
    _len: usize,
) -> Result<(), getrandom::Error> {
    Err(getrandom::Error::UNSUPPORTED)
}

#[derive(Serialize, Deserialize, Debug)]
pub struct Note {
    pub to: Vec<AgentPubKey>,
    pub text: String,
}

/// What this device's own app is told when a note comes in.
#[derive(Serialize, Deserialize, Debug)]
pub struct Heard {
    pub from: AgentPubKey,
    pub text: String,
}

fn refuse(why: &str) -> WasmError {
    wasm_error!(WasmErrorInner::Guest(why.into()))
}

/// Lets other members of this network hand notes to this device. Safe to repeat.
#[hdk_extern]
pub fn open_courier(_: ()) -> ExternResult<()> {
    let grants = query(
        ChainQueryFilter::new()
            .entry_type(EntryType::CapGrant)
            .include_entries(true),
    )?;
    let already_open = grants.iter().any(
        |r| matches!(r.entry().as_option(), Some(Entry::CapGrant(g)) if g.tag == GRANT_TAG),
    );
    if already_open {
        return Ok(());
    }
    let mut functions: HashSet<GrantedFunction> = HashSet::new();
    functions.insert((ZOME.into(), "receive".into()));
    create_cap_grant(CapGrant::new_zome_call_grant(
        GRANT_TAG.into(),
        GrantConstraint::Unrestricted,
        GrantedFunctions::Listed(functions),
    ))?;
    Ok(())
}

/// Sends one note to several members at once. The answer lists, in the same
/// order, whose device said it arrived.
#[hdk_extern]
pub fn tell(note: Note) -> ExternResult<Vec<bool>> {
    if note.text.len() > MAX_NOTE_BYTES {
        return Err(refuse("Note is too long"));
    }
    if note.to.len() > MAX_RECIPIENTS {
        return Err(refuse("Too many recipients"));
    }
    if note.to.is_empty() {
        return Ok(vec![]);
    }
    let payload = ExternIO::encode(&note.text).map_err(|e| wasm_error!(e))?;
    let calls = note
        .to
        .into_iter()
        .map(|member| {
            Call::new(
                CallTarget::NetworkAgent(member),
                ZOME.into(),
                "receive".into(),
                None,
                payload.clone(),
            )
        })
        .collect();
    let answers = HDK.with(|h| h.borrow().call(calls))?;
    Ok(answers
        .into_iter()
        .map(|a| matches!(a, ZomeCallResponse::Ok(_)))
        .collect())
}

/// Signs a contest's result with this device's own key. Only this device's app can
/// call it: `open_courier` opens `receive` and nothing else.
///
/// It takes a fingerprint, never free text, and always puts `RESULT_LABEL` in front.
/// So no app can use it to sign a Holochain action, or anything but a result.
#[hdk_extern]
pub fn sign_result(fingerprint: String) -> ExternResult<Signature> {
    let is_fingerprint = fingerprint.len() == 64
        && fingerprint.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
    if !is_fingerprint {
        return Err(refuse("Not a fingerprint"));
    }
    let me = agent_info()?.agent_initial_pubkey;
    sign_raw(me, format!("{RESULT_LABEL}{fingerprint}").into_bytes())
}

/// Called by other members' devices. Checks the size again, because the sender
/// may not be running this code.
#[hdk_extern]
pub fn receive(text: String) -> ExternResult<()> {
    if text.len() > MAX_NOTE_BYTES {
        return Err(refuse("Note is too long"));
    }
    emit_signal(Heard {
        from: call_info()?.provenance,
        text,
    })
}
