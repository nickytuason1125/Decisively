"""/api/catalog/save writes one row per path (2026-10-13).

Live failure: a cull listed the open folder twice, the gallery held every
OKA photo twice, and this save wrote both copies (68 rows for 34 photos).
"""
import asyncio
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))


def test_save_drops_duplicate_paths(tmp_path, monkeypatch):
    import routers.misc as misc
    cat = tmp_path / "catalog.json"
    monkeypatch.setattr(misc, "_CATALOG_PATH", cat)
    rows = [
        {"path": "C:\\x\\a.jpg", "grade": "Mid"},
        {"path": "C:\\x\\b.jpg", "grade": "Weak"},
        {"path": "C:\\x\\a.jpg", "grade": "Strong"},
    ]
    asyncio.run(misc.save_catalog({"photos": rows, "folders": ["C:\\x"]}))
    saved = json.loads(cat.read_text(encoding="utf-8"))["photos"]
    assert [p["path"] for p in saved] == ["C:\\x\\a.jpg", "C:\\x\\b.jpg"]
    assert saved[0]["grade"] == "Strong"          # last copy wins


def test_save_of_one_folder_keeps_the_rest_of_the_library(tmp_path, monkeypatch):
    """2026-12-15: opening one graded folder auto-saved only its 12 photos and
    the save REPLACED the 876-photo library. A save only adds and updates."""
    import routers.misc as misc
    cat = tmp_path / "catalog.json"
    monkeypatch.setattr(misc, "_CATALOG_PATH", cat)
    misc._CATALOG_CACHE["key"] = None
    cat.write_text(json.dumps({"photos": [
        {"path": "D:/other/keep.jpg", "grade": "Strong", "score": 0.8},
        {"path": "C:/x/a.jpg", "grade": "Mid", "breakdown": {"k": 1}},
    ], "folders": ["D:/other", "C:/x"]}), encoding="utf-8")
    asyncio.run(misc.save_catalog({"photos": [{"path": "C:/x/a.jpg", "grade": "Strong"}],
                                   "folders": ["C:/x"]}))
    d = json.loads(cat.read_text(encoding="utf-8"))
    by = {p["path"]: p for p in d["photos"]}
    assert set(by) == {"D:/other/keep.jpg", "C:/x/a.jpg"}
    assert by["C:/x/a.jpg"]["grade"] == "Strong" and by["C:/x/a.jpg"]["breakdown"] == {"k": 1}
    assert set(d["folders"]) == {"D:/other", "C:/x"}
