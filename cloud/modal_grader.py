"""FirstCut Serverless GPU Grading Worker (Modal).

Runs the full FirstCut vision stack (SigLIP-2 + TOPIQ NR + NIMA + Master Judge)
on a serverless L4 GPU that scales to zero ($0/mo when idle). Laptop clients
upload EXIF-stripped 640px JPEGs (~50 KB each) and receive exact V2 scores,
breakdowns, and duplicate clusters without loading PyTorch or weights locally.

Deploy:
    pip install modal
    modal setup
    modal secret create firstcut-engine FIRSTCUT_CLOUD_ENGINE_KEY=<your-secret>
    modal deploy cloud/modal_grader.py

Client setup (on any laptop):
    set FIRSTCUT_CLOUD_ENGINE_URL=https://<your-modal-endpoint>.modal.run
    set FIRSTCUT_CLOUD_ENGINE_KEY=<your-secret>
"""
from __future__ import annotations

import base64
import os
import tempfile
import time
from pathlib import Path
from typing import Any

import modal
from fastapi import Header   # the key arrives in the Authorization HEADER; a bare str param would be read from the query string

APP_NAME = "firstcut-cloud-grader"
MODEL_VOLUME_NAME = "firstcut-model-weights"

app = modal.App(APP_NAME)
model_volume = modal.Volume.from_name(MODEL_VOLUME_NAME, create_if_missing=True)

image = (
    modal.Image.debian_slim(python_version="3.12")   # the app uses 3.12-only syntax
    .apt_install("libgl1", "libglib2.0-0")
    # Pinned to the versions the app is built and measured on. Unpinned installs
    # pulled transformers 5.x, whose get_image_features returns an object instead
    # of a tensor, and the encoder crashed (found 2026-12-14). Same versions also
    # means the same scores as the laptop's own grader.
    .pip_install(
        "fastapi[standard]>=0.115.0",
        "pydantic==2.13.3",
        "torch==2.5.1",
        "torchvision==0.20.1",
        "transformers==4.57.6",
        "tokenizers==0.22.2",
        "safetensors==0.7.0",
        "huggingface_hub==0.36.2",
        "accelerate==1.13.0",
        "timm==1.0.26",
        "pyiqa==0.1.15.post2",
        "onnxruntime-gpu==1.22.0",
        "numpy==2.4.3",
        "scipy==1.17.1",
        "scikit-learn==1.8.0",
        "scikit-image==0.26.0",
        "numba==0.65.1",
        "pandas==3.0.3",
        "pyarrow==24.0.0",
        "lancedb==0.30.2",
        "pylance==7.0.0",
        "duckdb==1.5.2",
        "pymoo==0.6.1.6",
        "opencv-python-headless==4.13.0.92",
        "Pillow==12.1.1",
        "einops==0.8.2",
        "ftfy==6.3.1",
        "regex",
        "sentencepiece==0.2.1",
        "open_clip_torch==3.3.0",
        "facexlib==0.3.0",
        "filterpy==1.4.5",
        "psutil==7.2.2",
    )
    .add_local_dir("src", remote_path="/app/src")
    .add_local_dir("data", remote_path="/app/data")
)


_WORKER_ENV = {
    # This IS the cloud engine: models must load here (the laptop client is what
    # runs cloud-only). See src/local_models.py.
    "FIRSTCUT_LOCAL_MODELS": "1",
    # Never park forever on a failing encoder (the laptop pipeline waits for RAM
    # to recover; a server must answer): bound the wait so the real error surfaces.
    "SIGLIP_PAUSE_MAX_WAIT_S": "5",
    "FIRSTCUT_LOCAL_LLM": "0",
    "SIGLIP_TIER": "high",
    "FIRSTCUT_DRAFT_DECODE": "1",
    "FIRSTCUT_NO_TORCH_COMPILE": "1",   # eager, like the laptop; compiling costs ~1 min per fresh process
    # Keep D-FINE and TOPIQ loaded between requests instead of reloading them in
    # throwaway subprocesses (a Windows-laptop guard). ~25 s of a 34 s warm grade.
    "FIRSTCUT_RESIDENT_MODELS": "1",
    # Model weights live on the persistent volume.
    "TORCH_HOME": "/app/models/weight_cache/torch",
    "HF_HUB_CACHE": "/app/models/weight_cache/hf",   # the app treats weight_cache/hf AS the hub cache
    "HF_HUB_OFFLINE": "1",                           # weights are on the volume; never reach for the network
}


