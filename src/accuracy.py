"""Agreement between machine grades and the photographer's stars.

The scorecard every taste change must beat (2026-10-03 baseline: 0.561
3-class agreement on 157 on-disk rated photos). Pure numpy — importable from
the CUDA-free grade worker. Groups are SHOOTS (parent folders): resampling
photos instead would let near-identical burst frames inflate confidence.
"""
from __future__ import annotations

import os

import numpy as np

_STAR_CLASS = {5: 2, 4: 2, 3: 1, 2: 1, 1: 0}   # must equal ratings_store._STAR_GRADE


def stars_to_class(stars: int) -> int:
    return _STAR_CLASS[int(stars)]


def score_to_class(score: float, strong_t: float, mid_t: float) -> int:
    return 2 if score >= strong_t else 1 if score >= mid_t else 0


def agreement(pred, true) -> float:
    p, t = np.asarray(pred), np.asarray(true)
    return float((p == t).mean()) if t.size else float("nan")


def confusion(pred, true) -> list:
    """3x3 counts indexed [true][pred] (0 Weak, 1 Mid, 2 Strong)."""
    cm = [[0, 0, 0] for _ in range(3)]
    for p, t in zip(pred, true):
        cm[int(t)][int(p)] += 1
    return cm


def shoot_of(path: str) -> str:
    return os.path.dirname(path.replace("/", "\\")).lower()


def paired_bootstrap(true, pred_a, pred_b, groups, n: int = 2000, seed: int = 0) -> dict:
    """Agreement(b) − agreement(a), resampling whole shoots. lo/hi = 95% CI."""
    t, a, b = map(np.asarray, (true, pred_a, pred_b))
    g = np.asarray(groups)
    ids = np.unique(g)
    idx = {k: np.flatnonzero(g == k) for k in ids}
    hit_a, hit_b = (a == t).astype(float), (b == t).astype(float)
    delta = float(hit_b.mean() - hit_a.mean())
    rng = np.random.default_rng(seed)
    ds = []
    for _ in range(n):
        pick = np.concatenate([idx[k] for k in rng.choice(ids, size=len(ids), replace=True)])
        ds.append(hit_b[pick].mean() - hit_a[pick].mean())
    lo, hi = np.percentile(ds, [2.5, 97.5])
    return {"delta": delta, "lo": float(lo), "hi": float(hi)}


# ── Industry-standard calibration metrics (2026-11-11) ───────────────────────
# Plain agreement flatters a grader on skewed stars (83% of ratings are 2-3★,
# so "everything Mid" scores 83%). These are the measures ordinal-grading
# work reports instead: balanced accuracy, quadratic weighted kappa, and —
# for probability outputs — expected calibration error + Brier score.

def balanced_accuracy(pred, true, classes=None) -> float:
    """Mean per-class recall over the classes present in `true` (or `classes`)."""
    p, t = np.asarray(pred), np.asarray(true)
    ks = [k for k in (classes if classes is not None else np.unique(t)) if (t == k).any()]
    return float(np.mean([(p[t == k] == k).mean() for k in ks])) if ks else float("nan")


def weighted_kappa(a, b, n_classes: int, weights: str = "quadratic") -> float:
    """Cohen's weighted kappa between two ordinal labelings 0..n_classes-1.
    Quadratic weights = QWK, the standard agreement score for graded labels
    (and for test-retest of one rater). 1 = perfect, 0 = chance level."""
    a, b = np.asarray(a, int), np.asarray(b, int)
    if a.size == 0:
        return float("nan")
    O = np.zeros((n_classes, n_classes))
    for i, j in zip(a, b):
        O[i, j] += 1
    i, j = np.indices(O.shape)
    W = ((i - j) ** 2 if weights == "quadratic" else np.abs(i - j)) / float((n_classes - 1) ** (2 if weights == "quadratic" else 1))
    E = np.outer(O.sum(1), O.sum(0)) / O.sum()
    den = (W * E).sum()
    return float(1.0 - (W * O).sum() / den) if den > 0 else float("nan")


def ece(prob, outcome, n_bins: int = 10) -> tuple:
    """Expected calibration error for a binary probability, equal-width bins.
    Returns (ece, rows) where rows = [(lo, hi, n, mean_prob, observed_rate)] —
    the reliability-diagram table."""
    p, y = np.asarray(prob, float), np.asarray(outcome, float)
    edges = np.linspace(0.0, 1.0, n_bins + 1)
    rows, err = [], 0.0
    for lo, hi in zip(edges[:-1], edges[1:]):
        m = (p >= lo) & ((p < hi) if hi < 1.0 else (p <= hi))
        if m.any():
            rows.append((float(lo), float(hi), int(m.sum()), float(p[m].mean()), float(y[m].mean())))
            err += m.mean() * abs(p[m].mean() - y[m].mean())
    return float(err), rows


