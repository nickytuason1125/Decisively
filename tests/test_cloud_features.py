"""Cloud-only side features (2026-12-14).

Grading already ran on the Modal worker, but four features still loaded a model
on the laptop: Creative Director text search (SigLIP-2 text tower), the
Director's brief ranking (OpenAI CLIP), the Close-Ups face panel (YuNet) and the
encoder pre-load endpoint. And cloud-graded photos never got an embedding stored
here, so text search found nothing among them. These pin the cloud versions.
"""
from __future__ import annotations

import sys
import types
from pathlib import Path

import numpy as np
import pytest

_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(_ROOT / "src"))
sys.path.insert(0, str(_ROOT))

import cloud_engine  # noqa: E402
import cloud_wire  # noqa: E402
import local_models  # noqa: E402

GRADE_URL = "https://u--firstcut-cloud-grader-cloudgrader-grade-batch.us-east.modal.run"
CLOUD_TAG = "hf-high-ViT-gopt-16-SigLIP2-384"


def _unit(seed: int, dim: int = 1536) -> np.ndarray:
    v = np.random.default_rng(seed).standard_normal(dim).astype(np.float32)
    return v / np.linalg.norm(v)


@pytest.fixture
def cloud_only(monkeypatch, tmp_path):
    """Cloud engine on, local models NOT allowed: the shipped configuration."""
    monkeypatch.setenv("FIRSTCUT_CLOUD_ENGINE_URL", GRADE_URL)
    monkeypatch.setenv("FIRSTCUT_CLOUD_ENGINE_KEY", "k-test")
    monkeypatch.setenv("FIRSTCUT_LOCAL_MODELS", "0")
    monkeypatch.setattr(cloud_engine, "CONFIG_PATH", tmp_path / "cloud_engine.json")
    monkeypatch.setattr(cloud_engine, "USAGE_PATH", tmp_path / "usage.jsonl")
    monkeypatch.setattr(cloud_engine, "CKPT_PATH", tmp_path / "ckpt.json")
    cloud_engine._drop_cache()
    return monkeypatch


@pytest.fixture
def nothing_on(monkeypatch, tmp_path):
    """Cloud off AND local models off: nothing may load, nothing may be sent."""
    monkeypatch.delenv("FIRSTCUT_CLOUD_ENGINE_URL", raising=False)
    monkeypatch.setenv("FIRSTCUT_LOCAL_MODELS", "0")
    monkeypatch.setattr(cloud_engine, "CONFIG_PATH", tmp_path / "none.json")
    cloud_engine._drop_cache()
    monkeypatch.setattr(cloud_engine, "_post_batch",
                        lambda *a, **k: pytest.fail("nothing may be sent with the cloud off"))
    return monkeypatch


# ── Wire format (shared by worker and client) ────────────────────────────────

def test_vectors_round_trip_exactly():
    v = _unit(1)
    assert np.array_equal(cloud_wire.unpack_vec(cloud_wire.pack_vec(v)), v)


def test_a_wrong_length_vector_is_rejected():
    with pytest.raises(ValueError):
        cloud_wire.unpack_vec(cloud_wire.pack_vec(_unit(1, dim=1152)), dim=1536)


def test_endpoints_follow_modal_per_function_hosts():
    assert cloud_engine.feature_endpoint(GRADE_URL, "embed_text") == GRADE_URL.replace("grade-batch", "embed-text")
    assert cloud_engine.feature_endpoint(GRADE_URL, "detect_faces") == GRADE_URL.replace("grade-batch", "detect-faces")
    assert cloud_engine.feature_endpoint("https://x.example", "embed_text") == "https://x.example/embed_text"
    assert cloud_engine.feature_endpoint("https://x.example/grade_batch", "detect_faces") == "https://x.example/detect_faces"


# ── Embeddings come back with the grades and are stored here ─────────────────

def _jpg(path: Path) -> str:
    from PIL import Image
    Image.new("RGB", (800, 600), (90, 60, 30)).save(path, "JPEG")
    return str(path)


def test_cloud_grades_bring_their_embeddings_home(cloud_only, tmp_path):
    paths = [_jpg(tmp_path / f"p{i}.jpg") for i in range(3)]

    def fake_post(endpoint, payload, **_k):
        return {"ok": True, "encoder_source": CLOUD_TAG, "results": [
            {"id": ph["id"], "score": 0.5, "grade": "Mid ⚠️", "breakdown": {"personal": 0.4},
             "emb_b64": cloud_wire.pack_vec(_unit(int(ph["id"])))}
            for ph in payload["photos"]]}

    cloud_only.setattr(cloud_engine, "_post_batch", fake_post)
    res = cloud_engine.grade_folder(paths)
    assert res["_encoder_source"] == CLOUD_TAG
    assert set(res["_embeddings"]) == set(paths)
    assert np.allclose(res["_embeddings"][paths[2]], _unit(2))
    assert all("emb_b64" not in g and "embedding" not in g for g in res["gallery"])

    written = []
    fake_ls = types.SimpleNamespace(upsert_batch=lambda recs: written.extend(recs),
                                    compact_after_write=lambda: None, close_table=lambda: None)
    cloud_only.setitem(sys.modules, "lance_store", fake_ls)
    assert cloud_engine.persist_embeddings(res) == 3
    assert "_embeddings" not in res                      # handed off, not kept in RAM
    rec = next(r for r in written if r["path"] == paths[1])
    assert rec["encoder_source"] == CLOUD_TAG
    assert len(rec["embedding"]) == 1536 and rec["grade"] == "Mid ⚠️"