def _apply_worker_env() -> None:
    import sys

    if "/app/src" not in sys.path:
        sys.path.insert(0, "/app/src")
    # The pipeline reads models/..., data/..., cache/... as paths relative to the
    # app folder. Without this the quality heads silently lost their weights.
    os.chdir("/app")
    for k, v in _WORKER_ENV.items():
        os.environ.setdefault(k, v)


def _warm_models() -> int:
    """Load the encoder, detector and quality models by grading one throwaway
    photo; return the milliseconds it took (-1 if it failed: the first real
    grade then loads them instead, as before)."""
    try:
        import numpy as np
        from PIL import Image
        import grade_pipeline_v2 as gp
        from siglip2_encoder import get_siglip2_encoder

        t0 = time.perf_counter()
        get_siglip2_encoder().encode_text(["a photograph"])
        with tempfile.TemporaryDirectory(prefix="fc_warm_") as tmpdir:
            rng = np.random.default_rng(0)
            Image.fromarray(rng.integers(0, 255, (480, 640, 3), dtype=np.uint8)).save(
                Path(tmpdir) / "warm.jpg", quality=85)
            gp.run_v2(tmpdir, force_rescan=True)
        ms = int((time.perf_counter() - t0) * 1000)
        print(f"[worker] models warm in {ms / 1000:.1f} s", flush=True)
        return ms
    except Exception as exc:
        print(f"[worker] warm-up failed ({exc}); the first grade will load the models", flush=True)
        return -1


