"""Writable state must live in ONE place, outside the install, when frozen."""
import ast
import os
import re
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

import app_paths

_ROOT = Path(__file__).resolve().parent.parent


def test_source_mode_is_the_repo_cache(monkeypatch):
    monkeypatch.delattr(sys, "frozen", raising=False)
    assert app_paths.data_root() == _ROOT
    assert app_paths.cache_dir() == _ROOT / "cache"
    assert app_paths.rel_cache_dir() == Path("cache")


def test_frozen_mode_uses_the_per_user_dir(monkeypatch, tmp_path):
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    monkeypatch.delenv("CURATOR_DATA_DIR", raising=False)
    monkeypatch.setattr(app_paths, "_made", False)
    want = tmp_path / "FirstCut" / "cache"
    assert app_paths.cache_dir() == want
    assert want.is_dir(), "a fresh install has no cache dir - cache_dir() must create it"
    assert app_paths.rel_cache_dir() == want


def test_frozen_mode_honours_curator_data_dir(monkeypatch, tmp_path):
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setenv("CURATOR_DATA_DIR", str(tmp_path / "d"))
    monkeypatch.setattr(app_paths, "_made", False)
    assert app_paths.cache_dir() == tmp_path / "d" / "cache"


_FORBIDDEN = [
    re.compile(r'Path\(__file__\)(?:\.resolve\(\))?\.parent\.parent\s*/\s*"cache"'),
    re.compile(r'Path\("cache[/"]'),
]


def test_no_module_derives_its_own_cache_dir():
    """Regression guard: one stray derivation re-splits state in the installer."""
    bad = []
    for p in sorted(list((_ROOT / "src").glob("*.py")) + list((_ROOT / "routers").glob("*.py"))):
        if p.name == "app_paths.py":
            continue
        s = p.read_text(encoding="utf-8")
        for rx in _FORBIDDEN:
            for m in rx.finditer(s):
                bad.append(f"{p.name}:{s.count(chr(10), 0, m.start()) + 1}")
    assert not bad, "derive cache paths via app_paths, not __file__/CWD: " + ", ".join(bad)


def test_migrated_modules_really_import_the_helper():
    """The import must be a module-level statement, not text inside a docstring."""
    for p in sorted(list((_ROOT / "src").glob("*.py")) + list((_ROOT / "routers").glob("*.py"))):
        s = p.read_text(encoding="utf-8")
        if not re.search(r"\b_(?:rel_)?cache_dir\(\)", s) or p.name == "app_paths.py":
            continue
        tree = ast.parse(s)
        names = {a.asname or a.name for n in ast.walk(tree)
                 if isinstance(n, ast.ImportFrom) and n.module == "app_paths" for a in n.names}
        assert names & {"_cache_dir", "_rel_cache_dir"}, f"{p.name} uses _cache_dir without importing it"


def test_bundled_weight_caches_only_in_the_installed_build(monkeypatch, tmp_path):
    for v in ("TORCH_HOME", "HF_HUB_CACHE"):
        monkeypatch.delenv(v, raising=False)
    monkeypatch.delattr(sys, "frozen", raising=False)
    app_paths.use_bundled_weight_caches()
    assert "TORCH_HOME" not in os.environ          # source: developer caches stay

    (tmp_path / "models" / "weight_cache" / "torch").mkdir(parents=True)
    (tmp_path / "models" / "weight_cache" / "hf").mkdir()
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setattr(sys, "_MEIPASS", str(tmp_path), raising=False)
    app_paths.use_bundled_weight_caches()
    assert os.environ["TORCH_HOME"] == str(tmp_path / "models" / "weight_cache" / "torch")
    assert os.environ["HF_HUB_CACHE"] == str(tmp_path / "models" / "weight_cache" / "hf")


def test_workers_point_at_bundled_weights_before_loading_models():
    for name in ("iqa_worker.py", "encode_worker.py", "detect_worker.py"):
        s = (_ROOT / "src" / name).read_text(encoding="utf-8")
        call = s.index("use_bundled_weight_caches()")
        for heavy in ("import torch", "import pyiqa", "import timm"):
            if heavy in s:
                assert call < s.index(heavy), f"{name}: {heavy} before the weight-cache call"