def test_old_worker_without_embeddings_still_grades(cloud_only, tmp_path):
    paths = [_jpg(tmp_path / "a.jpg")]
    cloud_only.setattr(cloud_engine, "_post_batch", lambda ep, payload, **_k: {"results": [
        {"id": payload["photos"][0]["id"], "score": 0.7, "grade": "Strong ✅"}]})
    res = cloud_engine.grade_folder(paths)
    assert res["total"] == 1 and res["_embeddings"] == {}
    assert cloud_engine.persist_embeddings(res) == 0


# ── Text embedding ───────────────────────────────────────────────────────────

def test_embed_texts_goes_to_the_worker(cloud_only):
    seen = {}

    def fake_post(endpoint, payload, **_k):
        seen["endpoint"], seen["texts"] = endpoint, payload["texts"]
        return {"encoder_source": CLOUD_TAG,
                "vectors": [cloud_wire.pack_vec(_unit(i)) for i in range(len(payload["texts"]))]}

    cloud_only.setattr(cloud_engine, "_post_batch", fake_post)
    out = cloud_engine.embed_texts(["rain at night", "a lone cyclist"])
    assert seen["endpoint"].endswith("embed-text.us-east.modal.run")
    assert seen["texts"] == ["rain at night", "a lone cyclist"]
    assert out.shape == (2, 1536) and out.dtype == np.float32


def test_creative_director_search_never_loads_a_local_encoder(cloud_only):
    import creative_director as cd
    import siglip2_encoder
    cloud_only.setattr(siglip2_encoder, "SigLIP2Encoder",
                       lambda *a, **k: pytest.fail("loaded a local encoder"))
    cloud_only.setattr(cd, "_text_enc_cpu", None)
    cloud_only.setattr(cloud_engine, "embed_texts",
                       lambda texts: np.stack([_unit(7)] * len(texts)))
    assert np.allclose(cd.embed_text_query("market at dusk"), _unit(7))
    assert cd._embed_texts(["a", "b"]).shape == (2, 1536)


def test_text_search_with_nothing_on_says_why(nothing_on):
    import creative_director as cd
    import siglip2_encoder
    nothing_on.setattr(siglip2_encoder, "SigLIP2Encoder",
                       lambda *a, **k: pytest.fail("loaded a local encoder"))
    nothing_on.setattr(cd, "_text_enc_cpu", None)
    with pytest.raises(local_models.LocalModelsDisabled):
        cd.embed_text_query("anything")


# ── Director brief ranking ───────────────────────────────────────────────────

def test_director_ranks_by_the_brief_on_the_cloud(cloud_only):
    import server_impl  # noqa: F401  (mounts the routers)
    from routers import sequence
    import lance_store
    cloud_only.setattr(sequence, "_CLIPTextSearch",
                       lambda *a, **k: pytest.fail("loaded CLIP locally"))
    brief = _unit(1)
    near, far = brief.copy(), -brief
    cloud_only.setattr(cloud_engine, "embed_texts", lambda texts: brief[None, :])
    cloud_only.setattr(lance_store, "query_embeddings_for_paths_bulk",
                       lambda paths, same_model_ok=False: {"far.jpg": far, "near.jpg": near})
    data = [("far.jpg", {}), ("unknown.jpg", {}), ("near.jpg", {})]
    assert [p for p, _ in sequence._clip_rank_by_brief(data, "rain")] == ["near.jpg", "far.jpg", "unknown.jpg"]


def test_director_keeps_order_when_nothing_is_on(nothing_on):
    import server_impl  # noqa: F401
    from routers import sequence
    nothing_on.setattr(sequence, "_CLIPTextSearch",
                       lambda *a, **k: pytest.fail("loaded CLIP locally"))
    data = [("b.jpg", {}), ("a.jpg", {})]
    assert sequence._clip_rank_by_brief(data, "rain") == data


def test_same_model_tags_match_across_loaders():
    import lance_store
    assert lance_store.same_model("hf-onnx-high-ViT-gopt-16-SigLIP2-384", CLOUD_TAG)
    assert not lance_store.same_model("hf-onnx-low-ViT-B-16-SigLIP2-256", CLOUD_TAG)
    assert not lance_store.same_model("", CLOUD_TAG)


# ── Faces ────────────────────────────────────────────────────────────────────

