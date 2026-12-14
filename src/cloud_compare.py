"""Compare cloud-engine scores with the stored local scores against the user's stars.

Pure functions (no network) so the decision rule is tested. The CLI is
scripts/cloud_vs_local.py. Decision rule (docs/superpowers/plans/
2026-12-14-cloud-accuracy-check.md): cloud passes when its 3-class agreement is
within 3 points of local, the paired-bootstrap CI of (cloud - local) does not
exclude zero from below by more than that margin, and Spearman is within 0.03.
"""
from __future__ import annotations

import accuracy as acc
import master_judge as mj

AGREE_MARGIN = 0.03
SPEARMAN_MARGIN = 0.03


def _side(score, true, strong, mid, stars):
    pred = [acc.score_to_class(s, strong, mid) for s in score]
    return pred, {
        "agreement": acc.agreement(pred, true),
        "balanced_accuracy": acc.balanced_accuracy(pred, true),
        "spearman": mj.spearman(list(score), list(stars)),
        "confusion": acc.confusion(pred, true),
    }


def compare(rows, cloud_scores: dict, strong: float, mid: float) -> dict:
    used = [r for r in rows if r["path"] in cloud_scores]
    missing = len(rows) - len(used)
    if not used:
        return {"n": 0, "missing": missing, "verdict": "FAIL: no photos were graded in the cloud"}
    stars = [r["stars"] for r in used]
    true = [acc.stars_to_class(s) for s in stars]
    local = [r["score"] for r in used]
    cloud = [cloud_scores[r["path"]] for r in used]
    lp, lres = _side(local, true, strong, mid, stars)
    cp, cres = _side(cloud, true, strong, mid, stars)
    boot = acc.paired_bootstrap(true, lp, cp, [acc.shoot_of(r["path"]) for r in used])
    delta = cres["agreement"] - lres["agreement"]
    d_sp = cres["spearman"] - lres["spearman"]
    ok = delta >= -AGREE_MARGIN and boot["lo"] >= -AGREE_MARGIN * 2 and d_sp >= -SPEARMAN_MARGIN
    mid_cls = acc.score_to_class(0.5, strong, mid)
    return {
        "n": len(used), "missing": missing,
        "local": lres, "cloud": cres, "delta": delta, "spearman_delta": d_sp,
        "bootstrap": boot,
        "mean_abs_diff": sum(abs(a - b) for a, b in zip(local, cloud)) / len(used),
        "all_mid_baseline": sum(1 for t in true if t == mid_cls) / len(true),
        "verdict": ("PASS: cloud agrees with your stars about as well as local"
                    if ok else "FAIL: cloud is measurably worse than local — try a larger --px"),
    }
