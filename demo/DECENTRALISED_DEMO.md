# ValiChord Decentralised Demo — 4 Isolated Conductors
### Technical guide for developers

> **Quickest way to see the protocol:** open [valichord-demo.onrender.com/demo](https://valichord-demo.onrender.com/demo) in a browser — one click, no setup. The page runs the full commit-reveal protocol on the live Oracle nodes and explains each step as it happens. See [DEMO_WEBSITE.md](DEMO_WEBSITE.md) for the technical details of that interface.

---

## What this demo is

A fully automated, end-to-end run of the ValiChord commit-reveal protocol across **4 completely isolated Holochain conductors** — one researcher and three validators — running as separate Docker containers alongside a kitsune2 bootstrap server, with no shared memory and no shared filesystem.

**This is the closest a single-machine setup can get to a real multi-party deployment.** Each container generates its own keypair at startup, writes to its own SQLite conductor database, and communicates with the others exclusively through the DHT — exactly as researcher and validators would on separate machines in production.

**A permanent instance of this stack runs on Oracle Cloud (132.145.23.78)** with `restart: unless-stopped`, surviving reboots automatically. See [Running on Oracle](#running-on-oracle) below.

> ⚠️ **Not `152.67.153.149` — that is the previous host.** Oracle moved on
> 2026-08-24 and the old instance ran Holochain 0.6.2, which is a different
> DNA hash and therefore a **different network**. It answered a healthy `200` until it was
> switched off on 2026-10-28, so a result from that address is a run that wrote its record onto a
> network nothing reads.
>
> **2026-10-27:** the Oracle stack runs Holochain **0.7.1** since the fresh install of
> 2026-10-19 (`docs/ORACLE_0.7.1_UPGRADE.md`), from the same committed bundles a local Docker
> build uses. Records published on the 0.7.0 network before that date no longer resolve.
> *(This note was corrected 2026-10-18: it had been garbled and named the current host as the
> old one.)*

What happens when you run it:

- A **real piece of mathematics** is computed: ordinary least-squares linear regression on 20 data points, implemented from scratch in pure Python. The results are deterministic — any independent party running the same script on the same data gets the same numbers to 4 decimal places.
- The **researcher seals a cryptographic commitment** to those results before any validator has seen them. Only the hash leaves their private DNA. They cannot change their claimed values from this point forward.
- **Three independent Claude AI agents** each read the study README and the actual execution output and form their own reproducibility verdict — without seeing each other's. Three separate API calls; three separate judgements.
- All three validators **commit their verdicts blind** to the shared Holochain DHT. The content stays hidden; only the commitment hash is visible.
- A **phase gate** on the Holochain network opens automatically when all three commitment anchors are confirmed — no manual trigger, no trusted coordinator.
- **Both sides reveal, both cryptographically verified.** The researcher's `reveal_researcher_result` recomputes `SHA-256(msgpack(metrics) || nonce)` and checks it against the hash committed at submission. Each validator's `submit_attestation` recomputes `SHA-256(msgpack(attestation) || nonce)` and verifies it against the `CommitmentAnchor.commitment_hash` written at seal time.
- A **HarmonyRecord** is written to the public Governance DHT by one of the validators. It is immediately readable via the researcher node's HTTP API.
- At the end of the run, the demo prints a **shareable URL** — e.g. `http://132.145.23.78:3001/record?hash=uhC8k…`. Anyone can open that link in a browser and read the permanent outcome: who validated it, what they concluded, and at what agreement level. No login, no account, no auth required. The record cannot be altered or deleted.

---

## What this demo proves — beyond the Oracle demo

The older single-conductor demo (`--mode centralised`; its guide, `AI_VALIDATOR_DEMO.md`, no longer exists) runs the same protocol on a single conductor where researcher and all three validators share the same Holochain process. The decentralised demo proves the same protocol works when:

- **Conductors are genuinely isolated** — separate processes, separate keystores, separate databases. Each validator's private attestation cannot be read by any other process.
- **DHT gossip is the only communication channel** — there is no shared memory, no shared socket, no common broker. Data written by the researcher's conductor reaches validators only through the kitsune2 DHT network.
- **Gossip propagation lag is real** — data written by one conductor takes seconds to gossip to others. The implementation handles this gracefully with retry loops at every protocol gate.
- **The HarmonyRecord is created by a participating validator** — not a coordinator process, not a privileged key. Any validator in the round can finalise it.

---

## What "reproduced" means

ValiChord asks: *can an independent party arrive at the same result as the researcher?*

"Reproduced" means the validator got the **same result as the researcher** — not that the result is correct. A study can be reproducible and scientifically wrong. A study can be correct but not reproducible. ValiChord only answers the reproducibility question.

---

## Architecture

```
docker-compose.yml
    │
    ├─ bootstrap  (port 9000)
    │   kitsune2-bootstrap-srv — peer discovery + iroh/QUIC transport
    │   No DHT participation; no access to entry content
    │
    ├─ researcher (port 3001 on host)
    │   Holochain conductor + researcher.happ (DNAs 1, 3, 4)
    │   researcher-node.mjs — HTTP API:
    │     POST /lock-result, POST /submit-request
    │     POST /reveal, GET /phase, GET /record, GET /progress
    │
    ├─ validator-1 (port 3002 on host)
    ├─ validator-2 (port 3003 on host)
    └─ validator-3 (port 3004 on host)
        Each: Holochain conductor + validator.happ (DNAs 2, 3, 4)
              validator-node.mjs — HTTP API:
                POST /commit, POST /reveal
                POST /create-harmony-record, GET /progress

ai_validator.py --mode decentralised
    │
    ├─ [1/7] Load synthetic study, compute ExternalHash
    ├─ [2/7] Execute study.py → 3 MetricResult objects
    ├─ [3/7] 3 independent Claude API calls → 3 verdicts
    │
    └─ [4/7] run_decentralised_protocol()
              │
              ├─ (0) POST researcher:3001/lock-result
              │       → lock_researcher_result (DNA 1)
              │       → publish_researcher_commitment (DNA 3, auto)
              │       → ResearcherResultCommitment on shared DHT
              │
              ├─ (1) POST researcher:3001/submit-request
              │       → submit_validation_request (DNA 3)
              │       → ValidationRequest on shared DHT
              │       + wait until validator-1 can see it
              │
              ├─ (2) POST validator-1:3002/commit
              │       publish_validator_profile → claim_study (retry 30×2s)
              │       → receive_task → seal_private_attestation
              │       → post_commit → CommitmentAnchor on shared DHT
              │       + wait until validator-2 can see 1 commitment
              ├─ (3) POST validator-2:3003/commit  (same)
              │       + wait until validator-3 can see 2 commitments
              ├─ (4) POST validator-3:3004/commit  (same)
              │
              ├─ (5) Poll GET researcher:3001/phase?hash=…
              │       until PhaseMarker(RevealOpen) visible (up to 240s)
              │
              ├─ (6a) POST researcher:3001/reveal
              │        → reveal_researcher_result (DNA 3, SHA-256 verified)
              │        → ResearcherReveal on shared DHT
              │
              ├─ (6b) POST validator-1:3002/reveal
              │        → submit_attestation (DNA 3, SHA-256 verified)
              │        + wait until validator-1 can see it
              │       POST validator-2:3003/reveal  (same)
              │       POST validator-3:3004/reveal  (same)
              │
              └─ (7) POST validator-1:3002/create-harmony-record
                      check_and_create_harmony_record (DNA 4, retry 30×2s)
                      → HarmonyRecord on public Governance DHT
```

---

## Requirements

- Docker and Docker Compose
- Python 3.8+
- An Anthropic API key (`claude-sonnet-4-6` or better)
- Linux x86_64 or aarch64 (the Holochain 0.7.1 and kitsune2-bootstrap-srv 0.5.1 binaries are downloaded automatically)

> **Ubuntu 20.04:** the docker-compose-plugin is not in the default apt repos. Use `sudo apt-get install docker-compose` or download the standalone binary from GitHub releases and place it at `/usr/local/bin/docker-compose`.

---

## Running on Oracle

A permanent instance of the full 5-container stack runs on Oracle Cloud. The containers start automatically on VM boot (`restart: unless-stopped`).

### Maintainer only: SSH into Oracle and run from there

This needs the server's SSH key, which is not public; anyone else should run against the Oracle
nodes from their own machine (below) or locally with Docker. For the maintainer it is the simplest
approach — the API key and node URLs are already configured on the server.

**From Windows PowerShell (or any SSH client):**
```powershell
ssh -i "path\to\your-oracle-key.key" opc@132.145.23.78
```

> **Note (corrected 2026-10-18):** the current host runs Oracle Linux 9 and the login user is `opc`; the repo is at `/home/opc/ValiChord` (see `docs/ORACLE_0.7.0_UPGRADE.md`). The `ubuntu` user belonged to the old host.

Once connected:
```bash
cd ValiChord
git pull          # pick up any updates
python3 demo/ai_validator.py --mode decentralised
```

The node URLs default to localhost. ⚠️ **Corrected 2026-10-19:** `ANTHROPIC_API_KEY` is **not** in `~/.bashrc` on the current server (`132.145.23.78`). Set it in the session with `export ANTHROPIC_API_KEY=…` first. The server's `python3` is 3.9 with no pip by default; the first run there needed `sudo dnf install -y python3-pip` and `python3 -m pip install --user anthropic`.

### Alternative: run remotely from your own machine

Set the node URLs to point at Oracle and provide your API key:

```bash
export ANTHROPIC_API_KEY=sk-ant-...
export VALICHORD_RESEARCHER_URL=http://132.145.23.78:3001
export VALICHORD_VALIDATOR_1_URL=http://132.145.23.78:3002
export VALICHORD_VALIDATOR_2_URL=http://132.145.23.78:3003
export VALICHORD_VALIDATOR_3_URL=http://132.145.23.78:3004
python3 demo/ai_validator.py --mode decentralised
```

The shareable HarmonyRecord URL in the output will automatically use the public IP (`http://132.145.23.78:3001/record?hash=...`). Port 3001 must be open in the Oracle Security List for external access to that URL.

**To set up Oracle from scratch** (already done; documented for reference):

> **Historical.** These steps are for the original Ubuntu 20.04 host. The current host
> (Oracle Linux 9, ARM64, user `opc`) was built with `docs/ORACLE_0.7.0_UPGRADE.md`; follow that
> and `docs/ORACLE_0.7.1_UPGRADE.md` instead.

```bash
# On Oracle VM (Ubuntu 20.04):
sudo apt-get update
sudo apt-get install -y docker.io
sudo usermod -aG docker ubuntu
# Log out and back in

# Install docker-compose (standalone binary, v2.x)
sudo curl -L "https://github.com/docker/compose/releases/download/v2.24.0/docker-compose-linux-x86_64" \
  -o /usr/local/bin/docker-compose
sudo chmod +x /usr/local/bin/docker-compose

# Clone and start (first run takes ~5 min for Holochain binary download)
git clone https://github.com/ValiChord/ValiChord.git
cd ValiChord
export ANTHROPIC_API_KEY=sk-ant-...
sudo docker-compose -f demo/docker-compose.yml up --build -d

# Check all 4 node APIs are up:
until [ "$(sudo docker-compose -f demo/docker-compose.yml logs 2>/dev/null | grep -c 'node API →')" -ge 4 ]; do sleep 3; done && echo "Ready"
```

Persist the API key for unattended restarts: `echo 'export ANTHROPIC_API_KEY=sk-ant-...' >> ~/.bashrc`

---

## Run it locally

```bash
git clone https://github.com/ValiChord/ValiChord.git
cd ValiChord

export ANTHROPIC_API_KEY=sk-ant-...

docker compose -f demo/docker-compose.yml up --build -d
```

The first build downloads the Holochain binary (~50 MB) and installs Node dependencies. Subsequent builds use the Docker cache and are fast.

Wait for all four conductors to start (takes ~30 seconds):

```bash
until [ "$(docker compose -f demo/docker-compose.yml logs 2>/dev/null | grep -c 'node API →')" -ge 4 ]; do sleep 3; done && echo "Ready"
```

Then run the demo:

```bash
python3 demo/ai_validator.py --mode decentralised
```

---

## Expected output

```
╔══════════════════════════════════════════════════════════╗
║    ValiChord AI Validator Demo — 3 Validators           ║
╚══════════════════════════════════════════════════════════╝
  Researcher + 3 independent Claude validators.
  Both sides commit-reveal symmetrically — neither can change
  their result after the other has committed.
  Mode: DECENTRALISED

[1/7] Loading study deposit…
────────────────────────────────────────────────────────────
  ZIP:       /tmp/…zip
  Run ID:    <uuid>
  Data hash: <sha256>…  (860 bytes)

[2/7] Executing study code…
────────────────────────────────────────────────────────────
  Output:
    Slope (coefficient): 2.4086
    Intercept:           1.1742
    R²:                  0.9991
  Elapsed: 0.04s

[3/7] Forming 3 independent verdicts via Claude…
────────────────────────────────────────────────────────────
  Calling Claude (validator 1/3)… verdict sealed.
  Calling Claude (validator 2/3)… verdict sealed.
  Calling Claude (validator 3/3)… verdict sealed.

  3 verdicts sealed. Validators will commit blind to the DHT.
  Actual verdicts are hidden until the phase gate opens and all parties reveal.

[4/7] Running decentralised commit-reveal protocol…
────────────────────────────────────────────────────────────
  Mode: DECENTRALISED — 4 separate conductors communicating via DHT
  Researcher : http://localhost:3001
  Validator 1: http://localhost:3002
  Validator 2: http://localhost:3003
  Validator 3: http://localhost:3004

  Waiting for the researcher node to see the validators…
  (0) Researcher locking result…
      Commitment sealed: uhCEk…
  (1) Submitting ValidationRequest (num_validators_required=3)…
  (2) Validator 1 committing blind…
  (3) Validator 2 committing blind…
  (4) Validator 3 committing blind…
  (5) Polling phase gate… RevealOpen (after N polls).
  (6a) Researcher revealing metrics (SHA-256 checked at reveal)…
  (6b) Validator 1 breaking seal… Reproduced (High) — The actual output exactly matches the expected output.
  (6b) Validator 2 breaking seal… Reproduced (High) — All three metrics match the claimed values precisely.
  (6b) Validator 3 breaking seal… Reproduced (High) — The code reproduces the reported results exactly.
  (7)  Creating HarmonyRecord on Governance DHT…

[5/7] All commitments sealed and revealed.
────────────────────────────────────────────────────────────

[6/7] Researcher result verified + 3 validator attestations on DHT.
────────────────────────────────────────────────────────────

[7/7] Permanent record.
────────────────────────────────────────────────────────────
  Outcome:           Reproduced (3/3 validators)
  Agreement level:   ExactMatch
  Discipline:        ComputationalBiology
  HarmonyRecord:     uhCkk…
  Researcher reveal: uhCkk…

  Validator 1: Reproduced (High) — …
  Validator 2: Reproduced (High) — …
  Validator 3: Reproduced (High) — …

  Shareable URL:
  http://132.145.23.78:3001/record?hash=uhC8k…   ← open in any browser, no auth required
  http://localhost:3001/record?hash=uhC8k…        ← when run locally (not publicly accessible)

  Verifying record is readable…
  Record confirmed. Outcome: Reproduced  Agreement: ExactMatch  Validators: 3

════════════════════════════════════════════════════════════
  Demo complete. The full ValiChord protocol ran end-to-end.
  Researcher and 3 validators all commit-revealed simultaneously.
════════════════════════════════════════════════════════════
```

Wall time depends on how fast the nodes and the model answer. The runner waits for data to arrive, not for fixed times (see [DHT propagation and retry design](#dht-propagation-and-retry-design)).

When you open the shareable URL in a browser, you see the live HarmonyRecord returned directly from the Holochain node:

![HarmonyRecord in browser](../Images/harmony-record-screenshot.png)

---

## Tear down

```bash
docker compose -f demo/docker-compose.yml down -v
```

The `-v` flag removes the named volumes (each conductor's keystore and DHT cache). Without it the next `up` reuses existing identities — which is valid for re-running the demo but can cause "ValidationRequest already exists" errors if the same data hash collides with a prior run.

---

## Infrastructure

| Component | Detail |
|---|---|
| bootstrap container | `kitsune2-bootstrap-srv` 0.5.1 — peer discovery (HTTP) + iroh relay, port 9000. Runs from the shared node image; `Dockerfile.node` downloads the 0.5.1 binary because the one committed in `demo/bin/` is the old 0.4.1 |
| researcher container | Holochain 0.7.1, `researcher.happ` (DNAs 1 + 3 + 4), `researcher-node.mjs` bridge, port 3001 exposed on host |
| validator-{1,2,3} containers | Holochain 0.7.1, `validator.happ` (DNAs 2 + 3 + 4), `validator-node.mjs` bridge, ports 3002–3004 on host. Each publishes a ValidatorProfile with `agent_type: 'AutomatedTool'` (AI validator) |
| Holochain binary | Auto-downloaded from GitHub Releases on first build unless `demo/bin/holochain` is already the pinned version (0.7.1) |
| Network isolation | Docker bridge network `valichord`; containers reach each other by service name, not host network |
| DHT seed | `valichord-demo-decentralised` — all five conductors join the same network seed; data is visible to all five |

### Bootstrap-container loss is non-fatal

The bootstrap server only does peer *discovery* — it introduces conductors to each other. Once the four nodes are connected, they hold direct iroh/QUIC connections that do not depend on the bootstrap server, so gossip (and a demo run in progress) continues through a bootstrap-container crash. `restart: unless-stopped` brings the container back within seconds, and it is only needed again when a conductor restarts and has to rediscover its peers.

A remote-bootstrap fallback list (the Flowsta Vault 1.0 pattern — probe the primary's `/health` at startup, fall back to alternates, start anyway if all are dark) was evaluated on 2026-07-10 and deliberately **not** added here: the bootstrap is a sibling container sharing fate with the nodes on one VM, so there is no failure mode where the nodes are up but need a *different* bootstrap server. The pattern belongs to the future desktop-validator phase, where validators on their own machines depend on a remote bootstrap server we host.

### Role-filtered happs (demo only — not the production model)

The demo uses two role-filtered `.happ` bundles:

| Bundle | DNAs included | Who runs it |
|---|---|---|
| `valichord/workdir/researcher.happ` | DNA 1 (Researcher Repository), DNA 3 (Attestation), DNA 4 (Governance) | researcher container |
| `valichord/workdir/validator.happ` | DNA 2 (Validator Workspace), DNA 3 (Attestation), DNA 4 (Governance) | validator containers |

**This is a demo optimisation, not a production pattern.** In production, every participant runs the full `valichord.happ` with all four DNAs — because the same person might submit a study this month and validate a completely different study next month. DNA 1 stores your research deposits; DNA 2 stores your validation work. You need both regardless of which role you're playing today.

The conflict-of-interest check is **per-study, not per-person**: `StudyClaim validate()` rejects the same agent as both submitter and claimant of the *same* `ValidationRequest`. It places no restriction on a person who submitted Study A validating Study B.

The role-filtered happs exist in the demo for two practical reasons: (1) each container saves ~30% memory on a single-machine Docker stack by not loading DNAs it will never use during the run; (2) they accurately model the demo scenario where those specific containers will never switch roles. They are not meant to imply that validators should be denied researcher capabilities in deployment.

---

## DHT propagation and retry design

The hardest engineering problem in this demo is DHT gossip propagation lag: data written by one conductor takes seconds (sometimes tens of seconds) to propagate to other conductors. The implementation handles this at every protocol gate:

| Gate | Mechanism | Maximum wait |
|---|---|---|
| Researcher can reach the validators | Python polls `GET /progress?what=peers` before the first write | 60s |
| ValidationRequest visible to a validator | Python polls that validator's `GET /progress?what=request` before its commit | 120s per validator |
| `claim_study` — ValidationRequest gossiped | 30-attempt retry loop, 2s apart in `validator-node.mjs` | 60s per validator |
| Phase gate (RevealOpen) | Python polls `GET /phase` every 1s | 240s |
| Earlier commitments visible to the next validator | Python polls that validator's `GET /progress?what=commitments` before its commit | 120s per validator |
| Reveals visible to validator 1 | Python polls `GET /progress?what=attestations` after each reveal | 60s per reveal |
| HarmonyRecord creation | 30-attempt retry loop, 2s apart in `validator-node.mjs` | 60s |
| `get_current_phase` gossip miss | `Ok(None)` return — caller retries | per-call |

The commitment wait must not be removed. The validator that completes the set opens the reveal phase from its own post-commit check, which runs once. If it cannot yet see the other commitments, it does not write the PhaseMarker, nobody checks again, and the round never opens.

If a wait runs out, the runner prints a warning and carries on, as the old fixed sleeps (20s, 30s and 15s) always did. Nodes built before `/progress` existed return 404 for it, and the runner falls back to those sleeps.

The key insight: `get_current_phase` in Rust returns `Ok(None)` (not an error) when the PhaseMarker record body hasn't gossiped yet — even if the link to it has. This allows JavaScript callers to retry gracefully rather than receiving a 502.

Similarly, `claim_study` returns `Option<ActionHash>` — `None` when the link to the ValidationRequest has arrived but its record hasn't. If the link hasn't arrived either, it throws "No ValidationRequest found", which the commit loop also treats as "not yet". The JavaScript commit loop retries until it gets `Some(hash)`.

---

## Commit-reveal protocol — both sides

The protocol is symmetric across five isolated conductors. Neither the researcher nor any validator can change their result after the other has committed:

| Step | Who | What | Verified where |
|---|---|---|---|
| (0) Researcher locks | DNA 1 (researcher container) | `SHA-256(msgpack(metrics) || nonce)` sealed privately; hash only published to shared DHT via `publish_researcher_commitment` | In the Rust zome at step (6a) |
| (1) Submit request | DNA 3 (researcher container) | `ValidationRequest` with `num_validators_required=3` | DHT validates entry integrity |
| (2–4) Validators commit | DNA 2 (each validator container) | Each seals verdict privately; `post_commit` → `CommitmentAnchor` on shared DHT | Hash recomputed at reveal |
| (5) Phase gate | DNA 3 (any conductor) | `PhaseMarker(RevealOpen)` written once all 3 `CommitmentAnchor` entries seen | Any conductor can verify |
| (6a) Researcher reveals | DNA 3 (researcher container) | `reveal_researcher_result` verifies `SHA-256(msgpack(metrics) || nonce)` in the zome; `ResearcherReveal` published | Rust zome, rejects mismatch |
| (6b) Validators reveal | DNA 3 (each validator container) | `submit_attestation` with nonce retrieved from DNA 2; verifies `SHA-256(msgpack(attestation) || nonce) == CommitmentAnchor.commitment_hash` | Rust zome, rejects mismatch |
| (7) HarmonyRecord | DNA 4 (validator-1 container) | Permanent immutable record on public Governance DHT | Governance integrity zome: author ∈ participants, and (since PR #47, 2026-10-18) every peer checks each validator's signed attestation evidence and the cohort size |

---

## The synthetic study

The "research" is real computation: ordinary least-squares linear regression on 20 `(temperature_variability_index, species_richness_index)` data points. `study.py` computes the OLS slope, intercept, and R² from first principles using only Python stdlib.

**Claimed results:**

```
Slope (coefficient): 2.4086
Intercept:           1.1742
R²:                  0.9991
```

Each validator runs `study.py` and checks whether its output matches those three values to 4 decimal places. Python's `float` arithmetic is IEEE 754 and deterministic — every independent run produces identical output.

---

## Key files

| File | Role |
|---|---|
| `demo/docker-compose.yml` | 5-container stack definition; ports, volumes, env vars |
| `demo/Dockerfile.node` | Shared image for researcher and validator containers; installs Holochain + Node deps |
| `demo/node-entrypoint.sh` | Container startup: installs happ, starts conductor, starts node API |
| `demo/conductor-config-node.yaml` | Conductor config template; bootstrap URL is interpolated at startup |
| `demo/researcher-node.mjs` | Node.js HTTP API for researcher conductor |
| `demo/validator-node.mjs` | Node.js HTTP API for each validator conductor |
| `demo/node-lib.mjs` | Shared helpers: `withSession`, `retryOnNetworkError`, `loadHcClient`, `externalHashFromB64` |
| `demo/ai_validator.py` | Python orchestrator — `--mode decentralised` calls the five node APIs |
| `demo/bin/` | Empty in git (`.gitkeep`). Optional place for pre-downloaded `holochain` / `kitsune2-bootstrap-srv` binaries; `Dockerfile.node` uses one only if it is the pinned version, otherwise downloads it. The old 0.4.1 bootstrap binary was removed on 2026-10-27 |
| `valichord/workdir/researcher.happ` | Role-filtered happ for researcher containers (DNAs 1, 3, 4) |
| `valichord/workdir/validator.happ` | Role-filtered happ for validator containers (DNAs 2, 3, 4) |
| `demo/synthetic_study/` | Minimal reproducible study (README, data.csv, study.py) |

---

## Rebuilding from source

If you modify the Rust zome code, rebuild before running:

```bash
cd valichord
export PATH="$HOME/.cargo/bin:$PATH"
cargo build --target wasm32-unknown-unknown --release
hc dna pack dnas/attestation                -o workdir/attestation.dna
hc dna pack dnas/governance                 -o workdir/governance.dna
hc dna pack dnas/researcher_repository      -o workdir/researcher_repository.dna
hc dna pack dnas/validator_workspace        -o workdir/validator_workspace.dna
hc app pack researcher                      -o workdir/researcher.happ
hc app pack validator                       -o workdir/validator.happ
cd ..
docker compose -f demo/docker-compose.yml up --build -d
```

Requires: `cargo`, `wasm32-unknown-unknown` target, and the `hc` CLI **0.7.1** — CI downloads the `hc-x86_64-unknown-linux-gnu` binary from the `holochain-0.7.1` GitHub release (see `.github/workflows/repack-bundles.yml`). *(Corrected 2026-10-18: this line used to say `holochain_cli --version 0.6.1`.)*
