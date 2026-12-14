"""Thin laptop client for the FirstCut Serverless GPU Grading Worker.

When FIRSTCUT_CLOUD_ENGINE_URL is configured, grading runs SigLIP-2 + TOPIQ +
NIMA + Master Judge on a remote GPU (e.g. cloud/modal_grader.py) instead of
loading PyTorch/ONNX locally. Peak laptop RAM drops from ~3.8 GB to ~150-250 MB.

Privacy & reliability contract:
- Photos leave as EXIF-stripped 640px JPEGs (~45 KB each); RAW files never leave.
- API keys are never logged or included in exception messages.
- Transient 429/5xx/network errors retry with exponential backoff.
- On unrecoverable failure, raises CloudEngineFailed so grade_pipeline_v2 falls
  back cleanly to the local pipeline.
"""
from __future__ import annotations

import base64
import io
import json
import os
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Callable, Optional

from PIL import Image, ImageOps


class CloudEngineFailed(RuntimeError):
    """Remote GPU engine failed; caller may fall back to local grading."""


def _url() -> str:
    return os.environ.get("FIRSTCUT_CLOUD_ENGINE_URL", "").strip().rstrip("/")


def _api_key() -> str:
    return os.environ.get("FIRSTCUT_CLOUD_ENGINE_KEY", "").strip()


def _max_px() -> int:
    try:
        v = int(os.environ.get("FIRSTCUT_CLOUD_ENGINE_PX", "640") or 640)
        return max(256, min(1280, v))
    except ValueError:
        return 640


def _batch_size() -> int:
    try:
        v = int(os.environ.get("FIRSTCUT_CLOUD_ENGINE_BATCH", "24") or 24)
        return max(1, min(64, v))
    except ValueError:
        return 24


def enabled() -> bool:
    """True when a remote FirstCut GPU engine URL is configured."""
    return bool(_url())


def redact(text: str) -> str:
    """Scrub the engine key from error strings before logging."""
    key = _api_key()
    if key and key in text:
        return text.replace(key, "…redacted…")
    return text


def encode_jpeg_preview(path: str, max_px: Optional[int] = None) -> Optional[str]:
    """Read a JPEG/PNG/RAW file locally and return a base64 EXIF-stripped JPEG.

    Returns None for corrupt/unreadable files (matching local pipeline resilience).
    """
    limit = max_px or _max_px()
    try:
        img: Optional[Image.Image] = None
        try:
            import raw_support
            if raw_support.is_raw(path):
                img = raw_support.open_image(path, max_size=limit)
        except Exception:
            img = None

        if img is None:
            with Image.open(path) as im:
                if hasattr(im, "draft"):
                    try:
                        im.draft("RGB", (limit, limit))
                    except Exception:
                        pass
                im = ImageOps.exif_transpose(im)
                if im.mode != "RGB":
                    im = im.convert("RGB")
                im.thumbnail((limit, limit), Image.Resampling.LANCZOS)
                img = im.copy()
        else:
            if img.mode != "RGB":
                img = img.convert("RGB")
            img.thumbnail((limit, limit), Image.Resampling.LANCZOS)

        buf = io.BytesIO()
        # No exif= argument -> strips all EXIF/GPS metadata before upload.
        img.save(buf, format="JPEG", quality=82, optimize=True)
        return base64.b64encode(buf.getvalue()).decode("ascii")
    except Exception:
        return None


