"""Tolerance probe (cross-field screen, ranked step 3; fingerprints V4, V7).

Computes a set of typical research quantities on bit-identical input data and
prints them as JSON, with the environment it ran in. Run on many setups (OS,
CPU, Python/numpy/scipy versions, thread counts) by the one-off workflow in
workflow.yml.txt, then compared by analyse.py.

    python -I probe.py --repeats 3 --seeds 10 > out.json

Input data are built only from Generator.random() (uniform doubles from the
PCG64 bit stream, which is identical on every platform) and + - * /, so any
difference between setups comes from the computation, not the data. A data
fingerprint is printed to prove that.
"""
import argparse
import csv
import hashlib
import io
import json
import os
import platform
import sys
from contextlib import redirect_stdout

import numpy as np
import scipy
from scipy.integrate import solve_ivp
from scipy.optimize import minimize

HERE = os.path.dirname(os.path.abspath(__file__))
STUDY = os.path.join(HERE, "..", "..", "..", "demo", "synthetic_study")


def unif(seed, shape):
    return np.random.default_rng(seed).random(shape)


def normalish(seed, shape):
    u = unif(seed, (12,) + tuple(np.atleast_1d(shape)))
    return u.sum(axis=0) - 6.0  # Irwin-Hall: mean 0, var 1, platform-exact


DATA_FP = hashlib.sha256()
LIBM_FP = hashlib.sha256()  # inputs built with a maths-library function (sin): may differ by OS


def fp(a):
    DATA_FP.update(np.ascontiguousarray(a).tobytes())
    return a


# ---------- deterministic quantities ----------

def q_demo_study():
    """The demo's own study.py, pure Python floats (as published)."""
    rows = list(csv.DictReader(open(os.path.join(STUDY, "data.csv"))))
    xs = [float(r["x"]) for r in rows]
    ys = [float(r["y"]) for r in rows]
    n = len(xs)
    xm, ym = sum(xs) / n, sum(ys) / n
    num = sum((x - xm) * (y - ym) for x, y in zip(xs, ys))
    den = sum((x - xm) ** 2 for x in xs)
    slope = num / den
    return {"demo_slope": slope, "demo_intercept": ym - slope * xm}


def q_demo_study_numpy():
    a = np.loadtxt(os.path.join(STUDY, "data.csv"), delimiter=",", skiprows=1)
    X = np.column_stack([np.ones(len(a)), a[:, 0]])
    beta = np.linalg.lstsq(X, a[:, 1], rcond=None)[0]
    return {"demo_slope_lstsq": beta[1]}


def q_sums():
    x64 = fp(normalish(1, 1_000_000))
    x32 = x64.astype(np.float32)
    return {
        "sum_f64": float(np.sum(x64)),
        "sum_f32": float(np.sum(x32)),
        "dot_f32": float(np.dot(x32, x32)),
        "dot_f64": float(np.dot(x64, x64)),
        "mean_f32": float(np.mean(x32)),
    }


def q_ols_wellcond():
    X = fp(normalish(2, (5000, 10)))
    y = X @ np.arange(1, 11) + normalish(3, 5000)
    b = np.linalg.lstsq(X, y, rcond=None)[0]
    return {"ols_coef3": b[3]}


def q_ols_illcond():
    base = normalish(4, (2000, 1))
    X = np.column_stack([base, base + 1e-6 * normalish(5, (2000, 1)), normalish(6, (2000, 3))])
    fp(X)
    y = X[:, 0] + X[:, 1] + X[:, 2] + 0.1 * normalish(7, 2000)
    b = np.linalg.lstsq(X, y, rcond=None)[0]
    return {"illcond_coef0": b[0], "illcond_coef0_plus_1": b[0] + b[1], "illcond_cond": float(np.linalg.cond(X))}


def q_polyfit():
    x = np.linspace(0, 1, 50)
    noise = fp(normalish(8, 50))
    s6 = np.sin(6 * x)
    LIBM_FP.update(s6.tobytes())
    y = s6 + 0.01 * noise
    c = np.polyfit(x, y, 9)
    return {"poly9_c5": c[4], "poly9_fit_at_0.5": float(np.polyval(c, 0.5))}


def q_pca():
    Z = fp(normalish(9, (500, 50))) @ (np.eye(50) + 0.3 * normalish(10, (50, 50)))
    Z = Z - Z.mean(axis=0)
    s = np.linalg.svd(Z, compute_uv=False)
    return {"pca_ev_ratio1": float(s[0] ** 2 / (s ** 2).sum())}


