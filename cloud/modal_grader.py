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

APP_NAME = "firstcut-cloud-grader"
MODEL_VOLUME_NAME = "firstcut-model-weights"

app = modal.App(APP_NAME)
model_volume = modal.Volume.from_name(MODEL_VOLUME_NAME, create_if_missing=True)

image = (
    modal.Image.debian_slim(python_version="3.11")
    .apt_install("libgl1", "libglib2.0-0")
    .pip_install(
        "fastapi[standard]>=0.115.0",
        "pydantic>=2.7.0",
        "torch>=2.3.0",
        "torchvision>=0.18.0",
        "transformers>=4.45.0",
        "timm>=1.0.0",
        "pyiqa>=0.1.12",
        "onnxruntime-gpu>=1.19.0",
        "opencv-python-headless>=4.10.0",
        "Pillow>=10.4.0",
        "numpy>=1.26.0",
        "scikit-learn>=1.5.0",
        "scipy>=1.13.0",
        "lancedb>=0.14.0",
    )
    .add_local_dir("src", remote_path="/app/src")
    .add_local_dir("data", remote_path="/app/data")
)


@app.cls(
    image=image,
    gpu="L4",
    scaledown_window=120,
    timeout=300,
    volumes={"/app/models": model_volume},
    secrets=[modal.Secret.from_name("firstcut-engine", required=False)],
)
class CloudGrader:
    @modal.enter()
    def boot(self) -> None:
        import sys

        if "/app/src" not in sys.path:
            sys.path.insert(0, "/app/src")
        os.environ.setdefault("FIRSTCUT_LOCAL_LLM", "0")
        os.environ.setdefault("SIGLIP_TIER", "high")
        os.environ.setdefault("FIRSTCUT_DRAFT_DECODE", "1")
        # Ensure bundled/cached model weights live on the persistent volume.
        os.environ.setdefault("TORCH_HOME", "/app/models/weight_cache/torch")
        os.environ.setdefault("HF_HOME", "/app/models/weight_cache/hf")
        self._api_key = os.environ.get("FIRSTCUT_CLOUD_ENGINE_KEY", "").strip()

    def _authorize(self, auth_header: str) -> None:
        from fastapi import HTTPException

        if not self._api_key:
            return
        token = auth_header.removeprefix("Bearer ").strip()
        if token != self._api_key:
            raise HTTPException(status_code=401, detail="Invalid FirstCut cloud engine key")

    @modal.fastapi_endpoint(method="GET")
    def health(self) -> dict[str, Any]:
        return {"ok": True, "engine": "firstcut-modal-v2", "gpu": "L4"}

    @modal.fastapi_endpoint(method="POST")
    def grade_batch(self, payload: dict[str, Any], authorization: str = "") -> dict[str, Any]:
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

        gpu_ms = int((time.perf_counter() - t0) * 1000)
        out_items: list[dict[str, Any]] = []
        for row in result.get("gallery") or []:
            rpath = str(Path(row.get("path", "")).resolve())
            pid = id_by_path.get(rpath)
            if pid is None:
                continue
            out_items.append({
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
            "results": out_items,
            "usage": {
                "photos": len(out_items),
                "gpu_ms": gpu_ms,
                # 1 credit = 1 graded photo (standard meter for OpenRouter-style billing).
                "credits_used": len(out_items),
            },
        }
