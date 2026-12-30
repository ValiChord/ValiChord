"""ValiChord demo website — Flask server."""
import os
import threading
import time
import urllib.parse
import urllib.request
import uuid

from flask import Flask, Response, jsonify, request, send_from_directory
from flask_cors import CORS

app = Flask(__name__)
CORS(app)

# ── Custom demo state ──────────────────────────────────────────────────────────
_custom_jobs:   dict  = {}
_custom_lock         = threading.Lock()
_custom_running      = False
_CUSTOM_TIMEOUT_SECS = 1800  # release lock if user never clicks Reveal after 30 min
_CUSTOM_JOB_TTL_SECS = 3600  # evict finished jobs (results included) after 1 h

# ── Local mode ─────────────────────────────────────────────────────────────────
# Off unless VALICHORD_LOCAL is set, so the hosted deployment is unaffected by
# anything below and cannot be switched into local mode by accident.
LOCAL_ENABLED = os.environ.get("VALICHORD_LOCAL", "").strip().lower() in {"1", "true", "yes", "on"}

_local_cfg      = None
_local_cfg_lock = threading.Lock()


def _local_config():
    """Resolve the local model config once, on first use.

    Deliberately not at import time: discovery asks the model server what it
    serves, and a server that is not up yet must not stop the site starting.
    Failing here instead surfaces as a normal job error with a usable message.
    """
    global _local_cfg
    if not LOCAL_ENABLED:
        return None
    with _local_cfg_lock:
        if _local_cfg is None:
            import local_mode
            _local_cfg = local_mode.LocalConfig.from_env()
        return _local_cfg


def _free_panel():
    """The no-key panel module when this deployment has opted in, else None."""
    import free_panel
    return free_panel if free_panel.enabled() else None


def _scrub_job_secrets(job: dict) -> None:
    """Drop the user's API key and raw inputs once a run reaches a terminal state.

    The public /demo page promises the key is "used only for this run, never
    stored" — that must include process memory after the run finishes.
    """
    for field in ("_api_key", "_claim", "_user_answer", "_sources", "_user_verdict", "_salt"):
        job.pop(field, None)


def _server_api_key() -> str:
    return os.environ.get("ANTHROPIC_API_KEY") or os.environ.get("ANTHROPICAPIKEY", "")


# ── Routes ─────────────────────────────────────────────────────────────────────

# Process start time — with the commit below, this is how you tell a frozen
# deploy from a live one without opening the Render dashboard.
_STARTED_AT = time.time()


@app.route('/health')
def health():
    """Liveness, plus what is actually running.

    Render injects RENDER_GIT_COMMIT / RENDER_GIT_BRANCH into every service. Until
    2026-08-24 this endpoint returned `{"status": "ok"}` and nothing else, so when
    auto-deploy silently broke on 2026-07-07 the site went on reporting itself
    healthy for seven weeks while serving a stale build. Healthy and current are
    different questions; this answers both.

    Every field is optional and defaulted — a health check that can raise is a
    health check that can fail a deploy.
    """
    return jsonify({
        'status':      'ok',
        'commit':      os.environ.get('RENDER_GIT_COMMIT', 'unknown')[:12],
        'branch':      os.environ.get('RENDER_GIT_BRANCH', 'unknown'),
        'uptime_s':    int(time.time() - _STARTED_AT),
        'nodes': {
            'researcher': os.environ.get('VALICHORD_RESEARCHER_URL', 'unset'),
        },
    })


@app.route('/demo')
def demo_page():
    # The page is one static string; the only thing that varies is which mode
    # it is running in, so it is substituted at serve time rather than kept as
    # two copies that could drift.
    free = None if LOCAL_ENABLED else _free_panel()
    html = (_DEMO_HTML
            .replace('__VALICHORD_LOCAL__', 'true' if LOCAL_ENABLED else 'false')
            .replace('__VALICHORD_FREE__', 'true' if free else 'false')
            .replace('__PANEL_SIZE__', str(len(free.validator_urls()) if free else 3)))
    return Response(html, mimetype='text/html')


@app.route('/demo/panel-status')
def panel_status():
    """How many no-key checks the shared daily allowance still covers."""
    free = None if LOCAL_ENABLED else _free_panel()
    if not free:
        return jsonify({"error": "Not enabled"}), 404
    return jsonify(free.status())


# Judging page ─────────────────────────────────────────────────────────────────

_HERE = os.path.dirname(os.path.abspath(__file__))


def _judging():
    """The judging module when this deployment has opted in, else None."""
    import judging
    return judging if judging.enabled() else None


@app.route('/demo/judging')
def judging_page():
    if not _judging():
        return jsonify({"error": "Not enabled"}), 404
    return send_from_directory(os.path.join(_HERE, 'static'), 'judging.html')


@app.route('/demo/judging/contest-check.mjs')
def judging_check_module():
    if not _judging():
        return jsonify({"error": "Not enabled"}), 404
    return send_from_directory(_HERE, 'contest-check.mjs', mimetype='text/javascript')


@app.route('/demo/judging/lock', methods=['POST'])
@app.route('/demo/judging/check', methods=['POST'])
def judging_post():
    j = _judging()
    if not j:
        return jsonify({"error": "Not enabled"}), 404
    if (request.content_length or 0) > j.MAX_BYTES:
        return jsonify({"error": "That contest is too big for this demo."}), 413
    body = request.get_json(silent=True)
    if not isinstance(body, dict):
        return jsonify({"error": "Invalid request"}), 400
    try:
        if request.path.endswith('/lock'):
            return jsonify(j.lock_list(body.get("list_hash")))
        j.begin_check(str(body.get("contest_id")), body.get("opened"), body.get("announced"), body.get("list"))
        return jsonify({"ok": True})
    except j.Refused as e:
        return jsonify({"error": str(e)}), 409
    except Exception as e:
        app.logger.warning("judging: %s", e)
        return jsonify({"error": "The ValiChord network did not answer. Please try again in a minute."}), 502


@app.route('/demo/judging/status/<cid>')
def judging_status(cid):
    j = _judging()
    s = j and j.status(cid)
    return jsonify(s) if s else (jsonify({"error": "Not found"}), 404)


# ── Judging results ────────────────────────────────────────────────────────────
# The page from judging-app/ that opens a result link. The result is in the part
# of the link after "#", which browsers do not send, so this server never sees it.
# The address is short because every character makes the QR code denser.
_RESULT_DIR = os.path.join(_HERE, '..', 'judging-app')
_RESULT_MODULES = {'result-page.mjs', 'result-words.mjs', 'share-link.mjs', 'signed-result.mjs', 'qr.mjs', 'scan.mjs', 'jsqr.mjs',
                   'offline.mjs'}


@app.route('/r/')
def result_page():
    page = send_from_directory(_RESULT_DIR, 'result.html')
    page.headers['Content-Security-Policy'] = "frame-ancestors 'none'"
    return page


