# Panel demo: nine validators, nine different AI models

One study, nine validator conductors, and a different free AI model behind each one. Every
verdict is sealed before any is revealed, through the existing decentralised round; nothing in
the protocol's rules changes. Each validator's attestation carries its model's name as one extra
`key_metrics` row (`validator_model`), and `/record` lists every validator's outcome, confidence
and model under `validators`.

**What it shows:** the protocol working with many independent judges, including when they
disagree. **What it does not show:** that AI models are good judges. They often share blind
spots (`docs/palomar_pilot/STEP1_RESULTS.md`). The 3/5/7 badge thresholds are placeholders, not
derived numbers; nine seats leave room for two models to fail and still reach the Gold threshold.

## Studies

| `--study` | folder | what a careful validator should find |
|---|---|---|
| `synthetic` | `synthetic_study/` | the claim holds |
| `flawed` | `flawed_study/` | the code prints exactly the claimed numbers, but silently drops the 4 sites flagged `recheck`, while the README says all 20 sites were analysed. On all 20, R² is 0.70, not 0.9994 |

The flawed README's "Demo note" is stripped before the models see it. Validators get the README,
the code, the data and the code's output.

## Models

`panel_models.json`: nine seats and three reserves, free models only (OpenRouter `:free` models
and Gemini's free tier). If a seat's model fails, the next reserve takes the seat; if every
reserve is used up, the seat commits `UnableToAssess` labelled "(no answer)", so the round still
reaches quorum and the failure is on the record. Free models come and go: run
`--verdicts-only` first.

Trial, 20 Dec 2026, flawed study: every model that answered found the dropped sites; 5 said
FailedToReproduce, 3 PartiallyReproduced, and one seat got no answer (rate-limited).

## Running

Keys, in `demo/holochain-config.env` or the environment: `OPENROUTER_API_KEY` (free account,
50 free requests a day) and `GEMINI_API_KEY`. No Anthropic key is needed.

```bash
# 1. Ask the models only; no nodes, nothing published
python3 demo/panel_round.py --study flawed --verdicts-only

# 2. Start the stack with nine validators (main file + add-on)
docker compose -f demo/docker-compose.yml -f demo/docker-compose.panel.yml up -d --build

# 3. Full round: writes a permanent public record
python3 demo/panel_round.py --study flawed
```

Validators 4-9 listen on host ports 3005-3010. The runner does not
pause for fixed times: each step waits until the next node can see the data it needs, by polling
`GET /progress`. Nodes built from an older image have no `/progress`, and with those the runner
keeps the old fixed pauses (about 6 minutes 20 seconds in total with nine validators), so
rebuild the images (`up -d --build`) to get the faster round.

⚠️ **Oracle capacity is untested at this size.** The free Oracle instance is 1 OCPU / 6 GB, and
the five-container stack used about 1.2 GB on 2026-12-19. Ten conductors on one core may be slow
and will log more `database is locked` lines (expected on 1 OCPU). Measure memory after step 2
before relying on it.

⚠️ **Known grading fault** (batched integrity fix, not yet made): the agreement level derived
from mixed verdicts can mislabel the round (for example, unanimous FailedToReproduce reads as
UnableToAssess). A split panel makes this more visible; the per-validator list in `/record` shows
what each model actually said.