def test_face_boxes_from_the_worker_map_back_to_the_full_frame(cloud_only):
    bgr = np.zeros((1024, 2048, 3), np.uint8)            # sent at 1024x512
    sent = {}

    def fake_post(endpoint, payload, **_k):
        sent["endpoint"] = endpoint
        from PIL import Image
        import base64, io
        sent["size"] = Image.open(io.BytesIO(base64.b64decode(payload["jpeg_b64"]))).size
        return {"faces": [{"box": [100.0, 50.0, 40.0, 40.0], "norm": [0.09766, 0.09766, 0.03906, 0.07813],
                           "confidence": 0.9, "area_frac": 0.00305,
                           "landmarks": {"nose": [120.0, 70.0]}}]}

    cloud_only.setattr(cloud_engine, "_post_batch", fake_post)
    faces = cloud_engine.detect_faces(bgr)
    assert sent["endpoint"].endswith("detect-faces.us-east.modal.run")
    assert sent["size"] == (1024, 512)
    assert faces[0]["box"] == [200.0, 100.0, 80.0, 80.0]
    assert faces[0]["landmarks"]["nose"] == (240.0, 140.0)
    assert faces[0]["norm"] == [0.09766, 0.09766, 0.03906, 0.07813]


def test_face_panel_uses_the_cloud_once_and_no_local_model(cloud_only, tmp_path):
    import face_signals
    from PIL import Image
    p = tmp_path / "f.jpg"
    Image.new("RGB", (900, 600), (120, 120, 120)).save(p, "JPEG")
    cloud_only.setattr(face_signals, "_MODEL", str(tmp_path / "no_yunet.onnx"))
    cloud_only.setattr(face_signals, "_get_detector",
                       lambda *a: pytest.fail("loaded YuNet locally"))
    calls = []

    def fake_detect(bgr, conf=0.7):
        calls.append(bgr.shape)
        return [{"box": [300.0, 200.0, 150.0, 150.0], "norm": [0.333, 0.333, 0.167, 0.25],
                 "confidence": 0.95, "area_frac": 0.0417, "landmarks": {}}]

    cloud_only.setattr(cloud_engine, "detect_faces", fake_detect)
    assert face_signals.available()
    out = face_signals.faces_for_ui(str(p))
    assert out["available"] and out["faces_detected"] == 1 and out["faces"][0]["crop"]
    assert len(calls) == 1


def test_faces_with_nothing_on_report_unavailable(nothing_on, tmp_path):
    import face_signals
    nothing_on.setattr(face_signals, "_get_detector",
                       lambda *a: pytest.fail("loaded YuNet locally"))
    assert face_signals.available() is False
    assert face_signals.detect_faces(np.zeros((400, 400, 3), np.uint8)) == []


# ── Wake on photo load ───────────────────────────────────────────────────────
# A cold worker costs 30-60 s. Picking a folder is the signal a grade is coming,
# so the worker starts loading then, in the background.

def test_wake_starts_the_worker_once_per_window(cloud_only):
    sent = []
    cloud_only.setattr(cloud_engine, "_post_batch",
                       lambda ep, payload, **k: sent.append(ep) or {"ok": True})
    cloud_only.setattr(cloud_engine, "_last_wake", 0.0)
    t = cloud_engine.wake()
    assert t is not None
    t.join(5)
    assert cloud_engine.wake() is None            # inside the window: no second container
    assert sent == [GRADE_URL.replace("grade-batch", "warm")]


def test_wake_never_blocks_or_raises_when_the_worker_fails(cloud_only):
    def boom(*a, **k):
        raise cloud_engine.CloudEngineFailed("down")
    cloud_only.setattr(cloud_engine, "_post_batch", boom)
    cloud_only.setattr(cloud_engine, "_last_wake", 0.0)
    cloud_engine.wake().join(5)                   # logged, not raised


def test_wake_does_nothing_with_the_cloud_off(nothing_on):
    assert cloud_engine.wake() is None


def test_opening_a_folder_wakes_the_worker(cloud_only, tmp_path):
    import asyncio
    import server_impl  # noqa: F401
    from routers import library
    _jpg(tmp_path / "a.jpg")
    woke = []
    cloud_only.setattr(server_impl, "_sidecar_warm_on_browse", lambda: None)  # no local LLM in tests
    cloud_only.setattr(cloud_engine, "wake", lambda: woke.append(1))
    out = asyncio.run(library.list_folder({"folder_path": str(tmp_path)}))
    assert woke == [1]
    assert out is not None


# ── Encoder pre-load ─────────────────────────────────────────────────────────

@pytest.mark.parametrize("mode", ["cloud_only", "nothing_on"])
def test_encoder_warm_endpoint_never_loads_locally(mode, request):
    mp = request.getfixturevalue(mode)
    import asyncio
    import server_impl  # noqa: F401
    from routers import library
    import siglip2_encoder
    mp.setattr(siglip2_encoder, "warm_start", lambda: pytest.fail("warmed a local encoder"))
    out = asyncio.run(library.warm_encoder())
    assert out["warmed"] is False
