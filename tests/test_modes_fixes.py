"""Regressions found by the 2026-12-15 end-to-end check of Story, Contest and
Creative in cloud-only mode."""
from __future__ import annotations

import subprocess
import sys
import textwrap
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "src"))
sys.path.insert(0, str(ROOT))


def test_expand_brief_route_serves_expand_brief():
    # A helper was inserted between the route decorator and expand_brief, so the
    # route served the helper (fn, **kw) and every click answered 422.
    import server_impl  # noqa: F401  (loads the app before its routers)
    import routers.creative as cr
    route = next(r for r in cr.router.routes
                 if getattr(r, "path", "") == "/api/creative-direction/expand-brief")
    assert route.endpoint.__name__ == "expand_brief"


def test_story_pool_drops_photos_whose_files_are_gone(tmp_path):
    # Story/Contest choose from the whole graded library. Photos moved or deleted
    # since grading were still chosen; 5 of 6 picks failed to copy.
    import server_impl  # noqa: F401  (loads the app before its routers)
    import routers.creative as cr
    here = tmp_path / "a.jpg"
    here.write_bytes(b"x")
    rows = [{"path": str(here), "score": 0.7},
            {"path": str(tmp_path / "moved.jpg"), "score": 0.9},
            {"path": "", "score": 0.5}]
    kept = cr._pool_rows_on_disk(rows)
    assert [r["path"] for r in kept] == [str(here)]


def test_story_pool_filter_is_applied_to_both_sources():
    src = (ROOT / "routers" / "creative.py").read_text(encoding="utf-8")
    assert src.count("_pool_rows_on_disk(") >= 3     # definition + catalog + LanceDB


def test_server_startup_never_imports_torch_in_cloud_only_mode():
    # The lifespan's hardware probe and cudnn switch imported torch even when no
    # model may load here; the lite (no-torch) build would break on it.
    script = textwrap.dedent(f"""
        import os, sys, asyncio, importlib.abc
        os.environ["FIRSTCUT_LOCAL_MODELS"] = "0"
        os.environ["FIRSTCUT_LOCAL_LLM"] = "0"
        sys.path[:0] = [{str(ROOT / "src")!r}, {str(ROOT)!r}]
        os.chdir({str(ROOT)!r})
        import traceback
        tried = []
        class Block(importlib.abc.MetaPathFinder):
            # Simulates a machine without torch (the cloud-only build). LanceDB
            # probes for torch as an optional extra (lancedb/dependencies.py)
            # and copes with its absence; only OUR code asking for it fails.
            def find_spec(self, name, path, target=None):
                if name.split(".")[0] == "torch":
                    f, probe = sys._getframe(1), False
                    while f is not None:
                        fn = f.f_code.co_filename.replace(os.sep, "/")
                        if fn.endswith("lancedb/dependencies.py"):
                            probe = True
                            break
                        f = f.f_back
                    if not probe:
                        tried.append(name + " <- " + "".join(traceback.format_stack(limit=6)))
                    raise ImportError("torch blocked by test")
                return None
        sys.meta_path.insert(0, Block())
        import server_impl
        async def go():
            async with server_impl.lifespan(server_impl.app):
                pass
        try:
            asyncio.run(go())
        except Exception as exc:
            print("LIFESPAN ERROR", type(exc).__name__, exc)
        print("TORCH TRIED", sorted(set(tried)))
    """)
    out = subprocess.run([sys.executable, "-c", script], capture_output=True, text=True,
                         timeout=180, cwd=str(ROOT), encoding="utf-8", errors="replace")
    line = next((x for x in out.stdout.splitlines() if x.startswith("TORCH TRIED")), "")
    assert line == "TORCH TRIED []", (line, out.stdout[-2000:], out.stderr[-2000:])


# ── Database pre-open must never lose the library (2026-12-15) ───────────────
# Two failed starts in a row destroyed a real library: the first moved it to
# lance.db.quarantine, the second deleted that quarantine before moving the
# (new, empty) database over it. A missing library also counted as "corrupt".

def _fake_db(tmp_path, marker):
    d = tmp_path / "lance.db"
    d.mkdir()
    (d / "marker.txt").write_text(marker, encoding="utf-8")
    return d