@app.cls(
    image=image,
    gpu="L4",
    scaledown_window=300,          # stay warm between batches of one session
    timeout=900,                   # a cold first batch loads several GB of weights
    volumes={"/app/models": model_volume},
    secrets=[modal.Secret.from_name("firstcut-engine")],
)
class CloudGrader:
    @modal.enter()
    def boot(self) -> None:
        import sys

        if "/app/src" not in sys.path:
            sys.path.insert(0, "/app/src")
        _apply_worker_env()
        self._api_key = os.environ.get("FIRSTCUT_CLOUD_ENGINE_KEY", "").strip()
        # Load every model BEFORE this container takes a request. Modal routes
        # nothing to a container until enter() returns, so no grade ever lands
        # on a half-loaded one. Measured 2026-12-15: a second container that
        # Modal started during a cold request loaded its models on the next
        # real grade, which took 67 s instead of 25 s.
        self._warm_ms = _warm_models()

    def _authorize(self, auth_header: str) -> None:
        import hmac
        from fastapi import HTTPException

        if not self._api_key:
            # Fail closed. A worker with no key would let anyone who finds the URL
            # spend the owner's GPU credit.
            raise HTTPException(status_code=503, detail="This worker has no key configured (Modal secret firstcut-engine)")
        token = auth_header.removeprefix("Bearer ").strip()
        if not hmac.compare_digest(token.encode("utf-8"), self._api_key.encode("utf-8")):
            raise HTTPException(status_code=401, detail="Invalid FirstCut cloud engine key")

    @modal.fastapi_endpoint(method="GET")
    def health(self) -> dict[str, Any]:
        return {"ok": True, "engine": "firstcut-modal-v2", "gpu": "L4"}

    @modal.fastapi_endpoint(method="POST")
    def grade_batch(self, payload: dict[str, Any], authorization: str = Header(default="")) -> dict[str, Any]:
        """Grade a batch of base64-encoded EXIF-stripped JPEGs.

        Request JSON:
            {
              "preset": "Classic Street",
              "scan_mode": false,
              "deep_grade": false,
              "photos": [{"id": "0", "filename": "IMG_0001.jpg", "jpeg_b64": "..."}]
            }
        """
        from fastapi import HTTPException
        import grade_pipeline_v2 as gp

        self._authorize(authorization)
        photos = payload.get("photos") or []
        if not isinstance(photos, list) or not photos:
            raise HTTPException(status_code=400, detail="photos list is required")
        if len(photos) > 100:
            raise HTTPException(status_code=400, detail="max 100 photos per batch")

        preset = str(payload.get("preset") or "Classic Street")
        scan_mode = bool(payload.get("scan_mode", False))
        deep_grade = bool(payload.get("deep_grade", False))
        t0 = time.perf_counter()

        with tempfile.TemporaryDirectory(prefix="fc_batch_") as tmpdir:
            id_by_path: dict[str, str] = {}
            for idx, item in enumerate(photos):
                pid = str(item.get("id", idx))
                b64 = item.get("jpeg_b64") or ""
                try:
                    raw = base64.b64decode(b64)
                except Exception as exc:
                    raise HTTPException(status_code=400, detail=f"invalid base64 for photo {pid}") from exc
                out_path = Path(tmpdir) / f"{idx:04d}.jpg"
                out_path.write_bytes(raw)
                id_by_path[str(out_path.resolve())] = pid

            result = gp.run_v2(
                tmpdir,
                preset=preset,
                force_rescan=True,
                scan_mode=scan_mode,
                deep_grade=deep_grade,
            )

        import cloud_wire
        gpu_ms = int((time.perf_counter() - t0) * 1000)
        out_items: list[dict[str, Any]] = []
        for row in result.get("gallery") or []:
            rpath = str(Path(row.get("path", "")).resolve())
            pid = id_by_path.get(rpath)
            if pid is None:
                continue
            # The laptop stores this in LanceDB: text search, the Director and
            # Story need it, and it cannot be recomputed there without a model.
            emb = row.get("embedding")
            emb_b64 = None
            if emb is not None and len(emb) == cloud_wire.EMBED_DIM:
                emb_b64 = cloud_wire.pack_vec(emb)
            out_items.append({
                "emb_b64": emb_b64,
                "id": pid,
                "score": float(row.get("score", 0.0)),
                "grade": row.get("grade", gp.GRADE_MID),
                "breakdown": row.get("breakdown") or {},
                "critique": row.get("critique", ""),
                "reasoning_log": row.get("reasoning_log", ""),
                "is_verified": bool(row.get("is_verified", False)),
                "cluster_id": row.get("cluster_id", -1),
                "is_duplicate": bool(row.get("is_duplicate", False)),
                "face_signals": row.get("face_signals"),
                "_grader": "cloud-engine",
            })

        return {
            "ok": True,
            "encoder_source": _encoder_source(),
            "results": out_items,
            "usage": {
                "photos": len(out_items),
                "gpu_ms": gpu_ms,
                # 1 credit = 1 graded photo (standard meter for OpenRouter-style billing).
                "credits_used": len(out_items),
            },
        }

    @modal.fastapi_endpoint(method="POST")
    def warm(self, payload: dict[str, Any] | None = None, authorization: str = Header(default="")) -> dict[str, Any]:
        """Start a container (and with it, every model) ahead of the grade.

        The laptop calls this when photos are added, in the background, so the
        real grade finds a running container. The models load in boot(); by
        the time this runs they are ready. Key required: a stranger must not
        be able to start GPUs on the owner's account.
        """
        self._authorize(authorization)
        return {"ok": True, "warm_ms": self._warm_ms}

    @modal.fastapi_endpoint(method="POST")
    def embed_text(self, payload: dict[str, Any], authorization: str = Header(default="")) -> dict[str, Any]:
        """SigLIP-2 text vectors in the same space as the grade embeddings.

        Request: {"texts": ["rain at night", ...]}  (max 256, 500 chars each)
        """
        from fastapi import HTTPException
        import cloud_wire
        from siglip2_encoder import get_siglip2_encoder

        self._authorize(authorization)
        texts = payload.get("texts")
        if not isinstance(texts, list) or not texts or len(texts) > 256:
            raise HTTPException(status_code=400, detail="texts must be a list of 1-256 strings")
        texts = [str(t)[:500] for t in texts]
        vecs = get_siglip2_encoder().encode_text(texts)
        return {"encoder_source": _encoder_source(),
                "vectors": [cloud_wire.pack_vec(v) for v in vecs]}

    @modal.fastapi_endpoint(method="POST")
    def detect_faces(self, payload: dict[str, Any], authorization: str = Header(default="")) -> dict[str, Any]:
        """YuNet faces in one JPEG (the laptop sends ≤1024 px), in that JPEG's pixels.

        Request: {"jpeg_b64": "...", "conf": 0.7}
        """
        import io
        import numpy as np
        from PIL import Image
        from fastapi import HTTPException
        import face_signals

        self._authorize(authorization)
        try:
            img = Image.open(io.BytesIO(base64.b64decode(payload.get("jpeg_b64") or ""))).convert("RGB")
        except Exception as exc:
            raise HTTPException(status_code=400, detail="jpeg_b64 is not a readable JPEG") from exc
        if max(img.size) > 2048:
            raise HTTPException(status_code=400, detail="send at most 2048 px")
        conf = float(payload.get("conf", 0.70))
        bgr = np.asarray(img)[:, :, ::-1].copy()
        faces = face_signals.detect_faces(bgr, min(0.99, max(0.05, conf)))
        return {"faces": [
            {**f, "landmarks": {k: [float(v[0]), float(v[1])] for k, v in (f.get("landmarks") or {}).items()}}
            for f in faces]}


