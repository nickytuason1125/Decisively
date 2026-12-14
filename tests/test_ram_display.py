"""The RAM chip shows memory the way Task Manager does (2026-10-04).

The cull's gate moved to commit headroom (RAM + pagefile), and the chip's
endpoint inherited it — it read 18.8 GB "free" on a 16.8 GB machine with
2.2 GB physically free. The display stays min(physical, commit).
"""
from __future__ import annotations

import sys
import types
from pathlib import Path

_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(_ROOT))
sys.path.insert(0, str(_ROOT / "src"))

import server_impl  # noqa: E402,F401  (mounts routers)
from routers import system  # noqa: E402


def test_chip_shows_physical_free_not_commit(monkeypatch):
    import server_impl as si
    import psutil
    monkeypatch.setattr(si, "_accurate_free_gb", lambda: 18.84)              # commit headroom
    monkeypatch.setattr(si, "_accurate_commit_headroom_gb", lambda: 18.84)
    monkeypatch.setattr(psutil, "virtual_memory",
                        lambda: types.SimpleNamespace(available=2.18e9, total=16.8e9, percent=87.1))
    d = system._ram_payload()
    assert d["ram_free_gb"] == 2.18
    assert d["ram_free_gb"] <= d["ram_total_gb"]
    assert d["ram_commit_free_gb"] == 18.84
    assert d["commit_limited"] is False


def test_small_pagefile_still_shows_the_scarcer_commit(monkeypatch):
    import server_impl as si
    import psutil
    monkeypatch.setattr(si, "_accurate_free_gb", lambda: 0.9)
    monkeypatch.setattr(si, "_accurate_commit_headroom_gb", lambda: 0.9)
    monkeypatch.setattr(psutil, "virtual_memory",
                        lambda: types.SimpleNamespace(available=6.0e9, total=16.8e9, percent=60.0))
    d = system._ram_payload()
    assert d["ram_free_gb"] == 0.9
    assert d["commit_limited"] is True
