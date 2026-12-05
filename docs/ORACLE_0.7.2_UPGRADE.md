# Oracle upgrade to Holochain 0.7.2 — runbook

⏳ **Not yet run.** Written 2026-12-05, after PR #69 (Holochain 0.7.2) merged.

The steps are the same as [`ORACLE_0.7.1_UPGRADE.md`](ORACLE_0.7.1_UPGRADE.md), which worked first
time on 2026-10-19. Read its run record before starting: the Windows key-file fix, Python 3.9 on the
server, pip, and `ANTHROPIC_API_KEY` all still apply. This file carries only what is different.

## What is different from the 0.7.1 runbook

| | 0.7.1 (2026-10-19) | 0.7.2 (this) |
|---|---|---|
| Host | `132.145.23.78` | same |
| Access | SSH as `opc`, key `~/.ssh/valichord_oracle` | same |
| Docker pins | `HOLOCHAIN_VERSION=0.7.1`, `KITSUNE2_VERSION=0.5.1` | **`0.7.2`, `0.5.4`** |
| Bundles | CI run `39273798429` | **CI run `47560344310`**, from `261d4d0` (same tree as main's `7f70c7c`) |
| Lair keystore (inside the conductor) | 0.7.1 | **0.9.0** |

## Why this is a rebuild, not a hot-swap

**Observed, not inferred:** all four integrity WASMs in the 0.7.2 bundles differ byte-for-byte from
the bundles Oracle runs. `hdk 0.7.2` pins `hdi =0.8.2`, which moves `holochain_wasmer_guest`
0.0.103 → 0.0.104, and that changes the compiled integrity code. So all four DNA hashes change:
the 0.7.2 stack is a separate network, and **every HarmonyRecord published since 2026-10-19 stops
resolving**, including the live record in `PROJECT_STATUS.md`. The lair keystore moving to 0.9.0 is
a second reason not to reuse the old volumes. **`down -v` is required.**

## Why take it

Conductor fixes that bear on the Oracle freezing from memory exhaustion (2026-10-21 to 10-28):
WASM modules leaking with their engine; every zome call reading the whole source chain (#6060);
an idle conductor scanning the whole DHT after each 15-minute update (#5726). **Plausibly the cause,
not proven** — the memory was never measured. After this install, a `docker stats` reading a day
apart would show whether the climb has stopped.

## The upgrade

Follow steps 1–6 of the 0.7.1 runbook, with two changes:

- **Step 2:** the `grep` should now show **`0.7.2`** and **`0.5.4`**.
- **Step 3, the gate:** the checksums must be **exactly**:

```
6f6a546e7fef0f964ad2fbf69595d3ecf4ddd02fb5a266772998a5efb9a077ba  researcher.happ
bdae7b99b2aae8dd3555e10b80d22510d990f7f4963bf7aa8eb718443db28b03  valichord.happ
d0c3b5f8ba35ecb9050425f94e1fe933be13eb815142bb7b0b2d10bc96114840  validator.happ
```

⚠️ If any integrity change merges before this runs, repack and replace these first.

Then run a real round end to end, and:

1. Record the four DNA hashes here and in `docs/Holochain_complete.md` §44.5. Confirm they differ
   from the 0.7.1 table.
2. Replace the live record link in `PROJECT_STATUS.md`.
3. Update CLAUDE.md "Oracle runs 0.7.1".

## Run record

*(empty until run)*