def test_preopen_leaves_db_alone_when_a_library_fails_to_import(tmp_path, monkeypatch):
    import server_impl
    import lance_store
    d = _fake_db(tmp_path, "real")
    monkeypatch.setattr(lance_store, "_DB_DIR", str(d))

    def boom():
        raise ImportError("torch blocked")
    monkeypatch.setattr(lance_store, "_open_table", boom)
    server_impl._preopen_lancedb()
    assert (d / "marker.txt").read_text(encoding="utf-8") == "real"
    assert sorted(p.name for p in tmp_path.iterdir()) == ["lance.db"]


def test_two_failed_opens_keep_the_first_quarantine(tmp_path, monkeypatch):
    import server_impl
    import lance_store
    d = _fake_db(tmp_path, "real")
    monkeypatch.setattr(lance_store, "_DB_DIR", str(d))

    def boom():
        raise RuntimeError("bad manifest")
    monkeypatch.setattr(lance_store, "_open_table", boom)
    server_impl._preopen_lancedb()              # real library moved aside
    server_impl._preopen_lancedb()              # nothing there: must not touch the quarantine
    _fake_db(tmp_path, "fresh")
    server_impl._preopen_lancedb()              # a second quarantine, beside the first
    markers = sorted((p / "marker.txt").read_text(encoding="utf-8")
                     for p in tmp_path.iterdir() if p.name.startswith("lance.db.quarantine"))
    assert markers == ["fresh", "real"]


def test_story_paths_never_import_torch_in_cloud_only_mode():
    for rel in ("routers/creative.py", "src/creative_director.py"):
        src = (ROOT / rel).read_text(encoding="utf-8")
        assert "import torch" not in src, rel


def test_free_vram_is_none_without_touching_torch_when_cloud_only(monkeypatch):
    import local_models
    monkeypatch.setenv("FIRSTCUT_LOCAL_MODELS", "0")
    had = "torch" in sys.modules
    assert local_models.free_vram_gb() is None
    assert ("torch" in sys.modules) == had


def test_story_release_step_is_skipped_when_nothing_runs_locally():
    # The "free GPU memory before Story" step imported vision_grading_heads,
    # which imports torch, even though nothing had been loaded on this machine.
    src = (ROOT / "routers" / "creative.py").read_text(encoding="utf-8")
    i = src.index("Release SigLIP-2 singleton before Creative Mode LLMs load")
    block = src[i:src.index("# ── Run pipeline", i)]
    assert "_release_local_models_for_story()" in block
    import server_impl  # noqa: F401
    import routers.creative as cr
    import grade_pipeline_v2 as gp
    calls = []
    orig = gp.release_grading_models
    gp.release_grading_models = lambda: calls.append(1)
    try:
        import os
        old = os.environ.get("FIRSTCUT_LOCAL_MODELS")
        os.environ["FIRSTCUT_LOCAL_MODELS"] = "0"
        cr._release_local_models_for_story()
        assert calls == []
    finally:
        gp.release_grading_models = orig
        if old is None:
            os.environ.pop("FIRSTCUT_LOCAL_MODELS", None)
        else:
            os.environ["FIRSTCUT_LOCAL_MODELS"] = old


def test_vram_manager_import_and_purge_never_load_torch():
    # Story's review pass imports vram_manager, which imported torch at load.
    script = textwrap.dedent(f"""
        import sys, importlib.abc
        sys.path[:0] = [{str(ROOT / "src")!r}]
        class Block(importlib.abc.MetaPathFinder):
            def find_spec(self, name, path, target=None):
                if name.split(".")[0] == "torch":
                    raise ImportError("torch blocked by test")
        sys.meta_path.insert(0, Block())
        from vram_manager import VRAMManager
        VRAMManager.purge_vram()
        print("OK")
    """)
    out = subprocess.run([sys.executable, "-c", script], capture_output=True, text=True,
                         timeout=120, cwd=str(ROOT))
    assert out.stdout.strip().endswith("OK"), out.stderr[-1500:]


def test_qwen_vlm_grader_import_does_not_load_torch():
    """Critique details imports this module in cloud mode; torch must stay out."""
    import subprocess, sys as _sys
    code = ("import sys; sys.path.insert(0, 'src'); import qwen_vlm_grader; "
            "print('torch' in sys.modules)")
    out = subprocess.run([_sys.executable, "-c", code], capture_output=True, text=True,
                         cwd=str(Path(__file__).resolve().parent.parent), timeout=120)
    assert out.stdout.strip().splitlines()[-1] == "False", out.stderr[-2000:]
