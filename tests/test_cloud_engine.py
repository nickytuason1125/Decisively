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


def test_disabled_by_default(monkeypatch, tmp_path):
    monkeypatch.delenv("FIRSTCUT_CLOUD_ENGINE_URL", raising=False)
    monkeypatch.setattr(cloud_engine, "CONFIG_PATH", tmp_path / "none.json")
    cloud_engine._drop_cache()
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


# ── Settings, metering and cap (cloud-by-default work) ──────────────────────
import json as _json


def _fresh(monkeypatch, tmp_path):
    import cloud_engine as ce
    monkeypatch.delenv("FIRSTCUT_CLOUD_ENGINE_URL", raising=False)
    monkeypatch.delenv("FIRSTCUT_CLOUD_ENGINE_KEY", raising=False)
    monkeypatch.setattr(ce, "CONFIG_PATH", tmp_path / "cloud_engine.json")
    monkeypatch.setattr(ce, "USAGE_PATH", tmp_path / "cloud_engine_usage.jsonl")
    ce._drop_cache()
    return ce


def test_saved_config_enables_engine_and_hides_key(monkeypatch, tmp_path):
    ce = _fresh(monkeypatch, tmp_path)
    assert not ce.enabled()
    ce.save_config(enabled=True, url="https://x.modal.run/", api_key="sekret-abcd")
    assert ce.enabled()
    st = ce.public_status()
    assert st["key_last4"] == "abcd" and "sekret" not in _json.dumps(st)
    assert "sekret" not in (tmp_path / "cloud_engine.json").read_text()


def test_toggle_off_disables_even_with_url(monkeypatch, tmp_path):
    ce = _fresh(monkeypatch, tmp_path)
    ce.save_config(enabled=True, url="https://x.modal.run")
    ce.save_config(enabled=False)
    assert not ce.enabled()


def test_env_url_wins_over_file(monkeypatch, tmp_path):
    ce = _fresh(monkeypatch, tmp_path)
    ce.save_config(enabled=False, url="https://file.example")
    monkeypatch.setenv("FIRSTCUT_CLOUD_ENGINE_URL", "https://env.example")
    assert ce.enabled() and ce._url() == "https://env.example"


def test_monthly_photo_cap_switches_engine_off(monkeypatch, tmp_path):
    ce = _fresh(monkeypatch, tmp_path)
    ce.save_config(enabled=True, url="https://x.modal.run", monthly_cap_photos=100)
    ce.record_usage(60)
    assert ce.enabled() and ce.month_photos() == 60
    ce.record_usage(40)
    assert not ce.enabled() and ce.cap_reached()
    ce.save_config(monthly_cap_photos=0)          # 0 = no cap
    assert ce.enabled()


def test_old_months_do_not_count(monkeypatch, tmp_path):
    ce = _fresh(monkeypatch, tmp_path)
    (tmp_path / "cloud_engine_usage.jsonl").write_text(
        _json.dumps({"t": 1000.0, "n": 999}) + "\n")
    assert ce.month_photos() == 0


def test_engine_routes_save_and_reject_plain_http(monkeypatch, tmp_path):
    import asyncio
    import server_impl  # noqa: F401  (mounts the routers)
    from routers import system
    ce = _fresh(monkeypatch, tmp_path)
    save = lambda **kw: asyncio.run(system.cloud_engine_save(system.CloudEngineSettings(**kw)))
    bad = save(url="http://evil.example")
    assert bad.status_code == 400 and not ce.enabled()
    ok = save(enabled=True, url="https://x.modal.run", api_key="k-wxyz")
    assert ok["enabled"] and ok["key_last4"] == "wxyz"
    assert asyncio.run(system.cloud_engine_status())["url"] == "https://x.modal.run"


def test_local_ram_gate_skipped_when_engine_on(monkeypatch, tmp_path):
    from routers import grading
    ce = _fresh(monkeypatch, tmp_path)
    assert grading._cloud_engine_on() is False
    ce.save_config(enabled=True, url="https://x.modal.run")
    assert grading._cloud_engine_on() is True