@app.route('/r/<name>')
def result_module(name):
    if name not in _RESULT_MODULES:
        return jsonify({"error": "Not found"}), 404
    return send_from_directory(_RESULT_DIR, name, mimetype='text/javascript')


@app.route('/demo/contest-check.mjs')
def result_check_module():
    return send_from_directory(_HERE, 'contest-check.mjs', mimetype='text/javascript')


# Shared — Oracle record proxy ───────────────────────────────────────────────────

@app.route('/demo/record/<path:hash_b64>')
def demo_record(hash_b64):
    import demo_runner
    decoded = urllib.parse.unquote(hash_b64)
    url = f'{demo_runner.RESEARCHER_URL}/record?hash={urllib.parse.quote(decoded)}'
    try:
        with urllib.request.urlopen(url, timeout=15) as resp:
            return Response(resp.read(), mimetype='application/json')
    except Exception as e:
        return jsonify({'error': str(e)}), 502


# Custom demo ──────────────────────────────────────────────────────────────────

@app.route('/demo/custom/run', methods=['POST'])
def custom_run():
    global _custom_running

    body        = request.get_json(silent=True) or {}
    claim       = (body.get("claim")        or "").strip()
    user_answer = (body.get("user_answer")  or "").strip()
    api_key     = (body.get("user_api_key") or "").strip()
    sources     = (body.get("sources")      or "").strip()

    user_verdict = (body.get("user_verdict") or "").strip()
    free         = _free_panel() if body.get("mode") == "free" and not LOCAL_ENABLED else None

    if body.get("mode") == "free" and not free:
        return jsonify({"error": "The no-key panel is not available on this site"}), 400
    if not claim:
        return jsonify({"error": "claim is required"}), 400
    if not user_answer:
        return jsonify({"error": "user_answer is required"}), 400

    if free:
        api_key = ""  # never accept, hold or need one on this path
        if not sources:
            return jsonify({"error": "Evidence is required: the validators judge your claim against it"}), 400
        if user_verdict not in free.USER_VERDICTS:
            return jsonify({"error": "Choose your own verdict first"}), 400
        if (len(claim) > free.MAX_CLAIM or len(user_answer) > free.MAX_ANSWER
                or len(sources) > free.MAX_SOURCES):
            return jsonify({"error": f"Too long. Limits: claim {free.MAX_CLAIM}, answer {free.MAX_ANSWER}, "
                                     f"evidence {free.MAX_SOURCES} characters"}), 400
        if not free.status()["available"]:
            return jsonify({"error": "Today's free checks have all been used. They are shared by "
                                     "everyone who visits and reset at midnight UTC."}), 429
    elif LOCAL_ENABLED:
        # No key to ask for. Sources take its place as the required third input:
        # without them the validators have nothing to judge against, and the
        # whole point of the local path is that they judge supplied evidence
        # rather than reaching for what they half-remember.
        if not sources:
            return jsonify({"error": "source material is required in local mode"}), 400
    else:
        if not api_key:
            return jsonify({"error": "An Anthropic API key is required for the custom demo"}), 400
        if not api_key.startswith("sk-ant-"):
            return jsonify({"error": "Custom demo requires an Anthropic API key (starts with sk-ant-)"}), 400

    with _custom_lock:
        if _custom_running:
            # Expire stale lock if the previous user never clicked Reveal
            return jsonify({
                "status":  "busy",
                "message": "A custom demo run is in progress. Check back in a few minutes.",
            }), 409
        _custom_running = True

    job_id = str(uuid.uuid4())
    _custom_jobs[job_id] = {
        "phase":               "starting",
        "validators_committed": 0,
        "external_hash_b64":   None,
        "verdicts":            None,
        "metrics":             None,
        "status":              "running",
        "result":              None,
        "error":               None,
        "_claim":              claim,
        "_user_answer":        user_answer,
        "_api_key":            api_key,
        "_sources":            sources,
        "_user_verdict":       user_verdict,
        "_free":               bool(free),
        "_started_at":         time.time(),
    }

    threading.Thread(
        target=_run_custom_commit_phase, args=(job_id,), daemon=True,
    ).start()
    return jsonify({"job_id": job_id}), 202


@app.route('/demo/custom/result/<job_id>')
def custom_result(job_id):
    job = _custom_jobs.get(job_id)
    if not job:
        return jsonify({"error": "Unknown job"}), 404
    # Never return _user_answer/_claim/_api_key in poll responses
    return jsonify({
        "phase":               job["phase"],
        "validators_committed": job["validators_committed"],
        "models_asked":        job.get("models_asked"),
        "models_answered":     job.get("models_answered"),
        "status":              job["status"],
        "result":              job["result"],
        "error":               job["error"],
    })


@app.route('/demo/custom/reveal/<job_id>', methods=['POST'])
def custom_reveal(job_id):
    job = _custom_jobs.get(job_id)
    if not job:
        return jsonify({"error": "Unknown job"}), 404
    if job["phase"] != "awaiting_reveal":
        return jsonify({"error": f"Not ready to reveal (phase: {job['phase']})"}), 409

    threading.Thread(
        target=_run_custom_reveal_phase, args=(job_id,), daemon=True,
    ).start()
    return jsonify({"status": "revealing"}), 202


def _run_custom_commit_phase(job_id: str):
    global _custom_running
    job = _custom_jobs[job_id]
    try:
        if job.get("_free"):
            import free_panel
            free_panel.start(job["_claim"], job["_user_answer"], job["_user_verdict"],
                             job["_sources"], job)
        else:
            import custom_runner
            custom_runner.start_commit_phase(
                job["_claim"], job["_user_answer"], job["_api_key"], job,
                sources_raw=job.get("_sources", ""), local=_local_config(),
            )
        # Lock is intentionally NOT released here — held until reveal completes.
        # If the user never reveals, _CUSTOM_TIMEOUT_SECS background check releases it.
    except Exception as e:
        job["status"] = "error"
        job["error"]  = str(e)
        job["phase"]  = "error"
        _scrub_job_secrets(job)
        with _custom_lock:
            _custom_running = False


def _run_custom_reveal_phase(job_id: str):
    global _custom_running
    job = _custom_jobs[job_id]
    try:
        if job.get("_free"):
            import free_panel
            free_panel.finish(job["_claim"], job["_user_answer"], job["_user_verdict"], job)
        else:
            import custom_runner
            custom_runner.finish_reveal_phase(
                job["_claim"], job["_user_answer"], job, job["_api_key"],
                local=_local_config(),
            )
    except Exception as e:
        job["status"] = "error"
        job["error"]  = str(e)
        job["phase"]  = "error"
    finally:
        _scrub_job_secrets(job)
        with _custom_lock:
            _custom_running = False


