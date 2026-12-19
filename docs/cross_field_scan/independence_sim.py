"""Effective-number bake-off (cross-field screen, ranked step 2; fingerprint V2).

Question: when a round has n validators, how many *independent* checks is that
really, and which measure can the protocol compute that tracks it?

Run:  python -I independence_sim.py            (numpy only; ~1-3 min)
Writes INDEPENDENCE_SIM.md next to this file.

Model (all numbers are assumptions, chosen to be plausible, not measured):
- Each validator has a setup: 5 DECLARED attributes (cloud provider, OS, maths
  library, CPU type, language version) and 2 HIDDEN ones (institution network,
  data mirror) that the protocol never sees.
- Each round, each attribute *value* independently has a small chance of a
  fault (a bad library release, a broken mirror...). A validator gets the
  wrong answer if any of its values faults, or by its own private slip.
  Shared values therefore cause shared mistakes.
- Ground truth for a panel = the simulated chance that a strict majority of
  it is right (common random numbers across all panels of one pool).

Measures compared (what the protocol could compute):
  raw_n          number of validators
  providers      number of distinct cloud providers
  lc2_declared   Leinster-Cobbold order 2 (= Kish / variance n_eff = n^2 / sum Z)
                 with Z = share of declared attributes two validators have in common
  kish_provider  same formula, Z = estimated co-error rate within a provider, 0 across
  lc2_track      same formula, Z = co-error correlation estimated from a track
                 record of T past calibration rounds (clipped to [0, 1])
  nyholt_track   Nyholt eigenvalue effective number on the same estimated matrix
  mean_width     Gaussian mean width (the arithmetic-tensor-geometry 'price' of a
                 shared bit) of the declared setups, embedded one-hot
Scenarios: baseline; nothing hidden; three exact copies declared honestly;
three exact copies that declare made-up rare setups (the inflation attack).
"""
import itertools
import math
import os

import numpy as np

SEED = 20261219
POOL = 12
POOLS = 150
EVAL_ROUNDS = 40000
T_DEFAULT = 100
GAUSS = 2000
IDIO = 0.05

# (name, value probabilities, per-value fault probability per round, declared?)
ATTRS = [
    ("provider", [.45, .20, .15, .10, .05, .05], 0.012, True),
    ("os", [.70, .20, .10], 0.010, True),
    ("maths_lib", [.60, .30, .10], 0.015, True),
    ("cpu", [.80, .20], 0.008, True),
    ("lang_version", [.40, .30, .20, .10], 0.010, True),
    ("institution_net", [.35, .25, .20, .10, .10], 0.020, False),
    ("data_mirror", [.60, .30, .10], 0.020, False),
]
DECL = [i for i, a in enumerate(ATTRS) if a[3]]
OFFS = np.cumsum([0] + [len(a[1]) for a in ATTRS])
NVALS = OFFS[-1]
FAULT = np.concatenate([[a[2]] * len(a[1]) for a in ATTRS])


def draw_pool(rng, scenario):
    setups = np.array([[rng.choice(len(a[1]), p=a[1]) for a in ATTRS] for _ in range(POOL)])
    declared = setups.copy()
    if scenario in ("copies_honest", "copies_inflating"):
        base = setups[0].copy()
        for k in (1, 2):
            setups[k] = base
            declared[k] = base
        if scenario == "copies_inflating":
            # the three copies each claim a different rare value on every declared attribute
            for c, k in enumerate((0, 1, 2)):
                for j in DECL:
                    nv = len(ATTRS[j][1])
                    declared[k, j] = nv - 1 - (c % nv)
    if scenario == "nothing_hidden":
        declared_cols = list(range(len(ATTRS)))
    else:
        hidden = None
        declared_cols = DECL
    return setups, declared, declared_cols


def errors(rng, setups, rounds):
    faults = rng.random((rounds, NVALS)) < FAULT
    idx = setups + OFFS[:-1]  # (POOL, attrs) -> value index
    shared = faults[:, idx].any(axis=2)
    return shared | (rng.random((rounds, POOL)) < IDIO)


