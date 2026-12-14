"""Story length is a hard limit (2026-10-13).

Live failure this pins: a 6-photo "no people" story returned 2. Rotation left
9 eligible photos, the D-FINE person kill removed 7, and the post-kill
replenish never fired because its trigger was capped by the already-shrunk
pool. _count_guarantee_picks is the last net over the whole library.
"""
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

import creative_director as cd


def _mk(tmp_path, n):
    paths = []
    for i in range(n):
        p = tmp_path / f"photo_{i:03d}.jpg"
        p.write_bytes(b"x")
        paths.append(str(p))
    return paths


def _unit(seed):
    v = np.random.default_rng(seed).normal(size=64).astype(np.float32)
    return v / (np.linalg.norm(v) + 1e-9)


def test_fills_exact_shortfall_unused_before_used(tmp_path):
    paths = _mk(tmp_path, 10)
    embs = [_unit(i) for i in range(10)]
    used = [{"path": paths[i], "ts": 100 + i} for i in range(5)]
    picks = cd._count_guarantee_picks(
        3, paths[:2], embs[:2], paths, embs, [0.5] * 10, used,
        "street", hard_filter_people=False)
    assert len(picks) == 3
    # photos 5..9 are never-used; they must come before any used frame
    assert all(j >= 5 for j in picks)


def test_used_frames_oldest_first_when_unused_run_out(tmp_path):
    paths = _mk(tmp_path, 6)
    embs = [_unit(i) for i in range(6)]
    used = [{"path": paths[i], "ts": 200 - i} for i in range(2, 6)]  # 5 oldest
    picks = cd._count_guarantee_picks(
        2, paths[:2], embs[:2], paths, embs, [0.5] * 6, used,
        "street", hard_filter_people=False)
    assert picks == [5, 4]


def test_people_rule_stays_hard(tmp_path, monkeypatch):
    paths = _mk(tmp_path, 8)
    embs = [_unit(i) for i in range(8)]
    people = set(paths[1:6])
    monkeypatch.setattr(cd, "person_kill_switch",
                        lambda ps, *_a, **_k: {p for p in ps if p in people})
    picks = cd._count_guarantee_picks(
        6, [paths[0]], [embs[0]], paths, embs, [0.5] * 8, [],
        "no people", hard_filter_people=True)
    assert sorted(picks) == [6, 7]          # only the people-free ones


def test_burst_twins_used_only_to_reach_count(tmp_path):
    paths = _mk(tmp_path, 4)
    base = _unit(0)
    embs = [base, base.copy(), base.copy(), _unit(9)]
    picks = cd._count_guarantee_picks(
        1, [paths[0]], [embs[0]], paths, embs, [0.5] * 4, [],
        "street", hard_filter_people=False)
    assert picks == [3]                     # the non-twin wins
    picks = cd._count_guarantee_picks(
        3, [paths[0]], [embs[0]], paths, embs, [0.5] * 4, [],
        "street", hard_filter_people=False)
    assert len(picks) == 3 and 3 in picks   # twins admitted to hit the count


def test_saved_photos_stay_saved_while_story_folder_exists(tmp_path, monkeypatch):
    """User, 2026-10-13: a saved photo must never pop up again. Saved state
    lives as long as the Story_ folder; deleting it releases the photos."""
    import json
    import shutil
    import server_impl as si
    monkeypatch.setattr(si, "_SAVED_CD_FILE", tmp_path / "saved.json")
    lib = tmp_path / "lib"
    lib.mkdir()
    story = tmp_path / "out" / "Story_1"
    story.mkdir(parents=True)
    (story / "manifest.json").write_text("[]")
    si._record_saved_cd(story, {str(lib / "a.jpg")})
    # a save made before the store existed, found by scanning the folder
    old = lib / "Final_Portfolio" / "Story_0"
    old.mkdir(parents=True)
    (old / "manifest.json").write_text(json.dumps([{"source_path": str(lib / "b.jpg")}]))
    assert si._load_saved_cd_paths(str(lib)) == {str(lib / "a.jpg"), str(lib / "b.jpg")}
    shutil.rmtree(story)
    assert si._load_saved_cd_paths(str(lib)) == {str(lib / "b.jpg")}