def test_models_status_says_when_grading_is_on_the_cloud(monkeypatch, tmp_path):
    """The header RAM chip reads /api/models/status until the first RAM poll
    lands. Without this flag it flashed 'grading needs ~3.8 GB' in cloud mode."""
    import asyncio
    import server_impl  # noqa: F401  (mounts the routers)
    from routers import system
    ce = _fresh(monkeypatch, tmp_path)
    status = lambda: json.loads(asyncio.run(system.model_status()).body)
    assert status()["cloud_engine"] is False
    ce.save_config(enabled=True, url="https://x.modal.run")
    assert status()["cloud_engine"] is True


def test_modal_per_function_urls(monkeypatch, tmp_path):
    ce = _fresh(monkeypatch, tmp_path)
    g = "https://u--app-cloudgrader-grade-batch.us-east.modal.run"
    assert ce.batch_endpoint(g) == g                      # used as-is
    assert ce.health_endpoint(g) == g.replace("grade-batch", "health")
    assert ce.batch_endpoint("https://x.example") == "https://x.example/grade_batch"
    assert ce.health_endpoint("https://x.example") == "https://x.example/health"


# ── Reliability: resume, split-retry, partial failure ───────────────────────
def _photos(tmp_path, n):
    ps = []
    for i in range(n):
        p = tmp_path / f"p{i}.jpg"
        Image.new("RGB", (64, 48), (i * 5 % 255, 80, 120)).save(p, "JPEG")
        ps.append(str(p))
    return ps


def _echo(calls):
    def post(endpoint, payload, **kw):
        calls.append([x["id"] for x in payload["photos"]])
        return {"results": [{"id": x["id"], "score": 0.7} for x in payload["photos"]]}
    return post


def test_failed_batch_is_split_and_only_bad_photo_is_skipped(monkeypatch, tmp_path):
    ce = _fresh(monkeypatch, tmp_path)
    monkeypatch.setattr(ce, "CKPT_PATH", tmp_path / "ckpt.json")
    ce.save_config(enabled=True, url="https://x.modal.run")
    paths = _photos(tmp_path, 6)
    def post(endpoint, payload, **kw):
        ids = [x["id"] for x in payload["photos"]]
        if "3" in ids and len(ids) > 1:
            raise ce.CloudEngineFailed("batch too big")
        if ids == ["3"]:
            raise ce.CloudEngineFailed("bad photo")
        return {"results": [{"id": i, "score": 0.7} for i in ids]}
    monkeypatch.setattr(ce, "_post_batch", post)
    res = ce.grade_folder(paths)
    assert len(res["gallery"]) == 5 and res["skipped"] == 1


def test_mostly_failing_run_raises(monkeypatch, tmp_path):
    ce = _fresh(monkeypatch, tmp_path)
    monkeypatch.setattr(ce, "CKPT_PATH", tmp_path / "ckpt.json")
    ce.save_config(enabled=True, url="https://x.modal.run")
    monkeypatch.setattr(ce, "_post_batch", lambda *a, **k: (_ for _ in ()).throw(ce.CloudEngineFailed("down")))
    import pytest
    with pytest.raises(ce.CloudEngineFailed):
        ce.grade_folder(_photos(tmp_path, 6))


