"""TOPIQ must run eager (like the Windows laptop) when FIRSTCUT_NO_TORCH_COMPILE=1.

On the Linux GPU worker Triton exists, so torch.compile used to re-compile the
model in every fresh process (~a minute) and score slightly differently from the
eager path the laptop's grades were measured on.
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

import torch  # noqa: E402
import vision_grading_heads as v  # noqa: E402


def _head(monkeypatch):
    h = v.UniQAHead.__new__(v.UniQAHead)
    h._model = None
    h._device = "cuda"
    monkeypatch.setattr(v.UniQAHead, "_timed_create", staticmethod(lambda *a, **k: object()))
    monkeypatch.setattr("importlib.util.find_spec", lambda name, *a, **k: object())  # pretend triton exists
    return h


def test_compile_skipped_when_switch_set(monkeypatch):
    called = []
    monkeypatch.setattr(torch, "compile", lambda m, **k: called.append(1) or m)
    monkeypatch.setenv("FIRSTCUT_NO_TORCH_COMPILE", "1")
    _head(monkeypatch).load()
    assert called == []


def test_compile_still_used_when_switch_unset(monkeypatch):
    called = []
    monkeypatch.setattr(torch, "compile", lambda m, **k: called.append(1) or m)
    monkeypatch.delenv("FIRSTCUT_NO_TORCH_COMPILE", raising=False)
    _head(monkeypatch).load()
    assert called == [1]
