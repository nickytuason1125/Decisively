"""Stars are for sorting; they never grade or teach (decoupled 2026-12-15).

The Strong/Mid/Weak buttons teach (ratings_store). The star widget writes
sort_stars only. Before the split, every star was a teaching label, so the
first read copies those stars across — nothing the user sees changes."""
import importlib
import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))


@pytest.fixture
def stores(tmp_path, monkeypatch):
    monkeypatch.setenv("FIRSTCUT_RATINGS_PATH", str(tmp_path / "user_ratings.json"))
    monkeypatch.setenv("FIRSTCUT_SORT_STARS_PATH", str(tmp_path / "sort_stars.json"))
    import ratings_store, sort_stars
    importlib.reload(ratings_store)
    importlib.reload(sort_stars)
    yield ratings_store, sort_stars, tmp_path
    monkeypatch.undo()                     # restore the env BEFORE reloading
    importlib.reload(ratings_store)
    importlib.reload(sort_stars)


def test_first_read_copies_existing_ratings(stores):
    rs, ss, _ = stores
    rs.set_rating("C:/a.jpg", 4)
    rs.set_rating("C:/b.jpg", 1)
    assert ss.stars_for_paths(["C:/a.jpg", "C:/b.jpg", "C:/c.jpg"]) == {"C:/a.jpg": 4, "C:/b.jpg": 1}


def test_sorting_stars_never_touch_teaching_labels(stores):
    rs, ss, _ = stores
    rs.set_rating("C:/a.jpg", 5)          # taught Strong
    ss.stars_for_paths([])                 # seed
    ss.set_stars("C:/a.jpg", 1)            # sorted as 1★
    ss.set_stars("C:/new.jpg", 3)
    assert rs.get("C:/a.jpg") == 5
    assert rs.get("C:/new.jpg") == 0
    assert ss.stars_for_paths(["C:/a.jpg", "C:/new.jpg"]) == {"C:/a.jpg": 1, "C:/new.jpg": 3}


def test_teaching_after_the_split_does_not_change_sorting_stars(stores):
    rs, ss, _ = stores
    ss.set_stars("C:/a.jpg", 2)            # seeds (empty) then sets
    rs.set_rating("C:/a.jpg", 5)
    assert ss.stars_for_paths(["C:/a.jpg"]) == {"C:/a.jpg": 2}


def test_clearing_and_bad_values(stores):
    _, ss, tmp = stores
    ss.set_stars("C:/a.jpg", 3)
    ss.set_stars("C:/a.jpg", 0)
    assert ss.stars_for_paths(["C:/a.jpg"]) == {}
    with pytest.raises(ValueError):
        ss.set_stars("C:/a.jpg", 6)
    # A clear must not be undone by a re-seed from the ratings store.
    saved = json.loads((tmp / "sort_stars.json").read_text(encoding="utf-8"))
    assert saved["seeded"] is True


def test_star_endpoint_sorts_and_grade_endpoint_teaches(stores, monkeypatch):
    import asyncio
    import server_impl  # noqa: F401
    import catalog_store
    import routers.grading as g
    rs, ss, tmp = stores
    cat = tmp / "catalog.json"
    monkeypatch.setattr(g, "_CATALOG_PATH", cat)
    catalog_store.merge_write([{"path": "C:/a.jpg", "id": "C:/a.jpg", "grade": "Strong ✅",
                                "score": 0.7, "stars": 0}], path=cat)
    import master_judge
    monkeypatch.setattr(master_judge, "maybe_autofit", lambda *a, **k: None)
    body = lambda r: json.loads(r.body)

    # A 1-star sort leaves the grade and the teaching labels alone.
    out = body(asyncio.run(g.personal_star({"path": "C:/a.jpg", "stars": 1})))
    assert out == {"ok": True, "stars": 1}
    ph = catalog_store.load(cat)["photos"][0]
    assert (ph["grade"], ph["stars"]) == ("Strong ✅", 1)
    assert rs.get("C:/a.jpg") == 0

    # Teaching Weak sets the grade and the label, not the visible stars.
    out = body(asyncio.run(g.personal_grade({"path": "C:/a.jpg", "grade": "Weak"})))
    assert out["grade"].startswith("Weak") and out["taught"] is True
    ph = catalog_store.load(cat)["photos"][0]
    assert ph["grade"].startswith("Weak") and ph["stars"] == 1 and ph["taught"] is True
    assert rs.get("C:/a.jpg") == 1

    # Clearing the override reverts to the machine's bucket for its score.
    out = body(asyncio.run(g.personal_grade({"path": "C:/a.jpg", "grade": None})))
    assert out["grade"].startswith("Strong") and out["taught"] is False

    from fastapi import HTTPException
    with pytest.raises(HTTPException):
        asyncio.run(g.personal_grade({"path": "C:/a.jpg", "grade": "Great"}))
    with pytest.raises(HTTPException):
        asyncio.run(g.personal_star({"path": "C:/a.jpg", "stars": 9}))
