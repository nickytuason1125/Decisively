import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))
import cloud_compare as cc  # noqa: E402


def _rows(n=60):
    out = []
    for i in range(n):
        stars = [5, 4, 3, 2, 3, 2][i % 6]
        good = 0.8 if stars >= 4 else 0.5
        out.append({"path": f"/shoot{i % 3}/p{i}.jpg", "stars": stars, "score": good})
    return out


def test_identical_scores_are_equivalent():
    rows = _rows()
    r = cc.compare(rows, {x["path"]: x["score"] for x in rows}, strong=0.6, mid=0.41)
    assert r["n"] == 60 and r["delta"] == 0.0
    assert r["mean_abs_diff"] == 0.0 and r["verdict"].startswith("PASS")


def test_much_worse_cloud_fails():
    rows = _rows()
    r = cc.compare(rows, {x["path"]: 0.5 for x in rows}, strong=0.6, mid=0.41)
    assert r["cloud"]["agreement"] < r["local"]["agreement"]
    assert r["verdict"].startswith("FAIL")


def test_missing_cloud_scores_are_dropped_and_counted():
    rows = _rows()
    r = cc.compare(rows, {x["path"]: x["score"] for x in rows[:40]}, strong=0.6, mid=0.41)
    assert r["n"] == 40 and r["missing"] == 20


def test_all_mid_baseline_reported():
    r = cc.compare(_rows(), {x["path"]: x["score"] for x in _rows()}, strong=0.6, mid=0.41)
    assert 0 < r["all_mid_baseline"] < 1
