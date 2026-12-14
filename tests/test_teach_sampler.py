"""Teach session: unrated photos spread across the whole machine-score range."""
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))
import teach_sampler as ts  # noqa: E402


def _p(i, score, cluster=-1, flag=""):
    return {"path": f"C:/c/{i}.ARW", "score": score, "cluster_id": cluster, "sim_flag": flag}


def test_spans_the_score_range(monkeypatch):
    monkeypatch.setattr(ts, "_rated", lambda paths: {})
    monkeypatch.setattr(ts, "_lines", lambda: (0.60, 0.41))
    photos = [_p(i, i / 100) for i in range(100)]
    got = ts.pick(photos, n=10)
    scores = sorted(float(p.split("/")[-1][:-4]) / 100 for p in got)
    assert len(got) == 10 and scores[0] <= 0.05 and scores[-1] >= 0.94


def test_skips_rated_and_hidden_duplicates(monkeypatch):
    monkeypatch.setattr(ts, "_rated", lambda paths: {"C:/c/1.ARW": 3})
    photos = [_p(1, .5), _p(2, .5, cluster=7, flag="🔁 Duplicate"), _p(3, .6, cluster=7, flag="★ Best of 2")]
    assert ts.pick(photos, n=5) == ["C:/c/3.ARW"]


def test_sample_small_or_fully_rated_folder(monkeypatch):
    monkeypatch.setattr(ts, "_rated", lambda paths: {p: 3 for p in paths})
    assert ts.pick([_p(1, .5)], n=50) == []
    monkeypatch.setattr(ts, "_rated", lambda paths: {})
    assert ts.pick([], n=50) == []


def test_endpoint_reads_catalog(tmp_path, monkeypatch):
    import asyncio, json
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
    import server_impl  # noqa: F401  (circular with routers.grading — load first)
    from routers import grading
    cat = tmp_path / "catalog.json"
    cat.write_text(json.dumps({"photos": [_p(i, i / 10) for i in range(10)]}), encoding="utf-8")
    monkeypatch.setattr(server_impl, "_CATALOG_PATH", cat)
    monkeypatch.setattr(ts, "_rated", lambda paths: {})
    monkeypatch.setattr(ts, "_lines", lambda: (0.60, 0.41))
    out = asyncio.run(grading.teach_sample(n=4))
    assert out["available"] == 10 and len(out["paths"]) == 4


def test_active_sampling_concentrates_on_the_lines(monkeypatch):
    monkeypatch.setattr(ts, "_rated", lambda paths: {})
    photos = [_p(i, i / 1000) for i in range(1000)]
    got = ts.pick(photos, n=40, lines=(0.60, 0.40))
    s = [float(p.split("/")[-1][:-4]) / 1000 for p in got]
    assert len(got) == 40 and len(set(got)) == 40
    near = sum(abs(x - 0.40) < 0.03 or abs(x - 0.60) < 0.03 for x in s)
    assert near >= 24                       # 65% of the session sits on a line
    assert sum(x < 0.02 for x in s) >= 8    # the reject hunt
    assert s == sorted(s)


def test_folder_cap_spreads_a_session_across_shoots(monkeypatch):
    monkeypatch.setattr(ts, "_rated", lambda paths: {})
    burst = [{"path": f"C:/burst/{i}.ARW", "score": 0.40 + i * 1e-5} for i in range(200)]
    others = [{"path": f"C:/s{k}/{i}.ARW", "score": 0.1 + (i + k) / 100} for k in range(5) for i in range(40)]
    got = ts.pick(burst + others, n=30, lines=(0.60, 0.40))
    assert sum(p.startswith("C:/burst/") for p in got) <= 12