def _encoder_source() -> str:
    """The worker's vector-space tag; the laptop stores it with each embedding."""
    try:
        from siglip2_encoder import ENCODER_SOURCE
        return str(ENCODER_SOURCE or "")
    except Exception:
        return ""


@app.function(
    image=image,
    gpu="L4",
    timeout=900,
    volumes={"/app/models": model_volume},
)
def diagnose() -> str:
    """Run the SigLIP-2 encoder once on a generated image and return everything it prints.

    The grade pipeline retries a failing encoder subprocess forever and sends its
    output to a file, so a broken worker just looks slow. This shows the real error.
        modal run cloud/modal_grader.py::diag
    """
    import json
    import subprocess
    import sys
    import tempfile
    from PIL import Image

    out = []
    sh = lambda c: subprocess.run(c, shell=True, capture_output=True, text=True).stdout.strip()
    out.append("gpu: " + sh("nvidia-smi --query-gpu=name,driver_version,memory.total --format=csv,noheader"))
    out.append("volume /app/models: " + str(sorted(os.listdir("/app/models"))))
    hf = "/app/models/siglip2_hf_fp16"
    out.append("siglip dir: " + (str(sorted(os.listdir(hf))) if os.path.isdir(hf) else "MISSING"))
    d = tempfile.mkdtemp()
    img = os.path.join(d, "a.jpg")
    Image.new("RGB", (640, 480), (90, 120, 150)).save(img)
    inp = os.path.join(d, "in.json")
    json.dump([img], open(inp, "w"))
    env = dict(os.environ, SIGLIP_TIER="high", FIRSTCUT_LOCAL_MODELS="1", PYTHONIOENCODING="utf-8")
    r = subprocess.run(
        [sys.executable, "/app/src/encode_worker.py", "images", inp, os.path.join(d, "out.npy")],
        capture_output=True, text=True, cwd="/app", env=env,
    )
    out.append(f"encode_worker rc={r.returncode}")
    out.append("--- stdout ---" + chr(10) + r.stdout[-2500:])
    out.append("--- stderr ---" + chr(10) + r.stderr[-5000:])
    return chr(10).join(out)


@app.local_entrypoint()
def diag():
    print(diagnose.remote())