def _custom_timeout_watchdog():
    """Release the custom demo lock if a run gets stuck in any non-terminal phase.

    Also scrubs secrets from finished jobs and evicts them after the TTL, so
    the process never accumulates API keys or job state across its lifetime.
    The whole sweep is exception-guarded: this thread must never die — a dead
    watchdog means a stuck run holds the demo lock until the next redeploy.
    """
    global _custom_running
    while True:
        time.sleep(60)
        try:
            now = time.time()
            # list() snapshot: request threads insert into _custom_jobs
            # concurrently, and dict mutation during iteration raises.
            for job_id, job in list(_custom_jobs.items()):
                phase = job.get("phase", "")
                age   = now - job.get("_started_at", 0)
                if phase in ("done", "error"):
                    _scrub_job_secrets(job)
                    if age > _CUSTOM_JOB_TTL_SECS:
                        _custom_jobs.pop(job_id, None)
                elif _custom_running and (
                    age > _CUSTOM_TIMEOUT_SECS
                    # No-key panel: a visitor who never clicks Reveal must not
                    # block everybody else for the full half hour.
                    or (phase == "awaiting_reveal" and now > job.get("_reveal_by", float("inf")))
                ):
                    print(f"Watchdog: releasing stuck job in phase={phase!r} after {age:.0f}s", flush=True)
                    job["phase"]  = "error"
                    job["status"] = "error"
                    job["error"]  = (
                        f"Session timed out in phase '{phase}' after "
                        f"{int(age // 60)} minutes."
                    )
                    _scrub_job_secrets(job)
                    with _custom_lock:
                        _custom_running = False
        except Exception as e:
            print(f"Watchdog sweep error (ignored): {e}", flush=True)


threading.Thread(target=_custom_timeout_watchdog, daemon=True).start()


# ── HTML ───────────────────────────────────────────────────────────────────────