def _post_batch(
    endpoint: str,
    payload: dict[str, Any],
    timeout: float = 120.0,
    max_retries: int = 3,
) -> dict[str, Any]:
    body = json.dumps(payload).encode("utf-8")
    headers = {
        "Content-Type": "application/json",
        "Accept": "application/json",
    }
    key = _api_key()
    if key:
        headers["Authorization"] = f"Bearer {key}"

    last_err: Optional[Exception] = None
    for attempt in range(max_retries):
        req = urllib.request.Request(endpoint, data=body, headers=headers, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            if e.code in (429, 500, 502, 503, 504) and attempt + 1 < max_retries:
                delay = 1.5 * (2 ** attempt)
                try:  # honour the server's Retry-After (seconds), capped at 30 s
                    delay = max(delay, min(30.0, float(e.headers.get("Retry-After", 0))))
                except (TypeError, ValueError, AttributeError):
                    pass
                time.sleep(delay)
                last_err = e
                continue
            raise CloudEngineFailed(redact(f"Cloud engine HTTP {e.code}")) from e
        except Exception as e:
            if attempt + 1 < max_retries:
                time.sleep(1.5 * (2 ** attempt))
                last_err = e
                continue
            raise CloudEngineFailed(redact(f"Cloud engine request failed: {e}")) from e
    raise CloudEngineFailed(redact(f"Cloud engine failed after retries: {last_err}"))


def grade_folder(
    image_paths: list[str],
    *,
    preset: str = "Classic Street",
    scan_mode: bool = False,
    deep_grade: bool = False,
    progress: Optional[Callable[[float, str], None]] = None,
) -> dict[str, Any]:
    """Grade `image_paths` on the remote GPU worker and return a run_v2-compatible dict."""
    if not enabled():
        raise CloudEngineFailed("FIRSTCUT_CLOUD_ENGINE_URL is not configured")

    cb = progress or (lambda _f, _d: None)
    total = len(image_paths)
    if total == 0:
        return {
            "gallery": [],
            "mogco_sequence": [],
            "strong": 0,
            "mid": 0,
            "weak": 0,
            "total": 0,
            "pipeline": "v2+cloud-engine",
        }

    cb(0.05, f"Preparing {total} previews for cloud GPU…")
    limit = _max_px()
    encoded: list[tuple[int, str, str]] = []
    with ThreadPoolExecutor(max_workers=4) as pool:
        futs = [(i, p, pool.submit(encode_jpeg_preview, p, limit)) for i, p in enumerate(image_paths)]
        for i, p, fut in futs:
            b64 = fut.result()
            if b64:
                encoded.append((i, p, b64))

    if not encoded:
        raise CloudEngineFailed("No readable images to send to cloud engine")

    endpoint = _url()
    if not endpoint.endswith("/grade_batch") and not endpoint.endswith("/grade-batch"):
        endpoint = f"{endpoint}/grade_batch"

    bsz = _batch_size()
    results_by_idx: dict[int, dict[str, Any]] = {}
    done = 0
    for start in range(0, len(encoded), bsz):
        chunk = encoded[start:start + bsz]
        cb(
            0.12 + 0.80 * (done / max(1, len(encoded))),
            f"Grading on cloud GPU ({done}/{len(encoded)})…",
        )
        req_payload = {
            "preset": preset,
            "scan_mode": scan_mode,
            "deep_grade": deep_grade,
            "photos": [
                {"id": str(i), "filename": Path(p).name, "jpeg_b64": b64}
                for i, p, b64 in chunk
            ],
        }
        data = _post_batch(endpoint, req_payload)
        for item in data.get("results") or []:
            try:
                idx = int(item["id"])
            except (KeyError, TypeError, ValueError):
                continue
            results_by_idx[idx] = item
        done += len(chunk)

    gallery: list[dict[str, Any]] = []
    strong = mid = weak = 0
    for i, p, _ in encoded:
        item = results_by_idx.get(i)
        if not item:
            continue
        score = float(item.get("score", 0.0))
        grade = str(item.get("grade") or (
            "Strong ✅" if score >= 0.60 else "Mid ⚠️" if score >= 0.41 else "Weak ❌"
        ))
        if "Strong" in grade:
            strong += 1
        elif "Weak" in grade:
            weak += 1
        else:
            mid += 1
        gallery.append({
            "path": p,
            "score": score,
            "grade": grade,
            "breakdown": item.get("breakdown") or {},
            "critique": item.get("critique", ""),
            "reasoning_log": item.get("reasoning_log", ""),
            "is_verified": bool(item.get("is_verified", False)),
            "cluster_id": item.get("cluster_id", -1),
            "is_duplicate": bool(item.get("is_duplicate", False)),
            "face_signals": item.get("face_signals"),
            "stars": 0,
            "_grader": "cloud-engine",
        })

    if not gallery:
        raise CloudEngineFailed("Cloud engine returned no graded photos")

    try:
        import plans
        plans.record("cloud", len(gallery))
    except Exception:
        pass

    cb(1.0, f"Graded {len(gallery)} photos on cloud GPU")
    return {
        "gallery": gallery,
        "mogco_sequence": [],
        "strong": strong,
        "mid": mid,
        "weak": weak,
        "total": len(gallery),
        "pipeline": "v2+cloud-engine",
    }
