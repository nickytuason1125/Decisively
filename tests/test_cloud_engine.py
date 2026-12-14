"""Tests for src/cloud_engine.py (remote serverless GPU SigLIP/TOPIQ client)."""
from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

import cloud_engine  # noqa: E402
import run_profile  # noqa: E402


def _make_jpg(path: Path, size=(1200, 800), color=(40, 90, 140)) -> Path:
    im = Image.new("RGB", size, color=color)
    im.save(path, format="JPEG", quality=90)
    return path


def test_disabled_by_default(monkeypatch):
    monkeypatch.delenv("FIRSTCUT_CLOUD_ENGINE_URL", raising=False)
    assert cloud_engine.enabled() is False
    assert run_profile.required_ram_gb(100) >= 3.0


def test_ram_floor_drops_when_cloud_engine_enabled(monkeypatch):
    monkeypatch.setenv("FIRSTCUT_CLOUD_ENGINE_URL", "https://example.modal.run")
    monkeypatch.delenv("FIRSTCUT_MIN_RAM_GB", raising=False)
    assert cloud_engine.enabled() is True
    assert run_profile.required_ram_gb(100) == 0.5


def test_encode_jpeg_preview_resizes_and_strips_exif(tmp_path):
    p = _make_jpg(tmp_path / "shot.jpg", size=(1600, 1000))
    b64 = cloud_engine.encode_jpeg_preview(str(p), max_px=512)
    assert b64 is not None
    import base64
    import io
    raw = base64.b64decode(b64)
    with Image.open(io.BytesIO(raw)) as out:
        assert max(out.size) <= 512
        assert len(out.getexif()) == 0


def test_grade_folder_batches_and_maps_v2_schema(tmp_path, monkeypatch):
    p1 = _make_jpg(tmp_path / "a.jpg")
    p2 = _make_jpg(tmp_path / "b.jpg")
    p3 = _make_jpg(tmp_path / "c.jpg")

    monkeypatch.setenv("FIRSTCUT_CLOUD_ENGINE_URL", "https://demo.modal.run")
    monkeypatch.setenv("FIRSTCUT_CLOUD_ENGINE_KEY", "fc_secret_test_key")
    monkeypatch.setenv("FIRSTCUT_CLOUD_ENGINE_BATCH", "2")

    calls = []

    def fake_post(endpoint, payload, timeout=120.0, max_retries=3):
        calls.append((endpoint, payload))
        out = []
        for idx, item in enumerate(payload["photos"]):
            score = 0.72 if int(item["id"]) == 0 else (0.50 if int(item["id"]) == 1 else 0.30)
            out.append({
                "id": item["id"],
                "score": score,
                "breakdown": {"Composition": score, "Lighting": score},
                "cluster_id": -1,
                "is_duplicate": False,
            })
        return {"ok": True, "results": out, "usage": {"photos": len(out), "credits_used": len(out)}}

    monkeypatch.setattr(cloud_engine, "_post_batch", fake_post)

    res = cloud_engine.grade_folder([str(p1), str(p2), str(p3)], preset="Classic Street")
    assert len(calls) == 2  # 3 photos with batch size 2 -> 2 requests
    assert calls[0][0] == "https://demo.modal.run/grade_batch"
    assert res["pipeline"] == "v2+cloud-engine"
    assert res["total"] == 3
    assert res["strong"] == 1
    assert res["mid"] == 1
    assert res["weak"] == 1
    assert [g["path"] for g in res["gallery"]] == [str(p1), str(p2), str(p3)]


def test_redact_scrubs_engine_key(monkeypatch):
    monkeypatch.setenv("FIRSTCUT_CLOUD_ENGINE_KEY", "fc_super_secret_123")
    msg = cloud_engine.redact("Auth failed with fc_super_secret_123")
    assert "fc_super_secret_123" not in msg
    assert "…redacted…" in msg