def q_matmul_chain():
    M = np.eye(200, dtype=np.float32)
    for k in range(20):
        A = (normalish(100 + k, (200, 200)) / np.sqrt(200)).astype(np.float32)
        M = A @ M
        M /= np.float32(np.linalg.norm(M))
    return {"matmul_chain_f32_elem": float(M[7, 11])}


def q_logistic():
    X = fp(normalish(11, (2000, 20)))
    w_true = np.linspace(-1, 1, 20)
    y = (X @ w_true + normalish(12, 2000) > 0).astype(float)

    def loss(w):
        z = X @ w
        return np.mean(np.logaddexp(0, z) - y * z) + 1e-3 * w @ w

    def grad(w):
        p = 1 / (1 + np.exp(-(X @ w)))
        return X.T @ (p - y) / len(y) + 2e-3 * w

    r = minimize(loss, np.zeros(20), jac=grad, method="L-BFGS-B")
    return {"logistic_w5": r.x[5], "logistic_loss": float(r.fun), "logistic_iters": float(r.nit)}


def q_lorenz():
    f = lambda t, s: [10 * (s[1] - s[0]), s[0] * (28 - s[2]) - s[1], s[0] * s[1] - 8 / 3 * s[2]]
    r5 = solve_ivp(f, (0, 5), [1, 1, 1], rtol=1e-9, atol=1e-12)
    r30 = solve_ivp(f, (0, 30), [1, 1, 1], rtol=1e-9, atol=1e-12)
    return {"lorenz_x_t5": r5.y[0, -1], "lorenz_x_t30": r30.y[0, -1]}


def q_kmeans():
    pts = fp(np.vstack([normalish(20 + i, (200, 2)) + 3 * np.array([i % 3, i // 3]) for i in range(6)]))
    c = pts[np.random.default_rng(13).choice(len(pts), 6, replace=False)]
    for _ in range(100):
        d = ((pts[:, None, :] - c[None]) ** 2).sum(-1)
        lab = d.argmin(1)
        c = np.array([pts[lab == k].mean(0) if (lab == k).any() else c[k] for k in range(6)])
    return {"kmeans_inertia": float(((pts - c[lab]) ** 2).sum())}


DETERMINISTIC = [q_demo_study, q_demo_study_numpy, q_sums, q_ols_wellcond, q_ols_illcond,
                 q_polyfit, q_pca, q_matmul_chain, q_logistic, q_lorenz, q_kmeans]


# ---------- seed-dependent quantities (a different seed = a different run) ----------

def q_seeded(seed):
    rng = np.random.default_rng(1000 + seed)
    x = normalish(14, 200) + 0.5
    boot = np.array([x[rng.integers(0, 200, 200)].mean() for _ in range(2000)])
    u = rng.random((200_000, 2))
    return {"bootstrap_ci_upper": float(np.quantile(boot, 0.975)),
            "mc_pi": float(4 * ((u ** 2).sum(1) < 1).mean())}


def run_all():
    out = {}
    for q in DETERMINISTIC:
        with redirect_stdout(io.StringIO()):
            out.update({k: float(v) for k, v in q().items()})
    return out


def env():
    try:
        cfg = np.show_config(mode="dicts")
        blas = cfg.get("Build Dependencies", {}).get("blas", {}).get("name", "?")
    except Exception:
        blas = "?"
    return {"os": platform.system(), "machine": platform.machine(), "python": platform.python_version(),
            "numpy": np.__version__, "scipy": scipy.__version__, "blas": blas,
            "threads": os.environ.get("OMP_NUM_THREADS", "default"),
            "label": os.environ.get("PROBE_LABEL", "local")}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--repeats", type=int, default=3)
    ap.add_argument("--seeds", type=int, default=10)
    a = ap.parse_args()
    runs = [run_all() for _ in range(a.repeats)]
    seeded = [q_seeded(s) for s in range(a.seeds)]
    json.dump({"env": env(), "data_fingerprint": DATA_FP.hexdigest()[:16],
               "libm_fingerprint": LIBM_FP.hexdigest()[:16], "runs": runs, "seeded": seeded},
              sys.stdout, indent=1)


if __name__ == "__main__":
    main()