@app.function(
    image=image,
    gpu="L4",
    timeout=900,
    volumes={"/app/models": model_volume},
)
def diagnose_pipeline(jpegs: list, runs: int = 2, resident: bool = True) -> str:
    """Run the real grade pipeline on the given JPEG previews; return timing, any
    traceback, and the encoder subprocess log (crash.log, minus RAM chatter).
        modal run cloud/modal_grader.py::diag_pipeline --n 4
    """
    import tempfile
    import time
    import traceback

    _apply_worker_env()
    os.environ["FIRSTCUT_RESIDENT_MODELS"] = "1" if resident else "0"
    import json as _json
    import grade_pipeline_v2 as gp

    import sys
    import threading

    d = tempfile.mkdtemp(prefix="fc_diag_")
    for i, b in enumerate(jpegs):
        Path(d, f"{i:04d}.jpg").write_bytes(b)
    lines = []
    # Timestamp every line written to stdout/stderr, subprocesses included (they
    # inherit the file descriptors), so the per-stage cost is visible.
    stamped: list = []
    rfd, wfd = os.pipe()
    saved = (os.dup(1), os.dup(2))
    sys.stdout.flush(); sys.stderr.flush()
    os.dup2(wfd, 1); os.dup2(wfd, 2)
    t_base = [time.perf_counter()]

    def _reader():
        with os.fdopen(rfd, "r", errors="replace") as fh:
            for ln in fh:
                stamped.append(f"{time.perf_counter() - t_base[0]:7.2f}  {ln.rstrip()}")
    th = threading.Thread(target=_reader, daemon=True); th.start()
    try:
        for k in range(runs):               # run 2+ shows the WARM per-request cost
            print(f"=== RUN {k + 1} start", flush=True)
            t0 = time.perf_counter()
            t_base[0] = t0
            try:
                r = gp.run_v2(d, force_rescan=True)
                lines.append(f"RUN {k + 1}: run_v2 OK in {time.perf_counter() - t0:.1f}s, graded {len(r.get('gallery') or [])}")
                lines.append("SCORES " + _json.dumps({Path(g["path"]).name: [round(float(g.get("score", 0)), 6), g.get("grade")]
                                                      for g in (r.get("gallery") or [])}, ensure_ascii=True))
            except BaseException:
                lines.append(f"RUN {k + 1}: run_v2 FAILED after {time.perf_counter() - t0:.1f}s")
                lines.append(traceback.format_exc()[-3000:])
                break
            print(f"=== RUN {k + 1} end", flush=True)
    finally:
        sys.stdout.flush(); sys.stderr.flush()
        os.dup2(saved[0], 1); os.dup2(saved[1], 2)
        os.close(wfd)
        th.join(timeout=10)
    lines.append("--- timestamped log (seconds from run start) ---")
    lines.extend(x for x in stamped if "[ram]" not in x)
    try:
        listing = sorted((f.name, f.stat().st_size) for f in Path("/app/cache").iterdir())
        lines.append("--- /app/cache after the runs ---")
        lines.extend(f"{n}  {sz:,} bytes" for n, sz in listing)
    except OSError as exc:
        lines.append(f"(no /app/cache: {exc})")
    try:
        log = open("/app/crash.log", encoding="utf-8", errors="replace").read().splitlines()
        keep = [x for x in log if not x.startswith("[ram]")]
        lines.append("--- crash.log (last 60, no [ram]) ---")
        lines.extend(keep[-60:])
    except OSError as exc:
        lines.append(f"(no crash.log: {exc})")
    return chr(10).join(lines)


@app.local_entrypoint()
def diag_pipeline(n: int = 4, runs: int = 2):
    import sys

    sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))
    import cloud_engine
    import master_judge

    paths = [r["path"] for r in master_judge.collect_rows() if os.path.isfile(r["path"])][:n]
    blobs = [base64.b64decode(cloud_engine.encode_jpeg_preview(p)) for p in paths]
    print(diagnose_pipeline.remote(blobs, runs))