def corr_from(err):
    e = err.astype(float)
    with np.errstate(invalid="ignore", divide="ignore"):  # a validator with no errors in T rounds
        c = np.corrcoef(e, rowvar=False)
    c = np.nan_to_num(c, nan=0.0)
    np.fill_diagonal(c, 1.0)
    return c


def neff(Z, panels):
    sub = Z[panels[:, :, None], panels[:, None, :]]
    n = panels.shape[1]
    return n * n / sub.sum(axis=(1, 2))


def nyholt(Z, panels):
    sub = Z[panels[:, :, None], panels[:, None, :]]
    lam = np.linalg.eigvalsh(sub)
    m = panels.shape[1]
    return 1 + (m - 1) * (1 - lam.var(axis=1, ddof=1) / m)


def embed(declared, cols):
    X = np.zeros((POOL, NVALS))
    for j in cols:
        X[np.arange(POOL), OFFS[j] + declared[:, j]] = 1 / math.sqrt(len(cols))
    return X


def measures(panels, declared, cols, Ztrack, G):
    n = panels.shape[1]
    out = {"raw_n": np.full(len(panels), float(n))}
    prov = declared[:, 0]
    out["providers"] = np.array([len(set(prov[p])) for p in panels], float)
    D = declared[:, cols]
    Zdecl = (D[:, None, :] == D[None, :, :]).mean(axis=2)
    out["lc2_declared"] = neff(Zdecl, panels)
    same = prov[:, None] == prov[None, :]
    off = Ztrack[same & ~np.eye(POOL, dtype=bool)]
    icc = max(0.0, float(off.mean())) if off.size else 0.0
    Zk = np.where(same, icc, 0.0)
    np.fill_diagonal(Zk, 1.0)
    out["kish_provider"] = neff(Zk, panels)
    Zt = np.clip(Ztrack, 0, 1)
    out["lc2_track"] = neff(Zt, panels)
    out["nyholt_track"] = nyholt(Zt, panels)
    P = G @ embed(declared, cols).T  # (GAUSS, POOL)
    out["mean_width"] = math.sqrt(2 * math.pi) * P[:, panels].max(axis=2).mean(axis=0)
    return out


def spearman(a, b):
    ra = np.argsort(np.argsort(a)).astype(float)
    rb = np.argsort(np.argsort(b)).astype(float)
    if ra.std() == 0 or rb.std() == 0:
        return np.nan
    return float(np.corrcoef(ra, rb)[0, 1])


def tie_mean(score, value, rng):
    """Expected truth of the panel the measure picks (ties averaged)."""
    best = score.max()
    return float(value[np.isclose(score, best)].mean())


NAMES = ["raw_n", "providers", "lc2_declared", "kish_provider", "lc2_track", "nyholt_track", "mean_width"]
SCEN = ["baseline", "nothing_hidden", "copies_honest", "copies_inflating"]


def run(T=T_DEFAULT, scenarios=SCEN):
    rng = np.random.default_rng(SEED)
    G = rng.standard_normal((GAUSS, NVALS))
    res = {}
    for sc in scenarios:
        pred = {m: {n: [] for n in range(3, 8)} for m in NAMES}
        sel = {n: {m: [] for m in NAMES + ["random", "best"]} for n in (3, 5)}
        copies_in = {m: [] for m in NAMES}
        for _ in range(POOLS):
            setups, declared, cols = draw_pool(rng, sc)
            ev = errors(rng, setups, EVAL_ROUNDS)
            pat, wt = np.unique(ev, axis=0, return_counts=True)  # distinct error patterns
            wt = wt / EVAL_ROUNDS
            Ztrack = corr_from(errors(rng, setups, T))
            for n in range(3, 8):
                allp = np.array(list(itertools.combinations(range(POOL), n)))
                truth = ((pat[:, allp].sum(axis=2) * 2 < n) * wt[:, None]).sum(axis=0)  # P(strict majority right)
                ms = measures(allp, declared, cols, Ztrack, G)
                pick = rng.choice(len(allp), size=min(40, len(allp)), replace=False)
                for m in NAMES:
                    if m != "raw_n":
                        pred[m][n].append(spearman(ms[m][pick], truth[pick]))
                if n in (3, 5):
                    sel[n]["random"].append(float(truth.mean()))
                    sel[n]["best"].append(float(truth.max()))
                    for m in NAMES:
                        sel[n][m].append(tie_mean(ms[m], truth, rng))
                        if n == 3 and sc.startswith("copies"):
                            best = np.isclose(ms[m], ms[m].max())
                            k = np.isin(allp[best], [0, 1, 2]).sum(axis=1)
                            copies_in[m].append(float((k >= 2).mean()))
        res[sc] = (pred, sel, copies_in)
    return res