def test_rerun_resumes_from_checkpoint_and_does_not_double_bill(monkeypatch, tmp_path):
    ce = _fresh(monkeypatch, tmp_path)
    monkeypatch.setattr(ce, "CKPT_PATH", tmp_path / "ckpt.json")
    monkeypatch.setenv("FIRSTCUT_CLOUD_ENGINE_BATCH", "2")
    ce.save_config(enabled=True, url="https://x.modal.run")
    paths = _photos(tmp_path, 6)
    n = {"c": 0}
    def flaky(endpoint, payload, **kw):
        if {"4", "5"} & {x["id"] for x in payload["photos"]}:   # network drops for the last batch
            raise ce.CloudEngineFailed("network")
        return {"results": [{"id": x["id"], "score": 0.7} for x in payload["photos"]]}
    monkeypatch.setattr(ce, "_post_batch", flaky)
    import pytest
    with pytest.raises(ce.CloudEngineFailed):
        ce.grade_folder(paths)
    calls = []
    monkeypatch.setattr(ce, "_post_batch", _echo(calls))
    res = ce.grade_folder(paths)
    assert len(res["gallery"]) == 6
    assert sum(len(c) for c in calls) == 2          # only the unfinished batch is sent again
    assert ce.month_photos() == 6                   # each photo billed once


# ── Fail fast, say why ──────────────────────────────────────────────────────
import io as _io
import urllib.error as _uerr


def _http_error(code, detail):
    return _uerr.HTTPError("https://x", code, "err", {}, _io.BytesIO(
        _json.dumps({"detail": detail}).encode()))


def test_http_error_message_carries_the_workers_reason(monkeypatch, tmp_path):
    ce = _fresh(monkeypatch, tmp_path)
    monkeypatch.setattr(ce.time, "sleep", lambda s: None)
    def boom(*a, **k): raise _http_error(500, "SigLIP-2 failed to load")
    monkeypatch.setattr(ce.urllib.request, "urlopen", boom)
    import pytest
    with pytest.raises(ce.CloudEngineFailed) as e:
        ce._post_batch("https://x/grade_batch", {"photos": []})
    assert "SigLIP-2 failed to load" in str(e.value) and "500" in str(e.value)


def test_auth_error_is_fatal_and_not_retried(monkeypatch, tmp_path):
    ce = _fresh(monkeypatch, tmp_path)
    monkeypatch.setattr(ce.time, "sleep", lambda s: None)
    n = {"c": 0}
    def boom(*a, **k):
        n["c"] += 1
        raise _http_error(401, "Invalid key")
    monkeypatch.setattr(ce.urllib.request, "urlopen", boom)
    import pytest
    with pytest.raises(ce.CloudEngineFatal):
        ce._post_batch("https://x/grade_batch", {"photos": []})
    assert n["c"] == 1


def test_systemic_failure_stops_after_a_few_calls_not_a_split_storm(monkeypatch, tmp_path):
    ce = _fresh(monkeypatch, tmp_path)
    monkeypatch.setattr(ce, "CKPT_PATH", tmp_path / "ckpt.json")
    monkeypatch.setenv("FIRSTCUT_CLOUD_ENGINE_BATCH", "40")
    ce.save_config(enabled=True, url="https://x.modal.run")
    calls = {"c": 0}
    def post(*a, **k):
        calls["c"] += 1
        raise ce.CloudEngineFailed("Cloud engine HTTP 500: worker broken")
    monkeypatch.setattr(ce, "_post_batch", post)
    import pytest
    with pytest.raises(ce.CloudEngineFailed) as e:
        ce.grade_folder(_photos(tmp_path, 40))
    assert calls["c"] <= 5
    assert "worker broken" in str(e.value)


# ── Speed: big batches, a few requests in flight ────────────────────────────
import threading as _th
import time as _time


def test_default_batch_is_the_workers_maximum(monkeypatch, tmp_path):
    ce = _fresh(monkeypatch, tmp_path)
    monkeypatch.delenv("FIRSTCUT_CLOUD_ENGINE_BATCH", raising=False)
    assert ce._batch_size() == 100
    monkeypatch.setenv("FIRSTCUT_CLOUD_ENGINE_BATCH", "5000")
    assert ce._batch_size() == 100                      # the worker refuses more