def brier(prob, outcome) -> float:
    p, y = np.asarray(prob, float), np.asarray(outcome, float)
    return float(((p - y) ** 2).mean()) if p.size else float("nan")


def grouped_bootstrap_ci(metric, groups, n: int = 1000, seed: int = 0) -> tuple:
    """95% CI of metric(idx) resampling whole groups (shoots), never photos —
    burst frames of one scene must not count as independent evidence."""
    g = np.asarray(groups)
    ids = np.unique(g)
    idx = {k: np.flatnonzero(g == k) for k in ids}
    rng = np.random.default_rng(seed)
    vals = []
    for _ in range(n):
        pick = np.concatenate([idx[k] for k in rng.choice(ids, size=len(ids), replace=True)])
        v = metric(pick)
        if np.isfinite(v):
            vals.append(v)
    if not vals:
        return float("nan"), float("nan")
    lo, hi = np.percentile(vals, [2.5, 97.5])
    return float(lo), float(hi)


def fit_ordinal_logit(x, y, n_classes: int = 3, sample_weight=None,
                      iters: int = 400, lr: float = 0.5) -> dict:
    """Cumulative-logit (proportional-odds) model on a 1-D score:
        P(y > k) = sigmoid(beta * x - theta_k),  theta increasing.
    The textbook ordinal-regression way to place grade lines: slope and
    cut-points are fitted jointly by maximum likelihood instead of by hand-
    picked percentiles. Plain gradient ascent on standardised x; numpy only.
    Returns {beta, theta, mu, sd} for predict_ordinal."""
    x = np.asarray(x, float); y = np.asarray(y, int)
    w = np.ones_like(x) if sample_weight is None else np.asarray(sample_weight, float)
    w = w / w.mean()
    mu, sd = float(x.mean()), float(x.std() or 1.0)
    z = (x - mu) / sd
    K = n_classes - 1
    beta = 1.0
    base = np.array([np.mean(y <= k) for k in range(K)]).clip(0.02, 0.98)
    theta = np.log(base / (1 - base)) + 0.0   # P(y<=k) = sig(theta - beta z)
    sig = lambda v: 1.0 / (1.0 + np.exp(-v))
    for _ in range(iters):
        cum = np.column_stack([np.zeros_like(z)] + [sig(theta[k] - beta * z) for k in range(K)] + [np.ones_like(z)])
        pk = np.clip(cum[np.arange(len(z)), y + 1] - cum[np.arange(len(z)), y], 1e-9, None)
        g_theta = np.zeros(K); g_beta = 0.0
        for k in range(K):
            d = cum[:, k + 1] * (1 - cum[:, k + 1])          # d sig/d arg at cut k
            up = (y == k).astype(float) - (y == k + 1).astype(float)  # +d to p(y=k), -d to p(y=k+1)
            g_theta[k] = np.sum(w * up * d / pk)
            g_beta += np.sum(w * (-z) * up * d / pk)
        theta = theta + lr * g_theta / len(z)
        beta = beta + lr * g_beta / len(z)
        theta = np.maximum.accumulate(theta + np.arange(K) * 1e-6)
    return {"beta": float(beta), "theta": theta.tolist(), "mu": mu, "sd": sd}


def predict_ordinal(model: dict, x) -> tuple:
    """(class argmax, class-probability matrix N x n_classes)."""
    z = (np.asarray(x, float) - model["mu"]) / model["sd"]
    th = np.asarray(model["theta"])
    cum = 1.0 / (1.0 + np.exp(-(th[None, :] - model["beta"] * z[:, None])))
    cum = np.column_stack([np.zeros(len(z)), cum, np.ones(len(z))])
    P = np.diff(cum, axis=1).clip(0, 1)
    return P.argmax(1), P


def ordinal_lines(model: dict) -> tuple:
    """Median cut-points (mid_line, strong_line): the scores where
    P(y <= k) = 0.5. With a 1-D score the ordinal model reduces to a pair of
    grade lines, so the app can keep using thresholds."""
    th = np.asarray(model["theta"]); b = model["beta"] or 1e-9
    return tuple(float(model["mu"] + model["sd"] * t / b) for t in th)
