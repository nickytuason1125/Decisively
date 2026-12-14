"""/api/annotations accepts real photo names and still refuses traversal.

The id is interpolated into a file path under static/eye_feature_overlays, so
it was locked to [0-9A-Za-z_.-]. That also refused Lightroom export names like
"4STAR (10 of 392)", hiding overlays and annotations for every such photo.

The route is called directly (see test_security_isolation.py: the installed
starlette TestClient is incompatible with httpx 0.28).
"""
from __future__ import annotations

import asyncio
import sys
from pathlib import Path

import pytest
from fastapi import HTTPException

ROOT = Path(__file__).resolve().parent.parent
for _p in (str(ROOT / "src"), str(ROOT)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import server_impl  # noqa: E402,F401  (mounts the routers)
from routers import extras  # noqa: E402


def _call(name: str):
    return asyncio.run(extras.get_annotations(name))


@pytest.mark.parametrize("name", ["4STAR (10 of 392)", "oka1 (1 of 34)", "DSC_0001", "P1000123.RW2"])
def test_real_photo_names_are_accepted(name):
    assert _call(name).status_code == 200


@pytest.mark.parametrize("name", ["..", "a..b", " lead", "trail ", "a\\b", "a/b", "a;b", "C:x"])
def test_traversal_shapes_are_refused(name):
    with pytest.raises(HTTPException) as e:
        _call(name)
    assert e.value.status_code == 400
