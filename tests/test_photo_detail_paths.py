"""/api/photo-detail must find a photo however its path is spelled.

The frontend sends forward slashes (sanitizePath) while the catalog stores
Windows backslashes. An exact-string match returned photo=None for every
selection, so the Breakdown panel ran on an empty breakdown and showed the
same generic "Soft / Empty Scene / Loose Frame" for every photo."""
import asyncio
import json

import server_impl  # noqa: F401  (routers import it first)
import routers.misc as misc


def _detail(monkeypatch, catalog, path):
    monkeypatch.setattr(misc, "_load_catalog_cached", lambda: catalog)
    resp = asyncio.run(misc.get_photo_detail(path))
    return json.loads(resp.body)


CAT = {"photos": [{"path": "C:\\Shoots\\Mid\\DSC03181.jpg", "grade": "Strong",
                   "breakdown": {"Composition": 0.72}}]}


def test_forward_slash_path_finds_backslash_entry(monkeypatch, tmp_path):
    monkeypatch.setattr(misc, "_CATALOG_PATH", tmp_path / "catalog.json")
    (tmp_path / "catalog.json").write_text("{}")
    out = _detail(monkeypatch, CAT, "C:/Shoots/Mid/DSC03181.jpg")
    assert out["exists"] is True
    assert out["photo"]["breakdown"] == {"Composition": 0.72}


def test_exact_path_and_case_still_resolve(monkeypatch, tmp_path):
    monkeypatch.setattr(misc, "_CATALOG_PATH", tmp_path / "catalog.json")
    (tmp_path / "catalog.json").write_text("{}")
    assert _detail(monkeypatch, CAT, "C:\\Shoots\\Mid\\DSC03181.jpg")["exists"] is True
    assert _detail(monkeypatch, CAT, "c:/shoots/mid/dsc03181.jpg")["exists"] is True
    assert _detail(monkeypatch, CAT, "C:/Shoots/Mid/OTHER.jpg")["exists"] is False
