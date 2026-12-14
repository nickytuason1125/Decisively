"""Industry-standard calibration metrics in accuracy.py."""
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))
import numpy as np
import accuracy as acc


def test_balanced_accuracy_punishes_all_mid():
    true = np.array([1] * 90 + [2] * 10)
    assert acc.agreement(np.ones(100), true) == 0.9
    assert acc.balanced_accuracy(np.ones(100), true) == 0.5


def test_qwk_perfect_chance_and_near_misses():
    y = np.array([0, 1, 2, 2, 1, 0, 1, 2])
    assert acc.weighted_kappa(y, y, 3) == 1.0
    off_by_one = np.clip(y + 1, 0, 2)
    flipped = 2 - y
    assert acc.weighted_kappa(y, off_by_one, 3) > acc.weighted_kappa(y, flipped, 3)
    rng = np.random.default_rng(0)
    a, b = rng.integers(0, 3, 4000), rng.integers(0, 3, 4000)
    assert abs(acc.weighted_kappa(a, b, 3)) < 0.05


def test_ece_zero_when_calibrated_high_when_overconfident():
    rng = np.random.default_rng(1)
    p = rng.uniform(0, 1, 20000)
    y = rng.uniform(0, 1, 20000) < p
    assert acc.ece(p, y)[0] < 0.02
    assert acc.ece(np.full(1000, 0.95), np.zeros(1000))[0] > 0.9
    assert acc.brier(np.full(4, 0.5), [0, 1, 0, 1]) == 0.25


def test_grouped_ci_brackets_the_point_estimate():
    g = np.repeat(np.arange(20), 10)
    hit = (np.arange(200) % 3 != 0).astype(float)
    lo, hi = acc.grouped_bootstrap_ci(lambda i: hit[i].mean(), g, n=300)
    assert lo <= hit.mean() <= hi


def test_ordinal_logit_recovers_known_lines():
    rng = np.random.default_rng(2)
    x = rng.uniform(0, 1, 3000)
    y = np.where(x >= 0.6, 2, np.where(x >= 0.4, 1, 0))
    flip = rng.uniform(0, 1, 3000) < 0.05
    y[flip] = rng.integers(0, 3, flip.sum())
    m = acc.fit_ordinal_logit(x, y, iters=1500)
    mid, strong = acc.ordinal_lines(m)
    assert abs(mid - 0.4) < 0.04 and abs(strong - 0.6) < 0.04
    pred, P = acc.predict_ordinal(m, x)
    assert np.allclose(P.sum(1), 1.0) and (pred == y).mean() > 0.85