def test_requests_run_in_parallel_but_never_beyond_the_limit(monkeypatch, tmp_path):
    ce = _fresh(monkeypatch, tmp_path)
    monkeypatch.setattr(ce, "CKPT_PATH", tmp_path / "ckpt.json")
    monkeypatch.setenv("FIRSTCUT_CLOUD_ENGINE_BATCH", "2")
    monkeypatch.setenv("FIRSTCUT_CLOUD_ENGINE_PARALLEL", "3")
    ce.save_config(enabled=True, url="https://x.modal.run")
    live = {"n": 0, "max": 0}
    lock = _th.Lock()
    def post(endpoint, payload, **kw):
        with lock:
            live["n"] += 1
            live["max"] = max(live["max"], live["n"])
        _time.sleep(0.15)
        with lock:
            live["n"] -= 1
        return {"results": [{"id": x["id"], "score": 0.7} for x in payload["photos"]]}
    monkeypatch.setattr(ce, "_post_batch", post)
    res = ce.grade_folder(_photos(tmp_path, 12))
    assert len(res["gallery"]) == 12
    assert 2 <= live["max"] <= 3
    assert ce.month_photos() == 12                       # metering stays exact under threads
    assert not (tmp_path / "ckpt.json").exists()         # cleared after a clean run


def test_parallel_fatal_error_aborts_the_run(monkeypatch, tmp_path):
    ce = _fresh(monkeypatch, tmp_path)
    monkeypatch.setattr(ce, "CKPT_PATH", tmp_path / "ckpt.json")
    monkeypatch.setenv("FIRSTCUT_CLOUD_ENGINE_BATCH", "2")
    monkeypatch.setenv("FIRSTCUT_CLOUD_ENGINE_PARALLEL", "3")
    ce.save_config(enabled=True, url="https://x.modal.run")
    monkeypatch.setattr(ce, "_post_batch",
                        lambda *a, **k: (_ for _ in ()).throw(ce.CloudEngineFatal("bad key")))
    import pytest
    with pytest.raises(ce.CloudEngineFatal):
        ce.grade_folder(_photos(tmp_path, 12))


def test_duplicate_cluster_ids_are_unique_across_batches(monkeypatch, tmp_path):
    """Each request clusters only its own photos; 'cluster 0' of batch 1 and of
    batch 2 are different clusters and must not merge in the app."""
    ce = _fresh(monkeypatch, tmp_path)
    monkeypatch.setattr(ce, "CKPT_PATH", tmp_path / "ckpt.json")
    monkeypatch.setenv("FIRSTCUT_CLOUD_ENGINE_BATCH", "2")
    monkeypatch.setenv("FIRSTCUT_CLOUD_ENGINE_PARALLEL", "1")
    ce.save_config(enabled=True, url="https://x.modal.run")
    def post(endpoint, payload, **kw):
        ids = [x["id"] for x in payload["photos"]]
        # first photo of each batch is in cluster 0, second is a loner
        return {"results": [{"id": ids[0], "score": 0.7, "cluster_id": 0},
                            {"id": ids[1], "score": 0.7, "cluster_id": -1}]}
    monkeypatch.setattr(ce, "_post_batch", post)
    res = ce.grade_folder(_photos(tmp_path, 4))
    cl = [g["cluster_id"] for g in res["gallery"]]
    assert cl[1] == -1 and cl[3] == -1                  # loners stay unclustered
    assert cl[0] >= 0 and cl[2] >= 0 and cl[0] != cl[2]  # clusters from different batches differ


# ── RAW files: previewed, upright, and never silently dropped ───────────────
# Regression (2026-12-14): the client called raw_support.is_raw / open_image(max_size=)
# — neither exists — swallowed the AttributeError and fell through to PIL, which cannot
# open RW2. 616 of the 795 rated photos (every RAW) were dropped with skipped=0.
import base64 as _b64


def _preview_size(b64):
    with Image.open(_io.BytesIO(_b64.b64decode(b64))) as out:
        return out.size