def fmt(x):
    return "n/a" if x is None or (isinstance(x, float) and math.isnan(x)) else f"{x:.3f}"


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    res = run()
    t_res = {T: run(T, ["baseline", "copies_inflating"]) for T in (30, 300)}
    L = ["# Independence simulation: which 'how many independent checks' measure works?", "",
         "Generated by `independence_sim.py` (seed %d, %d pools of %d validators, %d evaluation rounds per pool, "
         "track record T = %d unless stated). **Every number rests on an assumed fault model** (see the "
         "script's docstring); the comparisons between measures are the point, not the absolute rates." % (
             SEED, POOLS, POOL, EVAL_ROUNDS, T_DEFAULT), ""]
    L += ["## 1. Picking a panel: chance the majority is wrong", "",
          "Each measure picks the panel it scores highest from the pool; the cell is the true chance "
          "that a strict majority of that panel gets it wrong (lower is better). `random` = any panel; "
          "`best` = the best possible panel (needs hindsight).", ""]
    for n in (3, 5):
        L += [f"### n = {n}", "", "| measure | " + " | ".join(SCEN) + " |", "|---" * (len(SCEN) + 1) + "|"]
        for m in NAMES + ["random", "best"]:
            if m == "raw_n":
                continue
            L.append(f"| {m} | " + " | ".join(fmt(1 - float(np.mean(res[s][1][n][m]))) for s in SCEN) + " |")
        L.append("")
    L += ["## 2. Do the copies get picked? (n = 3)", "",
          "Share of chosen panels that contain two or more of the three copies.", "",
          "| measure | copies_honest | copies_inflating |", "|---|---|---|"]
    for m in NAMES:
        if m == "raw_n":
            continue
        L.append(f"| {m} | " + " | ".join(fmt(float(np.mean(res[s][2][m]))) for s in ("copies_honest", "copies_inflating")) + " |")
    L += ["", "## 3. Ranking random panels of the same size (Spearman with the truth, averaged over pools)", "",
          "Within one panel size, does the measure rank panels in the same order as their true accuracy? "
          "1 = perfect, 0 = no better than chance.", ""]
    for sc in SCEN:
        L += [f"### {sc}", "", "| measure | " + " | ".join(f"n={n}" for n in range(3, 8)) + " |", "|---" * 6 + "|"]
        for m in NAMES:
            if m == "raw_n":
                continue
            L.append(f"| {m} | " + " | ".join(fmt(float(np.nanmean(res[sc][0][m][n]))) for n in range(3, 8)) + " |")
        L.append("")
    L += ["## 4. How long a track record is needed? (n = 3, chance the majority is wrong)", "",
          "| T (calibration rounds) | baseline lc2_track | baseline mean_width | inflating lc2_track | inflating mean_width |",
          "|---|---|---|---|---|"]
    for T in (30, T_DEFAULT, 300):
        r = res if T == T_DEFAULT else t_res[T]
        L.append(f"| {T} | " + " | ".join(fmt(1 - float(np.mean(r[s][1][3][m])))
                                          for s in ("baseline", "copies_inflating") for m in ("lc2_track", "mean_width")) + " |")
    L.append("")
    with open(os.path.join(here, "INDEPENDENCE_SIM.md"), "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(L))
    print("\n".join(L))


if __name__ == "__main__":
    main()
