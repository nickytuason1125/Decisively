"""Cloud-only migration: no local-LLM weight is offered, fetched or required.

FirstCut runs every LLM job on the cloud model. The local GGUFs / Qwen VLM stay
available only behind FIRSTCUT_LOCAL_LLM=1, and nothing may offer to download
them (or report them missing) while that switch is off.
"""
from __future__ import annotations

import asyncio
import importlib
import sys
from pathlib import Path

import pytest

_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(_ROOT))
sys.path.insert(0, str(_ROOT / "src"))
sys.path.insert(0, str(_ROOT / "scripts"))

import server_impl  # noqa: E402,F401  (routers.extras <-> server_impl is circular)
import routers.extras as extras  # noqa: E402


def _plan_groups(monkeypatch, local: str | None, groups):
    fm = importlib.import_module("fetch_models")
    if local is None:
        monkeypatch.delenv("FIRSTCUT_LOCAL_LLM", raising=False)
    else:
        monkeypatch.setenv("FIRSTCUT_LOCAL_LLM", local)
    return {g for g, _n, _s, _f in fm.build_plan("low", set(groups))}, fm


def test_fetch_plan_skips_local_llm_weights_by_default(monkeypatch):
    got, fm = _plan_groups(monkeypatch, None, {"required", "optional", "deep"})
    assert got == {"required"}


def test_fetch_plan_includes_local_weights_only_when_allowed(monkeypatch):
    got, fm = _plan_groups(monkeypatch, "1", {"required", "optional", "deep"})
    assert got == {"required", "optional", "deep"}


def test_engine_health_reports_nothing_missing_in_cloud_only(monkeypatch):
    import cloud_llm
    monkeypatch.setattr(cloud_llm, "local_llm_allowed", lambda: False)
    resp = asyncio.run(extras.health_engine())
    body = __import__("json").loads(resp.body)
    assert body["missing_models"] == []
    assert body["status"] == "online"


def test_engine_health_still_lists_missing_when_local_allowed(monkeypatch):
    import cloud_llm
    import model_registry as mr
    monkeypatch.setattr(cloud_llm, "local_llm_allowed", lambda: True)
    monkeypatch.setattr(mr, "missing_gguf", lambda: [mr.GGUF_MODELS[0]])
    body = __import__("json").loads(asyncio.run(extras.health_engine()).body)
    assert body["missing_models"] == [mr.GGUF_MODELS[0].dest.name]