_DEMO_HTML = """<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>ValiChord — Reproducibility Validation Protocol</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600&family=Newsreader:ital,wght@0,400;0,600;1,400&display=swap" rel="stylesheet">
<style>
:root{--bg:#07070f;--surface:#0b0b18;--surface2:#0e0e1c;--border:#141424;--border2:#1e1e30;--text:#c8c4bc;--dim:#6b6880;--accent:#4a90d9;--green:#4caf50;--yellow:#ffc107;--red:#e57373;--r:12px}
*{box-sizing:border-box;margin:0;padding:0}
body{background:var(--bg);color:var(--text);font-family:'DM Sans',system-ui,sans-serif;min-height:100vh;-webkit-font-smoothing:antialiased}
header{background:var(--surface);border-bottom:1px solid var(--border);padding:0 2rem;height:64px;display:flex;align-items:center;gap:1rem}
.logo-img{height:40px;width:auto;border-radius:6px}
.tag{font-size:.72rem;color:var(--dim);letter-spacing:.04em}
header a.gh{color:var(--dim);font-size:.8rem;text-decoration:none;padding:.3rem .7rem;border:1px solid var(--border);border-radius:6px;transition:all .2s}
header a.gh:hover{border-color:var(--accent);color:var(--text)}
.holo-link{margin-left:auto;display:flex;flex-direction:column;align-items:center;gap:.1rem;text-decoration:none;padding:.2rem .5rem;border-radius:6px;transition:opacity .2s;flex-shrink:0}
.holo-link:hover{opacity:.75}
.holo-built{font-size:.58rem;color:var(--dim);text-transform:uppercase;letter-spacing:.09em}
.holo-logo{height:22px;width:auto}
main{max-width:680px;margin:0 auto;padding:3rem 1.5rem 5rem}
.hero{margin-bottom:2.5rem}
.hero h1{font-family:'Newsreader',Georgia,serif;font-size:2.2rem;font-weight:600;line-height:1.2;margin-bottom:.8rem;letter-spacing:-.01em}
.hero-lead{color:var(--dim);line-height:1.75;font-size:.95rem;max-width:580px}
.hero-lead em{color:var(--text);font-style:normal}
.section-label{display:flex;align-items:center;gap:.7rem;font-size:.68rem;text-transform:uppercase;letter-spacing:.12em;color:var(--accent);margin-bottom:.8rem;font-weight:600}
.section-label::after{content:'';flex:1;height:1px;background:var(--border2)}
.card{background:var(--surface);border:1px solid var(--border);border-radius:var(--r);padding:1.5rem;margin-bottom:1rem}
.card-primary{border-color:var(--border2);background:linear-gradient(155deg,#0c0c20 0%,var(--surface) 60%)}
.card h2{font-size:1rem;font-weight:600;margin-bottom:.55rem}
.card p{color:var(--dim);font-size:.875rem;line-height:1.65;margin-bottom:.5rem}
.card p:last-child{margin-bottom:0}
.btn{background:var(--accent);color:#fff;border:none;padding:.65rem 1.4rem;border-radius:8px;cursor:pointer;font-size:.875rem;font-family:inherit;font-weight:500;transition:all .2s;display:inline-block;margin-top:1.1rem}
.btn:hover:not(:disabled){background:#5a9fe8}
.btn:disabled{opacity:.3;cursor:not-allowed;animation:none!important}
.btn-muted{background:var(--surface2);border:1px solid var(--border);color:var(--text)}
.btn-muted:hover:not(:disabled){border-color:var(--accent);background:var(--surface2)}
.btn-ghost{background:transparent;border:1px solid var(--border);color:var(--dim);padding:.4rem .9rem;border-radius:6px;cursor:pointer;font-size:.8rem;font-family:inherit;transition:all .2s;margin-top:.5rem}
.btn-ghost:hover{border-color:var(--accent);color:var(--text)}
.examples-box{border:1px solid var(--accent);border-radius:10px;padding:.9rem 1rem;margin:.9rem 0 1rem;background:rgba(74,144,217,.07)}
.examples-title{font-size:.95rem;font-weight:600;color:var(--text);margin-bottom:.25rem}
.examples-sub{font-size:.8rem;color:var(--text);opacity:.8;line-height:1.5;margin-bottom:.3rem}
.btn-example{background:var(--surface2);border:1px solid var(--accent);color:var(--text);padding:.55rem 1.1rem;border-radius:8px;cursor:pointer;font-size:.9rem;font-family:inherit;font-weight:500;margin:.45rem .5rem 0 0;transition:all .2s}
.btn-example:hover{background:var(--accent);color:#fff}
.field-label{display:block;font-size:.78rem;color:var(--dim);margin:.9rem 0 .3rem;letter-spacing:.02em}
textarea,select,input[type=password]{width:100%;background:#0d0d1a;border:1px solid var(--border);border-radius:6px;padding:.6rem .8rem;color:var(--text);font-size:.85rem;font-family:inherit;resize:vertical;outline:none;transition:border-color .2s}
textarea:focus,input[type=password]:focus{border-color:var(--accent)}
textarea{min-height:76px}
.key-note{font-size:.75rem;color:var(--dim);margin-top:.35rem;line-height:1.55}
.commit-row{display:flex;align-items:center;gap:.75rem;padding:.35rem 0;font-size:.875rem;color:var(--dim)}
.commit-row.done{color:var(--text)}
.vdot{width:13px;height:13px;border-radius:50%;border:2px solid var(--border);flex-shrink:0;transition:all .3s}
.vdot.active{border-color:var(--accent);background:var(--accent);animation:pulse 1.2s infinite}
.vdot.done{border-color:var(--green);background:var(--green)}
.reveal-prompt{font-size:.875rem;color:var(--green);margin:.9rem 0 .25rem;font-weight:500;line-height:1.55}
@keyframes readyPulse{0%,100%{box-shadow:0 0 0 0 rgba(76,175,80,.75)}50%{box-shadow:0 0 0 14px rgba(76,175,80,0)}}
.btn-ready{background:var(--green)!important;animation:readyPulse 1.2s ease-in-out infinite}
.result-box{background:var(--bg);border:1px solid var(--green);border-radius:10px;padding:1.1rem 1.25rem;margin-top:1rem}
.outcome{font-size:1.05rem;font-weight:600;color:var(--green)}
.detail{font-size:.78rem;color:var(--dim);margin-top:.2rem}
.comparison-summary{font-size:.875rem;color:var(--text);margin:.65rem 0;line-height:1.6}
.verdicts{margin-top:.6rem}
.vrow{font-size:.78rem;color:var(--dim);padding:.2rem 0;line-height:1.55}
.researcher-reveal{background:#0d0d1a;border:1px solid var(--border);border-radius:6px;padding:.65rem .9rem;margin:.6rem 0;font-size:.82rem;color:var(--text);line-height:1.55}
.researcher-reveal strong{color:var(--dim);display:block;margin-bottom:.3rem;font-size:.7rem;text-transform:uppercase;letter-spacing:.07em}
.share{margin-top:.75rem;font-size:.78rem;color:var(--dim)}
.share a{color:var(--accent);word-break:break-all}
.verify-section{margin-top:.9rem;padding-top:.9rem;border-top:1px solid var(--border)}
.verify-section p{font-size:.78rem;color:var(--dim);line-height:1.6;margin-bottom:.4rem}
.curl-cmd{background:#0d0d1a;border:1px solid var(--border);border-radius:6px;padding:.5rem .8rem;font-family:monospace;font-size:.72rem;color:#a0c8ff;word-break:break-all;margin:.4rem 0}
.raw-json{background:#0d0d1a;border:1px solid var(--border);border-radius:6px;padding:.75rem;font-family:monospace;font-size:.72rem;color:var(--text);white-space:pre-wrap;word-break:break-all;margin-top:.5rem;display:none}
.err{background:#1a0a0a;border:1px solid #5c2020;border-radius:10px;padding:.9rem 1rem;margin-top:.75rem;color:var(--red);font-size:.85rem;line-height:1.5}
.busy{color:var(--yellow);font-size:.82rem;margin-top:.5rem;line-height:1.5}
/* accordion */
.explainers{margin:2rem 0}
details{border:1px solid var(--border);border-radius:var(--r);margin-bottom:.45rem;background:var(--surface);overflow:hidden}
summary{padding:.85rem 1.2rem;cursor:pointer;font-size:.88rem;font-weight:500;list-style:none;display:flex;justify-content:space-between;align-items:center;user-select:none}
summary::-webkit-details-marker{display:none}
summary::after{content:'▸';color:var(--dim);transition:transform .2s;font-size:.82rem;margin-left:.75rem;flex-shrink:0}
details[open]>summary{color:var(--accent)}
details[open]>summary::after{transform:rotate(90deg)}
.expand-body{padding:.1rem 1.2rem 1.1rem;border-top:1px solid var(--border)}
.expand-body p{color:var(--dim);font-size:.875rem;line-height:1.72;margin-top:.65rem}
.expand-body strong{color:var(--text);font-weight:500}
.expand-body em{color:var(--text);font-style:normal;font-weight:500}
@keyframes pulse{0%,100%{opacity:1}50%{opacity:.4}}
</style>
</head>
<body>
<header>
  <img src="/static/valichord-logo.jpeg" alt="ValiChord" class="logo-img">
  <span class="tag">Reproducibility Validation Protocol</span>
  <a class="holo-link" href="https://www.holochain.org" target="_blank">
    <span class="holo-built">Built on</span>
    <img src="/static/holochain-logo.png" alt="Holochain" class="holo-logo">
  </a>
  <a class="gh" href="https://github.com/ValiChord/ValiChord" target="_blank">Source →</a>
</header>
<main>

<div class="hero">
  <h1>Prove it. Independently.</h1>
  <p class="hero-lead" id="heroLead">ValiChord asks one question: <em>can an independent party arrive at the same result as the researcher — without anyone being able to change their answer after seeing others'?</em> State a hypothesis, seal your answer, and watch three AI validators research it blind. The reveal is yours to trigger.</p>
</div>

<!-- ── Your Hypothesis — PRIMARY ─────────────────────────────────────────── -->
<div class="section-label">Your Hypothesis</div>

<div class="card card-primary" id="customInputCard">
  <h2>State a hypothesis. Seal your answer. Let the validators run.</h2>

  <div class="examples-box">
    <div class="examples-title">Try a ready-made check</div>
    <div class="examples-sub">One click fills everything in. The answer can be worked out from the evidence given, so the validators recount rather than give opinions.</div>
    <button type="button" class="btn-example" onclick="fillExample('audit')">🗳️ Election audit recount</button>
    <button type="button" class="btn-example" onclick="fillExample('lab')">🧪 Lab result re-check</button>
    <p class="key-note" id="exampleNote" style="display:none"></p>
  </div>

  <p id="cardIntro">Or write your own. Enter any evaluable claim — scientific, empirical, philosophical, or evidence-based. Write your verdict in the answer field. That answer is cryptographically hashed and committed to the distributed network <em>before</em> the three AI validators begin their independent research. They cannot see your answer. They cannot see each other's. Only after all three have committed can you trigger the reveal.</p>

  <label class="field-label">Hypothesis or claim</label>
  <textarea id="customClaim" rows="3" placeholder="e.g. Regular aerobic exercise reduces resting heart rate in healthy adults" oninput="checkCustomReady()"></textarea>

  <label class="field-label">Your answer <span style="font-weight:400;color:var(--dim)">(sealed before validators start — they cannot see this)</span></label>
  <textarea id="customAnswer" rows="4" placeholder="State your position and reasoning. This is hashed and committed to the DHT before the validators begin." oninput="checkCustomReady()"></textarea>

  <div id="verdictWrap" style="display:none">
    <label class="field-label" for="customVerdict">Your verdict <span style="font-weight:400;color:var(--dim)">(sealed with your answer)</span></label>
    <select id="customVerdict" onchange="checkCustomReady()">
      <option value="">Choose…</option>
      <option value="Supported">Supported: the evidence backs the claim</option>
      <option value="PartiallySupported">Partly supported: mixed or incomplete</option>
      <option value="NotSupported">Not supported: the evidence contradicts it or does not cover it</option>
    </select>
  </div>

  <div id="sourcesWrap" style="display:none">
    <label class="field-label">Source material <span style="font-weight:400;color:var(--dim)">(the validators judge your claim against this, and nothing else)</span></label>
    <textarea id="customSources" rows="8" placeholder="Paste the evidence the validators should weigh. Separate multiple sources with a line containing only ---" oninput="checkCustomReady()"></textarea>
    <p class="key-note">Each source is hashed (SHA-256) and sealed together with your answer before the validators start, so the evidence cannot be swapped afterwards. The validators have no internet access, and every quote they give back is checked against the text you pasted.</p>
  </div>

  <div id="freeWrap" style="display:none">
    <p class="key-note"><strong id="freeLeft">No key or account needed.</strong> <span id="freePanelNote"></span></p>
    <p class="key-note">⚠️ Do not paste anything private. Your text is sent to outside AI services, which may keep it or train on it. The permanent public record holds only the verdicts, the model names and fingerprints, not your text.</p>
  </div>

  <div id="keyWrap">
    <label class="field-label">Your Anthropic API key</label>
    <input id="customKey" type="password" placeholder="sk-ant-…" oninput="checkCustomReady()">
    <p class="key-note">Runs 3 Claude validators with live web search and multi-step reasoning. Estimated cost: $0.50–1.50. Sent over HTTPS, used only for this run, never stored.</p>
  </div>
  <button type="button" class="btn-ghost" id="modeSwitch" style="display:none" onclick="switchMode()"></button>

  <button class="btn" id="customSubmitBtn" onclick="startCustomDemo()" disabled>Seal my answer and start validation</button>
  <div id="customBusyMsg" class="busy" style="display:none"></div>
</div>

<div class="card" id="customProgressCard" style="display:none">
  <h2>Commit phase — blind</h2>
  <div class="commit-row done" id="researcherCommitRow">
    <span class="vdot done"></span> Your answer sealed on DHT
  </div>
  <p class="key-note" id="answeredNote" style="display:none"></p>
  <div id="validatorRows"></div>
  <p class="reveal-prompt" id="revealPrompt" style="display:none">All validators have committed. No one can change their verdict now.<br>Click below to unseal your answer.</p>
  <button class="btn" id="revealBtn" disabled onclick="triggerReveal()">Reveal my answer</button>
  <div id="customResultArea"></div>
</div>

<!-- ── Explainers ─────────────────────────────────────────────────────────── -->
<div class="explainers">

  <details>
    <summary>How does this ValiChord demo work?</summary>
    <div class="expand-body">
      <p>The mathematical engine at ValiChord's core is a <strong>commit-reveal protocol</strong> — a cryptographic primitive invented by Manuel Blum in 1981 to solve a deceptively simple problem: how can two people who don't trust each other flip a fair coin over a telephone? One person hashes their guess and shares the hash; the coin is flipped; then they reveal their guess. Neither can change their mind after seeing the outcome. ValiChord takes that primitive — invented for flipping coins — and turns it into a mirror for institutional truth.</p>
      <p>Every party — the researcher and each validator — cryptographically hashes and seals their verdict <em>before</em> anyone reveals anything. These commitments are stored on a Holochain DHT: a distributed hash table where no single node is in charge. Once all commitments are on the network, you trigger the reveal phase. Because every sealed hash is already public and <strong>immutable</strong> before any answer is revealed, an answer changed after the fact can never match its prior commitment — and on production ValiChord networks the revealing party's app refuses any reveal that does not match its commitment, while every peer checks that each published verdict points back to a commitment made beforehand. No last-mover advantage. No institutional pressure that could nudge a result retroactively.</p>
      <p>In this demo, the Holochain conductors run on a dedicated server so you don't need to install anything. In the full protocol, every participant runs their own conductor — the network is entirely peer-to-peer with no central infrastructure at all.</p>
      <p>The final HarmonyRecord is written to the DHT with a permanent, content-addressed hash you can fetch from any node, independently of this website. What you get is not just a verdict — it's <strong>proof of the process</strong>. The record shows who committed what, and in what order. That's what makes it trustworthy.</p>
    </div>
  </details>

  <details>
    <summary>Why is this remarkable?</summary>
    <div class="expand-body">
      <p>Throughout the history of computing, architectures have been built to answer one of two questions. The first: <em>"Is this data mathematically valid and unchanged?"</em> — solved by cryptography, hash trees, digital signatures. The second: <em>"What do the majority of nodes or humans say is true?"</em> — solved by Byzantine fault tolerance, voting systems, and peer review. ValiChord is the first architecture designed to use the mathematical tools of the <em>first</em> question to address the social dynamics of the <em>second</em>.</p>
      <p>The dynamic it addresses is well-documented in the literature: when reviewers can see each other's conclusions, they tend to converge — not always because the evidence demands it, but because professional context shapes interpretation. This is the same anchoring and information-cascade effect that motivated the invention of double-blind trials. ValiChord makes that convergence <strong>structurally impossible</strong> during the commit phase. There is no mechanism — technically, not just procedurally — by which a validator can adjust their verdict after seeing anyone else's.</p>
      <p>Science's reproducibility challenges are well-documented across disciplines — results that cannot be independently verified erode confidence in the research base over time. ValiChord adds a layer of <strong>cryptographic proof of process</strong> alongside institutional trust. The hash on the DHT is as permanent and tamper-evident as the laws of mathematics allow. Clinical trials. Economic forecasts. Environmental assessments. Policy research. Anywhere a verdict can be influenced by seeing other verdicts first, ValiChord provides a layer of structural independence that didn't previously exist at scale.</p>
    </div>
  </details>

  <details>
    <summary>Why Holochain — and not a blockchain?</summary>
    <div class="expand-body">
      <p>Between 2018 and 2023, dozens of decentralised science (DeSci) projects launched with the promise that blockchains would fix reproducibility. Essentially all of them failed or were quietly abandoned. The reasons were structural. Patient clinical data cannot be written to an un-erasable public ledger under GDPR. Blockchain fees make heavy computational workloads prohibitive. And most critically: proving <em>who</em> wrote data and <em>when</em> says nothing about whether the data is <em>reproducible</em>. The blockchain proved the ledger was immutable, not the science.</p>
      <p>ValiChord is built on <strong>Holochain</strong> — architecturally different from the ground up. Holochain is <strong>agent-centric</strong>: every participant maintains their own cryptographically signed source chain, and shared state lives in a DHT where each node holds and validates only a slice of the whole. There is no global ledger. No miners. No tokens. No gas fees. Sensitive data stays locked in private conductor cells; only un-invertible commitment hashes cross the public network. <strong>The network scales with its users</strong> — the more participants, the more resilient it becomes — rather than being bottlenecked by them.</p>
      <p>The Oracle DHT nodes you see during a run are live Holochain conductors. The HarmonyRecord they produce carries the same cryptographic guarantees as a blockchain record — tamper-evident, content-addressed, independently fetchable from any node — without the cost, latency, energy, or data-privacy penalties.</p>
    </div>
  </details>

  <details>
    <summary>Why not just use a central server?</summary>
    <div class="expand-body">
      <p>A central server is a single point of trust — and therefore a single point of vulnerability. It owns the timestamps, the commitment records, and the reveal log. It can be compromised, taken offline, or subject to legal or institutional pressures that have nothing to do with the science it's meant to protect. Even with the best intentions, no central system can offer independent proof of its own integrity.</p>
      <p>ValiChord stores commitments across a distributed network of independent nodes. The hash you receive after a run is <strong>independently fetchable from any node</strong> — it doesn't route through this website at all. You can verify it yourself with a single <code style="color:#a0c8ff;font-size:.85em">curl</code> command, from your own machine, right now. No login, no account, no trust in us required.</p>
      <p>That's the trust layer a centralised system structurally cannot offer: <strong>the ability to verify without asking permission</strong>. The record's integrity doesn't depend on trusting any single organisation.</p>
    </div>
  </details>

  <details>
    <summary>What if the validators disagree?</summary>
    <div class="expand-body">
      <p>That <em>is</em> the result. ValiChord doesn't determine who is <strong>right</strong> — it determines whether the process was <strong>independent</strong>.</p>
      <p>For roughly 350 years, the historical solution to verifying claims has been institutional: double-blind panels, expert auditors, centralised peer review. These systems share a well-known structural limitation — a tendency toward what might be called <em>coordinated legitimacy</em>. Reviewers naturally bring awareness of each other's reputations and institutional contexts. Panels that deliberate together tend to reach consensus — usually a strength, but one that can smooth over genuine disagreement. Systems that aggregate opinions often reduce them to a pass/fail metric, erasing the precise texture of where and why a dispute arose.</p>
      <p>ValiChord makes that smoothing impossible. When validators disagree, the HarmonyRecord archives the disagreement in full — the exact verdicts, confidence levels, and reasoning of each independent party — permanently and without the possibility of retrospective adjustment. A "Divergent" or "PartiallyReproduced" result is not a failure. It is the most accurate answer science can give when the evidence is genuinely mixed. <strong>Independent disagreement, preserved in full, is more scientifically valuable than consensus shaped by who was in the room.</strong></p>
    </div>
  </details>

</div>

</main>
<script>
const VALICHORD_LOCAL=__VALICHORD_LOCAL__;
const VALICHORD_FREE=__VALICHORD_FREE__;
// 'free' = no-key panel, 'key' = the visitor's own Anthropic key, 'local' = this machine.
let MODE=VALICHORD_LOCAL?'local':(VALICHORD_FREE?'free':'key');
const usesSources=()=>MODE!=='key';
let seated=0; // no-key panel: how many models answered, once that is settled
const panelSize=()=>MODE==='free'?(seated||__PANEL_SIZE__):3;
const maxPollMs=()=>(MODE==='free'?15:8)*60*1000;
const show=(id,on)=>{document.getElementById(id).style.display=on?'block':'none';};

// ── No-key panel ──────────────────────────────────────────────────────────────
let KEY_HERO='',KEY_INTRO='';
function applyMode(){
  if(!VALICHORD_FREE)return;
  const free=MODE==='free',n=panelSize();
  show('keyWrap',!free);show('freeWrap',free);show('sourcesWrap',free);show('verdictWrap',free);
  const hero=document.getElementById('heroLead'),intro=document.getElementById('cardIntro');
  if(free){
    hero.innerHTML=`ValiChord asks one question: <em>can independent parties reach the same reading of the same evidence — without anyone being able to change their answer after seeing others’?</em> State a claim, paste the evidence, seal your answer, and up to ${n} different AI models judge it blind. The reveal is yours to trigger.`;
    intro.textContent=`Or write your own. Enter a claim and the evidence it should be judged against. Your answer is sealed before the AI models begin. They cannot see it, and they cannot see each other’s.`;
    document.getElementById('freePanelNote').textContent=`We ask ${n} different free AI models to judge your claim, using only the evidence you paste. We don't expect all ${n} to reply: these are free services shared with many other people, and some may be busy. We wait up to 45 seconds, then go ahead with the ones that answered, and we always tell you how many that was.`;
  }else{hero.innerHTML=KEY_HERO;intro.innerHTML=KEY_INTRO;}
  const sw=document.getElementById('modeSwitch');
  sw.style.display='inline-block';
  sw.textContent=free?'Use my own Anthropic key instead (3 Claude validators with web search)':'Back to the free panel (no key needed)';
  checkCustomReady();
}
function switchMode(){MODE=MODE==='free'?'key':'free';applyMode();}
function refreshFree(){
  if(!VALICHORD_FREE)return;
  fetch('/demo/panel-status').then(r=>r.json()).then(s=>{
    const el=document.getElementById('freeLeft');
    if(s.checks_left===null||s.checks_left===undefined)return;
    el.textContent=s.available
      ?`No key or account needed. Up to ${s.checks_left} free check${s.checks_left===1?'':'s'} left today, shared by all visitors.`
      :"Today's free checks have all been used. They reset at midnight UTC.";
  }).catch(()=>{});
}
document.addEventListener('DOMContentLoaded',function(){
  KEY_HERO=document.getElementById('heroLead').innerHTML;KEY_INTRO=document.getElementById('cardIntro').innerHTML;
  applyMode();refreshFree();
});

// Local mode swaps the third input and the copy that describes it. The key
// field is hidden rather than removed: checkCustomReady() reads it, and a
// missing node would throw there and leave the submit button dead for good.
document.addEventListener('DOMContentLoaded',function(){
  if(!VALICHORD_LOCAL)return;
  document.getElementById('keyWrap').style.display='none';
  document.getElementById('sourcesWrap').style.display='block';
  const hero=document.getElementById('heroLead');
  if(hero)hero.innerHTML="ValiChord asks one question: <em>can independent parties reach the same reading of the same evidence — without anyone being able to change their answer after seeing others'?</em> State a claim, paste your sources, seal your answer, and three models on this machine weigh it blind. No account, no API key, nothing leaves the room.";
  const intro=document.getElementById('cardIntro');
  if(intro)intro.textContent="Enter a claim and the source material it should be judged against. Your answer is hashed and committed to the distributed network before the three validators begin — and so are your sources, so the evidence cannot be changed afterwards. Each validator is a different model running on this machine. They cannot see your answer, and they cannot see each other's.";
});

// ── Ready-made checks (2026-10-19) ─────────────────────────────────────────────
// The same shape outside AI evaluation: the answer can be RE-DERIVED from the
// evidence in the claim, so the validators recount or recompute rather than
// opine. Data are illustrative. Each has a trap a non-independent checker would
// miss: one mismatched ballot; raw readings above a limit that the reportable
// result is not. No backslashes here: this page is a plain Python string.
const EXAMPLES={
  audit:{
    claim:`Risk-limiting audit check (illustrative data). An audit board hand-read the 24 randomly sampled paper ballots below and compared each with the voting machine's record of that ballot. Claim: the paper ballots match the machine records on all 24 ballots.`,
    data:`B-001 machine: A | paper: A
B-002 machine: B | paper: B
B-003 machine: A | paper: A
B-004 machine: A | paper: A
B-005 machine: B | paper: B
B-006 machine: A | paper: A
B-007 machine: A | paper: A
B-008 machine: B | paper: B
B-009 machine: A | paper: A
B-010 machine: A | paper: A
B-011 machine: A | paper: A
B-012 machine: B | paper: B
B-013 machine: A | paper: A
B-014 machine: B | paper: B
B-015 machine: A | paper: A
B-016 machine: A | paper: A
B-017 machine: A | paper: B
B-018 machine: B | paper: B
B-019 machine: A | paper: A
B-020 machine: A | paper: A
B-021 machine: B | paper: B
B-022 machine: A | paper: A
B-023 machine: A | paper: A
B-024 machine: B | paper: B`,
    answer:`False. 23 of the 24 match, but ballot B-017 does not: the machine recorded A and the paper ballot shows B.`,
    note:`Like an election audit: each validator recounts the sample independently and seals its finding before seeing yours or each other's. The answer is pre-filled with one reading; edit it before sealing. Try sealing a wrong answer: the disagreement is recorded permanently.`
  },
  lab:{
    claim:`Laboratory result re-check (illustrative data and reporting rule, not any real laboratory's procedure). Three replicate measurements of one blood sample gave 82.1, 83.4 and 81.9 mg of alcohol per 100 ml. The laboratory's stated reporting rule: take the mean of the replicates, deduct 6% for measurement uncertainty, and round down to a whole number. Claim: the reportable result is above the limit of 80 mg per 100 ml.`,
    data:`Replicate 1: 82.1 mg/100 ml
Replicate 2: 83.4 mg/100 ml
Replicate 3: 81.9 mg/100 ml
Reporting rule: mean of replicates, minus 6%, rounded down to a whole number.
Limit: 80 mg/100 ml.`,
    answer:`False. The mean is 82.47; minus 6% gives 77.52; rounded down, 77. The reportable result is below 80, even though every raw reading is above it.`,
    note:`Like a blind second check in a forensic lab: each validator recomputes the result without seeing the first answer. The answer is pre-filled with one reading; edit it before sealing. Try sealing a wrong answer: the disagreement is recorded permanently.`
  }
};
function fillExample(name){
  const ex=EXAMPLES[name];
  if(!ex)return;
  // Local mode judges against the Sources field, so the data goes there and
  // the claim stays short. The web path has no Sources field: the data rides
  // inside the claim, which is what the validators read.
  if(usesSources()){
    document.getElementById('customVerdict').value='NotSupported';
    document.getElementById('customClaim').value=ex.claim;
    document.getElementById('customSources').value=ex.data;
  }else{
    document.getElementById('customClaim').value=ex.claim+'  Evidence: '+ex.data.split(String.fromCharCode(10)).join('; ');
  }
  document.getElementById('customAnswer').value=ex.answer;
  const n=document.getElementById('exampleNote');
  n.textContent=ex.note;n.style.display='block';
  checkCustomReady();
}

// ── Custom demo ───────────────────────────────────────────────────────────────
let customPoll=null,customJobId=null,customPollStart=null;
function checkCustomReady(){
  const claim=document.getElementById('customClaim').value.trim();
  const answer=document.getElementById('customAnswer').value.trim();
  const ok=usesSources()
    ? (claim&&answer&&document.getElementById('customSources').value.trim()
       &&(MODE!=='free'||document.getElementById('customVerdict').value))
    : (claim&&answer&&document.getElementById('customKey').value.trim().startsWith('sk-ant-'));
  document.getElementById('customSubmitBtn').disabled=!ok;
}
function startCustomDemo(){
  const claim=document.getElementById('customClaim').value.trim();
  const answer=document.getElementById('customAnswer').value.trim();
  const key=MODE==='key'?document.getElementById('customKey').value.trim():'';
  const verdict=MODE==='free'?document.getElementById('customVerdict').value:'';
  const sources=usesSources()?document.getElementById('customSources').value:'';
  document.getElementById('customSubmitBtn').disabled=true;
  document.getElementById('customBusyMsg').style.display='none';
  document.getElementById('customInputCard').style.opacity='.5';
  const pc=document.getElementById('customProgressCard');
  pc.style.display='block';
  document.getElementById('customResultArea').innerHTML='';
  seated=0;show('answeredNote',false);show('validatorRows',MODE!=='free');
  setCustomDots(0);
  document.getElementById('revealPrompt').style.display='none';
  const rb=document.getElementById('revealBtn');
  rb.disabled=true;rb.classList.remove('btn-ready');rb.textContent='Reveal my answer';
  fetch('/demo/custom/run',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({claim,user_answer:answer,user_api_key:key,sources,user_verdict:verdict,mode:MODE})})
    .then(r=>r.json()).then(d=>{
      if(d.status==='busy'){
        document.getElementById('customBusyMsg').textContent=d.message;
        document.getElementById('customBusyMsg').style.display='block';
        document.getElementById('customSubmitBtn').disabled=false;
        document.getElementById('customInputCard').style.opacity='1';
        pc.style.display='none';return;
      }
      if(d.error||!d.job_id){
        showErr('customResultArea',d.error||'Failed to start: '+JSON.stringify(d));
        document.getElementById('customSubmitBtn').disabled=false;
        document.getElementById('customInputCard').style.opacity='1';return;
      }
      customJobId=d.job_id;
      customPollStart=Date.now();customPoll=setInterval(()=>pollCustom(d.job_id),2000);
    }).catch(e=>{
      showErr('customResultArea','Network error: '+e.message);
      document.getElementById('customSubmitBtn').disabled=false;
      document.getElementById('customInputCard').style.opacity='1';
    });
}
function pollCustom(id){
  if(customPollStart&&Date.now()-customPollStart>maxPollMs()){
    clearInterval(customPoll);
    showErr('customResultArea','Demo timed out. The run may still be processing — refresh to check.');
    document.getElementById('customSubmitBtn').disabled=false;
    document.getElementById('customInputCard').style.opacity='1';
    return;
  }
  fetch('/demo/custom/result/'+id).then(r=>r.json()).then(j=>{
    if(j.models_asked&&j.status==='running'){
      const asking=j.phase==='asking';
      if(!asking)seated=j.models_answered;
      show('answeredNote',true);
      document.getElementById('answeredNote').textContent=asking
        ?`${j.models_answered} of ${j.models_asked} AI models have answered so far. We wait up to 45 seconds.`
        :`${j.models_answered} of ${j.models_asked} AI models answered.`+(j.models_answered<j.models_asked?' The others were busy or too slow, so we carry on without them.':'');
    }
    show('validatorRows',j.phase!=='asking');
    setCustomDots(j.validators_committed||0);
    if(j.phase==='awaiting_reveal'){clearInterval(customPoll);enableRevealBtn();}
    else if(j.phase==='revealing'){}
    else if(j.status==='done'){
      clearInterval(customPoll);showCustomResult(j.result);refreshFree();
      document.getElementById('customInputCard').style.opacity='1';
      document.getElementById('customSubmitBtn').disabled=false;
    } else if(j.status==='error'){
      clearInterval(customPoll);showErr('customResultArea',j.error||'Unknown error');
      document.getElementById('customInputCard').style.opacity='1';
      document.getElementById('customSubmitBtn').disabled=false;
    }
  }).catch(e=>console.error('custom poll:',e));
}
function setCustomDots(count){
  const n=panelSize(),box=document.getElementById('validatorRows');
  if(box.childElementCount!==n){
    box.innerHTML=Array.from({length:n},(_,k)=>k+1).map(i=>`<div class="commit-row" id="v${i}row"><span class="vdot" id="cv${i}"></span><span id="v${i}label"></span></div>`).join('');
  }
  const labels=Array.from({length:n},(_,k)=>'Validator '+(k+1));
  for(let i=1;i<=n;i++){
    const dot=document.getElementById('cv'+i),row=document.getElementById('v'+i+'row'),lbl=document.getElementById('v'+i+'label');
    if(i<=count){dot.className='vdot done';row.className='commit-row done';lbl.textContent=labels[i-1]+' committed ✓';}
    else if(i===count+1){dot.className='vdot active';row.className='commit-row';lbl.textContent=labels[i-1]+(MODE==='free'?' sealing…':' researching…');}
    else{dot.className='vdot';row.className='commit-row';lbl.textContent=labels[i-1]+' waiting…';}
  }
}
function enableRevealBtn(){
  setCustomDots(panelSize());
  document.getElementById('revealPrompt').style.display='block';
  const btn=document.getElementById('revealBtn');
  btn.disabled=false;btn.classList.add('btn-ready');
}
function triggerReveal(){
  const btn=document.getElementById('revealBtn');
  btn.disabled=true;btn.classList.remove('btn-ready');btn.textContent='Revealing…';
  document.getElementById('revealPrompt').style.display='none';
  fetch('/demo/custom/reveal/'+customJobId,{method:'POST'})
    .then(r=>r.json()).then(d=>{
      if(d.error){showErr('customResultArea',d.error);return;}
      customPollStart=Date.now();customPoll=setInterval(()=>pollCustom(customJobId),2000);
    }).catch(e=>showErr('customResultArea','Network error: '+e.message));
}

// ── Results ───────────────────────────────────────────────────────────────────
function esc(s){return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}
const OUTCOME_LABEL={'Reproduced':'Aligned with validators','PartiallyReproduced':'Partially aligned','NotReproduced':'Diverged from validators','FailedToReproduce':'Failed to reproduce','UnableToAssess':'Unable to assess'};
function showCustomResult(r){
  const rows=(r.validator_verdicts||[]).map(v=>{
    // A quote that is not in the cited source is the failure this demo exists
    // to expose, so it is shown and marked rather than quietly dropped.
    const ev=(v.evidence||[]).map(e=>{
      const ok=!!e.verified;
      const tag=ok?'\u2713 found in source '+esc(e.source):'\u26a0 NOT found in source '+esc(e.source);
      const col=ok?'var(--dim)':'#b3261e';
      return `<div style="margin:.4rem 0 .4rem 1rem;border-left:3px solid ${col};padding-left:.6rem">`
        +`<div style="font-size:.8rem;color:${col}">${tag}`
        +(e.sha256?` · sha256 ${esc(String(e.sha256).slice(0,12))}`:'')+`</div>`
        +`<div style="font-style:italic">${esc(e.quote)}</div></div>`;
    }).join('');
    const who=v.model?` <span style="color:var(--dim);font-size:.8rem">[${esc(v.model)}]</span>`:'';
    return `<div class="vrow">Validator ${esc(v.validator)}${who}: ${esc(v.outcome)} (${esc(v.confidence)}) — ${esc(v.reasoning)}${ev}</div>`;
  }).join('');
  const shareUrl=esc(r.record_url||''),curlCmd=r.record_url?'curl '+JSON.stringify(r.record_url):'',hashB64=encodeURIComponent(r.external_hash_b64||'');
  const outcomeLabel=OUTCOME_LABEL[r.outcome]||esc(r.outcome);
  document.getElementById('customResultArea').innerHTML=`<div class="result-box">
    <div class="outcome">${r.headline?esc(r.headline):outcomeLabel+' — '+esc(r.agreement_level)}</div>
    <div class="detail">${r.receipt?esc(r.validator_count)+' of '+esc(r.models_asked)+' AI models answered'+((r.models_silent||[]).length?'. Busy or too slow this time: '+r.models_silent.map(esc).join(', '):''):esc(r.validator_count)+'/'+panelSize()+' validators'} · your hypothesis</div>
    ${r.comparison_summary?`<div class="comparison-summary">${esc(r.comparison_summary)}</div>`:''}
    <div class="researcher-reveal"><strong>Your sealed answer (revealed now)</strong>${esc(r.researcher_answer||'')}</div>
    <div class="verdicts">${rows}</div>
    ${shareUrl?`<div class="share">Permanent record: <a href="${shareUrl}" target="_blank">${shareUrl}</a></div>`:''}
    <div class="verify-section">
      <p><strong>Is this real?</strong> Your answer hash was committed to the Oracle DHT before the validators started. Independently fetchable from any node:</p>
      ${curlCmd?`<div class="curl-cmd">${esc(curlCmd)}</div>`:''}
      ${hashB64?`<button class="btn-ghost" onclick="fetchRaw('${hashB64}')">Fetch raw record from Oracle →</button>`:''}
      <pre class="raw-json" id="customRawJson"></pre>
    </div>
    ${r.receipt?`<div class="verify-section"><p><strong>Keep your receipt.</strong> Your words are not on the public record, only fingerprints of them. This file is the only thing that can show what they stand for, and this site deletes its copy within the hour.</p><button class="btn-ghost" id="receiptBtn">Save my receipt</button></div>`:''}
    </div>`;
  if(r.receipt)document.getElementById('receiptBtn').onclick=()=>{
    const a=document.createElement('a');
    a.href=URL.createObjectURL(new Blob([JSON.stringify(r.receipt,null,2)],{type:'application/json'}));
    a.download='valichord-receipt.json';a.click();URL.revokeObjectURL(a.href);
  };
}
function fetchRaw(hashB64){
  const pre=document.getElementById('customRawJson');
  pre.style.display='block';pre.textContent='Fetching…';
  fetch('/demo/record/'+hashB64).then(r=>r.json()).then(d=>{pre.textContent=JSON.stringify(d,null,2);}).catch(e=>{pre.textContent='Error: '+e.message;});
}
function showErr(areaId,msg){
  const d=document.createElement('div');d.className='err';d.textContent=msg;
  document.getElementById(areaId).replaceChildren(d);
}
</script>
</body>
</html>"""


if __name__ == '__main__':
    port = int(os.environ.get('PORT', 8080))
    app.run(host='0.0.0.0', port=port, debug=False)