def test_raw_file_gets_a_preview_from_its_embedded_jpeg(tmp_path, monkeypatch):
    import raw_support
    p = tmp_path / "P1100493.RW2"
    p.write_bytes(b"not a real raw; the decoder is stubbed")
    monkeypatch.setattr(raw_support, "load_rgb",
                        lambda path, mode="RGB", **k: (Image.new("RGB", (1920, 1280), (90, 90, 90)), "preview"))
    b64 = cloud_engine.encode_jpeg_preview(str(p), max_px=640)
    assert b64 is not None
    assert max(_preview_size(b64)) == 640


def test_raw_preview_is_turned_upright_from_its_exif_orientation(tmp_path, monkeypatch):
    import raw_support
    p = tmp_path / "P1100494.RW2"
    p.write_bytes(b"x")

    def sideways(path, mode="RGB", **k):
        im = Image.new("RGB", (1920, 1280), (90, 90, 90))
        im.getexif()[274] = 8          # what the LX3 writes for a portrait shot
        return im, "preview"

    monkeypatch.setattr(raw_support, "load_rgb", sideways)
    w, h = _preview_size(cloud_engine.encode_jpeg_preview(str(p), max_px=640))
    assert h > w                        # portrait, not the sideways frame it was stored as


def test_an_unreadable_raw_returns_none(tmp_path, monkeypatch):
    import raw_support
    p = tmp_path / "broken.RW2"
    p.write_bytes(b"x")
    monkeypatch.setattr(raw_support, "load_rgb", lambda *a, **k: (None, "unreadable"))
    assert cloud_engine.encode_jpeg_preview(str(p), max_px=640) is None


def test_unreadable_photos_are_counted_and_named_not_dropped_silently(monkeypatch, tmp_path):
    ce = _fresh(monkeypatch, tmp_path)
    monkeypatch.setattr(ce, "CKPT_PATH", tmp_path / "ckpt.json")
    ce.save_config(enabled=True, url="https://x.modal.run")
    photos = _photos(tmp_path, 10)
    bad = photos[3]
    real = ce.encode_jpeg_preview
    monkeypatch.setattr(ce, "encode_jpeg_preview", lambda p, px=None: None if p == bad else real(p, px))
    monkeypatch.setattr(ce, "_post_batch", lambda ep, payload, **k: {
        "results": [{"id": x["id"], "score": 0.7} for x in payload["photos"]]})
    res = ce.grade_folder(photos)
    assert len(res["gallery"]) == 9
    assert res["skipped"] == 1
    assert res["unreadable"] == [bad]


def test_a_mostly_unreadable_folder_fails_before_anything_is_sent(monkeypatch, tmp_path):
    ce = _fresh(monkeypatch, tmp_path)
    monkeypatch.setattr(ce, "CKPT_PATH", tmp_path / "ckpt.json")
    ce.save_config(enabled=True, url="https://x.modal.run")
    photos = []
    for i in range(10):
        f = tmp_path / f"r{i}.rw2"
        f.write_bytes(b"x")
        photos.append(str(f))
    ok = set(photos[:3])
    monkeypatch.setattr(ce, "encode_jpeg_preview", lambda p, px=None: "AAAA" if p in ok else None)
    sent = []
    monkeypatch.setattr(ce, "_post_batch", lambda *a, **k: sent.append(1) or {"results": []})
    with pytest.raises(ce.CloudEngineFailed) as e:
        ce.grade_folder(photos)
    msg = str(e.value)
    assert "7 of 10" in msg and ".rw2" in msg
    assert sent == []                   # nothing uploaded, nothing billed


# ── Preview size: a size the user asks for must be the size that is sent ────
@pytest.mark.parametrize("raw,want", [
    ("640", 640), ("1024", 1024), ("1600", 1600),   # 1600 used to be silently cut to 1280
    ("5000", 2048),                                  # ceiling: keeps uploads small
    ("100", 256),                                    # floor: below this the graders see mush
    ("junk", 640), ("", 640),                        # default
])
def test_preview_size_is_honored_up_to_the_ceiling(monkeypatch, raw, want):
    monkeypatch.setenv("FIRSTCUT_CLOUD_ENGINE_PX", raw)
    assert cloud_engine._max_px() == want
