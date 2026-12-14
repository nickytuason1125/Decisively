"""Blind re-rate session (calibration_tools) — selection, persistence, consistency."""
import json
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))
import calibration_tools as ct  # noqa: E402


def _recs(tmp_path, spec):
    out = []
    for i, (stars, folder) in enumerate(spec):
        d = tmp_path / folder; d.mkdir(exist_ok=True)
        f = d / f"{i}.jpg"; f.write_bytes(b"x")
        out.append({"path": str(f), "stars": stars, "score": stars / 5})
    return out


def test_retest_fills_n_and_covers_every_level(tmp_path):
    recs = _recs(tmp_path, [(1, "a")] * 2 + [(2, "a")] * 30 + [(3, "b")] * 300 + [(4, "c")] * 40 + [(5, "d")] * 10)
    got = ct.choose_retest(recs, 50)
    stars = {r["path"]: r["stars"] for r in recs}
    assert len(got) == 50 and len(set(got)) == 50
    assert {stars[p] for p in got} == {1, 2, 3, 4, 5}


def test_retest_spreads_over_folders_and_honours_exclude(tmp_path):
    recs = _recs(tmp_path, [(3, "big")] * 200 + [(3, f"s{k}") for k in range(10)])
    got = ct.choose_retest(recs, 20)
    assert sum("big" in p for p in got) <= 11
    again = ct.choose_retest(recs, 20, seed=1, exclude=got)
    assert not set(again) & set(got)


def test_consistency_measures():
    first = {"a": 5, "b": 3, "c": 2, "d": 4, "e": 1, "f": 3}
    assert ct.consistency(first, dict(first))["star_qwk"] == 1.0
    r = ct.consistency(first, {k: min(5, v + 1) for k, v in first.items()})
    assert r["exact_star"] < 0.2 and r["within_one"] == 1.0 and 0 < r["star_qwk"] < 1


def test_session_save_and_new_session(tmp_path, monkeypatch):
    import ratings_store as rs
    recs = _recs(tmp_path, [(s, f"f{s}") for s in (1, 2, 3, 4, 5) for _ in range(6)])
    monkeypatch.setattr(ct, "cache_dir", lambda: tmp_path)
    monkeypatch.setattr(rs, "load_records", lambda: recs)
    monkeypatch.setattr(rs, "load", lambda: {r["path"]: r["stars"] for r in recs})
    s1 = ct.session(n=10)
    assert len(s1["paths"]) == 10 and s1["done"] == 0 and set(s1["anchors"]) == {"1", "2", "3", "4", "5"}
    assert ct.session(n=10)["paths"] == s1["paths"]            # stable until finished
    for p in s1["paths"]:
        ct.save_answer(p, {r["path"]: r["stars"] for r in recs}[p])
    s1b = ct.session(n=10)
    assert s1b["done"] == 10 and s1b["result"]["star_qwk"] == 1.0
    try:
        ct.save_answer(str(tmp_path / "elsewhere.jpg"), 3)
        assert False, "a photo outside the session must be refused"
    except ValueError:
        pass
    ct.new_session()
    assert len(list((tmp_path / "retest_archive").glob("*.json"))) == 1
    s2 = ct.session(n=10)
    assert not set(s2["paths"]) & set(s1["paths"]) and s2["done"] == 0
    assert ct.retest_summary()["n"] == 10                      # archived answers still count
    assert json.loads((tmp_path / "retest_ratings.json").read_text()) if (tmp_path / "retest_ratings.json").exists() else True
