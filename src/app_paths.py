"""Where FirstCut keeps its writable state — the ONE definition.

From source this is the repo root, exactly as before: ``<repo>/cache``.

Frozen (the installed app) it is the per-user data dir —
``%LOCALAPPDATA%\\FirstCut`` on Windows, or ``CURATOR_DATA_DIR`` when set —
NOT anywhere under the install. Before this module existed, ~50 call sites
derived the cache dir themselves, and in a PyInstaller build they disagreed:

  * ``Path(__file__).parent.parent / "cache"``  -> ``<install>/cache``
    (frozen modules live at ``_internal/<name>.pyc``)
  * ``Path("cache/...")`` (CWD = ``_MEIPASS``)  -> ``<install>/_internal/cache``
  * ``server_impl._DATA_DIR / "cache"``         -> ``%LOCALAPPDATA%/FirstCut/cache``

So ratings, the taste head and the cloud key lived in three places, two of
them inside the install dir that an update or uninstall replaces. Every
module now asks here instead. Never derive a cache path from ``__file__``
or the CWD again.
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parent.parent
_made = False


def is_frozen() -> bool:
    return bool(getattr(sys, "frozen", False))


def data_root() -> Path:
    """Root of writable state. Source: the repo. Frozen: the per-user dir."""
    if is_frozen():
        env = os.environ.get("CURATOR_DATA_DIR", "").strip()
        if env:
            return Path(env)
        from platform_compat import app_data_dir
        return app_data_dir()
    return _REPO_ROOT


def cache_dir() -> Path:
    """Absolute cache dir; created on first use (a fresh install has none)."""
    global _made
    p = data_root() / "cache"
    if not _made:
        try:
            p.mkdir(parents=True, exist_ok=True)
            _made = True
        except OSError:
            pass
    return p


def rel_cache_dir() -> Path:
    """For sites that were CWD-relative ``Path("cache")``.

    From source it stays relative — the launcher chdirs to the repo root, and
    tests chdir into a tmp dir to isolate these exact files — so behaviour
    there is unchanged. Frozen it is the absolute per-user cache dir, because
    the CWD is the read-only bundle.
    """
    return cache_dir() if is_frozen() else Path("cache")


def bundled_weight_cache() -> Path:
    """Where the installed build keeps third-party weights that libraries
    normally fetch into the USER's caches (2026-11-14): TOPIQ's checkpoint
    (pyiqa → TORCH_HOME/hub/pyiqa) and its timm resnet50 backbone (Hugging
    Face hub cache). Grading runs offline (HF_HUB_OFFLINE=1, CLAUDE.md rule
    5), so on a fresh PC those caches are empty and TOPIQ cannot load — the
    grade silently falls back to CLIP technical scores, which moved 42% of a
    test cull's buckets. Staged by scripts/stage_weight_cache.py."""
    root = Path(getattr(sys, "_MEIPASS", Path(sys.executable).parent)) if is_frozen() else _REPO_ROOT
    return root / "models" / "weight_cache"


def use_bundled_weight_caches() -> None:
    """Point torch-hub and the HF hub cache at the bundled weights. Installed
    build only — from source the developer's own caches stay in charge — and
    setdefault, so an explicit environment always wins. Call BEFORE importing
    pyiqa/timm/torch hub users (they read these variables at import)."""
    if not is_frozen():
        return
    base = bundled_weight_cache()
    if (base / "torch").is_dir():
        os.environ.setdefault("TORCH_HOME", str(base / "torch"))
    if (base / "hf").is_dir():
        os.environ.setdefault("HF_HUB_CACHE", str(base / "hf"))
