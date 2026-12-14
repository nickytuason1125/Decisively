"""Cloud-only: no AI model may load on this computer unless explicitly allowed."""
from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

import local_models  # noqa: E402
import cloud_engine  # noqa: E402


@pytest.fixture
def cloud_only(monkeypatch, tmp_path):
    monkeypatch.setenv("FIRSTCUT_LOCAL_MODELS", "0")
    monkeypatch.delenv("FIRSTCUT_CLOUD_ENGINE_URL", raising=False)
    monkeypatch.setattr(cloud_engine, "CONFIG_PATH", tmp_path / "cloud_engine.json")
    monkeypatch.setattr(cloud_engine, "USAGE_PATH", tmp_path / "u.jsonl")
    cloud_engine._drop_cache()
    return cloud_engine


def test_default_is_cloud_only(cloud_only):
    assert local_models.allowed() is False
    with pytest.raises(local_models.LocalModelsDisabled):
        local_models.require("SigLIP-2")


def test_env_allows(monkeypatch, cloud_only):
    monkeypatch.setenv("FIRSTCUT_LOCAL_MODELS", "1")
    assert local_models.allowed() is True
    local_models.require("SigLIP-2")          # no raise


def test_saved_setting_allows(cloud_only, monkeypatch):
    monkeypatch.delenv("FIRSTCUT_LOCAL_MODELS")
    cloud_only.save_config(allow_local=True)
    assert local_models.allowed() is True
    cloud_only.save_config(allow_local=False)
    assert local_models.allowed() is False


def test_reason_says_what_to_do(cloud_only):
    assert "cloud" in local_models.unavailable_reason().lower()
    cloud_only.save_config(enabled=True, url="https://x.modal.run", monthly_cap_photos=1)
    cloud_only.record_usage(1)
    assert "limit" in local_models.unavailable_reason().lower()


@pytest.mark.parametrize("modpath,fn", [
    ("fast_niche_detector", "_load_model"),
    ("dfine_detector", "_load"),
    ("model_loader", "get_siglip2_encoder"),
])
def test_loaders_refuse(cloud_only, modpath, fn):
    mod = __import__(modpath)
    with pytest.raises(local_models.LocalModelsDisabled):
        getattr(mod, fn)()


def test_siglip_singleton_refuses(cloud_only):
    import siglip2_encoder
    if hasattr(siglip2_encoder.get_siglip2_encoder, "_instance"):
        del siglip2_encoder.get_siglip2_encoder._instance
    with pytest.raises(local_models.LocalModelsDisabled):
        siglip2_encoder.get_siglip2_encoder()


def test_run_v2_never_falls_back_to_local(cloud_only, tmp_path):
    import grade_pipeline_v2 as g
    (tmp_path / "a.jpg").write_bytes(b"x")
    with pytest.raises(local_models.LocalModelsDisabled) as e:
        g.run_v2(str(tmp_path))
    assert "cloud" in str(e.value).lower()


def test_run_v2_cloud_failure_does_not_fall_back(cloud_only, tmp_path, monkeypatch):
    import grade_pipeline_v2 as g
    cloud_only.save_config(enabled=True, url="https://x.modal.run")
    (tmp_path / "a.jpg").write_bytes(b"x")
    def boom(*a, **k): raise cloud_engine.CloudEngineFailed("down")
    monkeypatch.setattr(cloud_engine, "grade_folder", boom)
    with pytest.raises(local_models.LocalModelsDisabled):
        g.run_v2(str(tmp_path))


def test_unreadable_photos_message_is_not_blamed_on_the_connection(cloud_only, tmp_path, monkeypatch):
    """A folder the client cannot decode is not an unreachable engine: the user must
    be told what is wrong, not sent off to re-check the URL and key."""
    import grade_pipeline_v2 as g
    cloud_only.save_config(enabled=True, url="https://x.modal.run")
    (tmp_path / "a.jpg").write_bytes(b"x")
    def boom(*a, **k): raise cloud_engine.UnreadablePhotos("Could not read 7 of 10 photos (.rw2: 7)")
    monkeypatch.setattr(cloud_engine, "grade_folder", boom)
    with pytest.raises(local_models.LocalModelsDisabled) as e:
        g.run_v2(str(tmp_path))
    msg = str(e.value)
    assert "7 of 10" in msg
    assert "could not be reached" not in msg and "URL and key" not in msg
