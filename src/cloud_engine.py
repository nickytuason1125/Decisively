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
from collections import Counter
import io
import itertools
import json
import os
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any, Callable, Optional

from PIL import Image, ImageOps

from app_paths import cache_dir as _cache_dir


class CloudEngineFailed(RuntimeError):
    """Remote GPU engine failed; caller may fall back to local grading."""


class UnreadablePhotos(CloudEngineFailed):
    """Most of the folder could not be decoded on THIS computer. Not a connection
    problem, so the message must not send the user off to re-check the URL and key."""
    explains_itself = True


class CloudEngineFatal(CloudEngineFailed):
    """Retrying or splitting cannot help (bad key, wrong URL, worker refuses).
    The run stops at once with the worker's own reason."""


CONFIG_PATH = _cache_dir() / "cloud_engine.json"
USAGE_PATH = _cache_dir() / "cloud_engine_usage.jsonl"
_cfg_cache: tuple = (0.0, None)


def _drop_cache() -> None:
    global _cfg_cache
    _cfg_cache = (0.0, None)


def _file_config() -> dict:
    """cache/cloud_engine.json, re-read at most every 2 s (enabled() is hot)."""
    global _cfg_cache
    now = time.monotonic()
    t, data = _cfg_cache
    if data is not None and now - t < 2.0:
        return dict(data)
    try:
        data = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
        data = data if isinstance(data, dict) else {}
    except Exception:
        data = {}
    _cfg_cache = (now, data)
    return dict(data)


def _url() -> str:
    env = os.environ.get("FIRSTCUT_CLOUD_ENGINE_URL", "").strip()
    if env:                                   # environment always wins
        return env.rstrip("/")
    f = _file_config()
    return str(f.get("url") or "").strip().rstrip("/") if f.get("enabled") else ""


def _api_key() -> str:
    env = os.environ.get("FIRSTCUT_CLOUD_ENGINE_KEY", "").strip()
    if env:
        return env
    import cloud_llm
    return cloud_llm._unseal(_file_config().get("api_key_sealed")).strip()


def save_config(*, enabled: Optional[bool] = None, url: Optional[str] = None,
                api_key: Optional[str] = None,
                monthly_cap_photos: Optional[int] = None,
                allow_local: Optional[bool] = None) -> dict:
    """Persist Settings. None = leave as is; "" for url/api_key clears it."""
    import cloud_llm
    f = _file_config()
    if enabled is not None:
        f["enabled"] = bool(enabled)
    if url is not None:
        f["url"] = url.strip().rstrip("/")
    if api_key is not None:
        k = api_key.strip()
        if k:
            f["api_key_sealed"] = cloud_llm._seal(k)
        else:
            f.pop("api_key_sealed", None)
    if allow_local is not None:
        f["allow_local"] = bool(allow_local)
    if monthly_cap_photos is not None:
        f["monthly_cap_photos"] = max(0, int(monthly_cap_photos))
    CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
    tmp = CONFIG_PATH.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(f, indent=2), encoding="utf-8")
    tmp.replace(CONFIG_PATH)
    _drop_cache()
    return public_status()


def _month_start() -> float:
    lt = time.localtime()
    return time.mktime((lt.tm_year, lt.tm_mon, 1, 0, 0, 0, 0, 0, -1))


def record_usage(n: int) -> None:
    """Append `n` photos graded on the engine (best-effort)."""
    try:
        USAGE_PATH.parent.mkdir(parents=True, exist_ok=True)
        with USAGE_PATH.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps({"t": time.time(), "n": int(n)}) + chr(10))
    except Exception:
        pass


def month_photos() -> int:
    since, total = _month_start(), 0
    try:
        for line in USAGE_PATH.read_text(encoding="utf-8").splitlines():
            try:
                d = json.loads(line)
                if float(d["t"]) >= since:
                    total += int(d["n"])
            except Exception:
                continue
    except OSError:
        pass
    return total


def monthly_cap() -> int:
    try:
        return max(0, int(_file_config().get("monthly_cap_photos") or 0))
    except (TypeError, ValueError):
        return 0


def cap_reached() -> bool:
    cap = monthly_cap()
    return cap > 0 and month_photos() >= cap


def public_status() -> dict:
    f = _file_config()
    key = _api_key()
    return {
        "enabled": enabled(),
        "switch_on": bool(f.get("enabled")) or bool(os.environ.get("FIRSTCUT_CLOUD_ENGINE_URL", "").strip()),
        "url": str(f.get("url") or ""),
        "has_key": bool(key),
        "key_last4": key[-4:] if key else "",
        "monthly_cap_photos": monthly_cap(),
        "month_photos": month_photos(),
        "cap_reached": cap_reached(),
        "allow_local": bool(f.get("allow_local")),
    }


CKPT_PATH = _cache_dir() / "cloud_engine_ckpt.json"


def _ckpt_key(path: str) -> str:
    try:
        st = os.stat(path)
        return f"{path}|{st.st_mtime_ns}|{st.st_size}"
    except OSError:
        return path


def _ckpt_sig(preset, scan_mode, deep_grade, px) -> str:
    return f"{preset}|{int(bool(scan_mode))}|{int(bool(deep_grade))}|{px}"


def _ckpt_load(preset, scan_mode, deep_grade, px) -> dict:
    try:
        d = json.loads(CKPT_PATH.read_text(encoding="utf-8"))
        return d["items"] if d.get("sig") == _ckpt_sig(preset, scan_mode, deep_grade, px) else {}
    except Exception:
        return {}


def _ckpt_save(preset, scan_mode, deep_grade, px, new_items: dict) -> None:
    """Persist every finished batch, so a dropped connection loses one batch."""
    try:
        items = _ckpt_load(preset, scan_mode, deep_grade, px)
        items.update(new_items)
        tmp = CKPT_PATH.with_suffix(".tmp")
        tmp.write_text(json.dumps({"sig": _ckpt_sig(preset, scan_mode, deep_grade, px),
                                   "items": items}), encoding="utf-8")
        tmp.replace(CKPT_PATH)
    except Exception:
        pass


def _ckpt_clear() -> None:
    try:
        CKPT_PATH.unlink()
    except OSError:
        pass


def batch_endpoint(base: str) -> str:
    """Modal gives every function its own host (...-grade-batch.<region>.modal.run);
    a self-hosted server uses one host with a /grade_batch path."""
    base = base.rstrip("/")
    if base.endswith(("/grade_batch", "/grade-batch")) or "grade-batch" in base.split("/")[2:3][0]:
        return base
    return base + "/grade_batch"


def health_endpoint(base: str) -> str:
    base = base.rstrip("/")
    for tail in ("/grade_batch", "/grade-batch"):
        if base.endswith(tail):
            return base[: -len(tail)] + "/health"
    if "grade-batch" in base.split("/")[2:3][0]:
        return base.replace("grade-batch", "health")
    return base if base.endswith("/health") else base + "/health"


def feature_endpoint(base: str, name: str) -> str:
    """URL of another worker function (`embed_text`, `detect_faces`), derived from
    the grade URL the user saved: Modal's per-function host, or a path."""
    base = base.rstrip("/")
    host_part = name.replace("_", "-")
    for tail in ("/grade_batch", "/grade-batch"):
        if base.endswith(tail):
            return base[: -len(tail)] + "/" + name
    if "grade-batch" in base.split("/")[2:3][0]:
        return base.replace("grade-batch", host_part)
    return base + "/" + name


def test_connection() -> dict:
    """GET /health on the worker so a bad URL or key shows up in Settings."""
    base = _url()
    if not base:
        return {"ok": False, "error": "Turn the cloud engine on and add its URL first."}
    ep = health_endpoint(base)
    try:
        h = {"Authorization": f"Bearer {_api_key()}"} if _api_key() else {}
        with urllib.request.urlopen(urllib.request.Request(ep, headers=h), timeout=60) as r:
            return {"ok": 200 <= r.status < 300}
    except Exception as e:
        return {"ok": False, "error": redact(str(e))[:200]}


def _max_px() -> int:
    try:
        v = int(os.environ.get("FIRSTCUT_CLOUD_ENGINE_PX", "640") or 640)
        return max(256, min(2048, v))
    except ValueError:
        return 640


def _batch_size() -> int:
    """Photos per request. Each request carries ~25 s of fixed cost on the worker
    (measured: 24 photos 27 s, 100 photos 30 s warm), so use the worker's maximum."""
    try:
        v = int(os.environ.get("FIRSTCUT_CLOUD_ENGINE_BATCH", "100") or 100)
        return max(1, min(100, v))
    except ValueError:
        return 100


def _parallel() -> int:
    """Requests in flight at once; each may start its own GPU container."""
    try:
        v = int(os.environ.get("FIRSTCUT_CLOUD_ENGINE_PARALLEL", "3") or 3)
        return max(1, min(6, v))
    except ValueError:
        return 3


# Each request clusters duplicates only among ITS photos, so "cluster 0" of two
# requests are unrelated. Namespace them (time-seeded so a resumed run cannot clash
# with ids saved by an earlier one; stays below 2**53 for the UI).
_NS = itertools.count(int(time.time()))
_lock = threading.Lock()


def enabled() -> bool:
    """True when a remote GPU engine is configured, switched on, and under its cap."""
    return bool(_url()) and not cap_reached()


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
        import raw_support
        if os.path.splitext(path)[1].lower() in raw_support.RAW_EXTS:
            # PIL cannot open RW2/CR3/NEF. load_rgb is the decode the rest of the app uses
            # (cloud_llm.encode_image too): the camera's embedded preview first, a demosaic
            # only when there is none. It returns a verdict instead of raising, so an
            # unreadable RAW comes back as None rather than being swallowed as an error.
            img, _src = raw_support.load_rgb(path, "RGB")
            if img is None:
                return None
            img = ImageOps.exif_transpose(img)   # portrait shots are stored sideways + a tag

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


def _http_reason(e: "urllib.error.HTTPError") -> str:
    """The worker's own explanation (FastAPI sends {"detail": ...}), trimmed."""
    try:
        raw = e.read().decode("utf-8", "replace")
        try:
            d = json.loads(raw).get("detail", raw)
        except Exception:
            d = raw
        return " ".join(str(d).split())[:300]
    except Exception:
        return ""


def _post_batch(
    endpoint: str,
    payload: dict[str, Any],
    timeout: float = 240.0,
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
            reason = _http_reason(e)
            msg = redact(f"Cloud engine HTTP {e.code}" + (f": {reason}" if reason else ""))
            if e.code in (401, 403, 404):
                raise CloudEngineFatal(msg) from e
            raise CloudEngineFailed(msg) from e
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
            "_embeddings": {},
            "_encoder_source": "",
        }

    cb(0.05, f"Preparing {total} previews for cloud GPU…")
    limit = _max_px()
    encoded: list[tuple[int, str, str]] = []
    unreadable: list[str] = []
    with ThreadPoolExecutor(max_workers=4) as pool:
        futs = [(i, p, pool.submit(encode_jpeg_preview, p, limit)) for i, p in enumerate(image_paths)]
        for i, p, fut in futs:
            b64 = fut.result()
            if b64:
                encoded.append((i, p, b64))
            else:
                unreadable.append(p)

    if unreadable:
        kinds = ", ".join(f"{ext or 'no extension'}: {n}" for ext, n in sorted(
            Counter(os.path.splitext(p)[1].lower() for p in unreadable).items()))
        print(f"[cloud_engine] could not read {len(unreadable)} of {total} photos ({kinds}); "
              f"first: {os.path.basename(unreadable[0])}", flush=True)
        # A corrupt file here and there is dropped, like the local pipeline does. But a large
        # share unreadable is a systematic problem (a format the client cannot decode), and
        # a "successful" run that quietly graded a fraction of the folder is the worst outcome.
        if not encoded or len(unreadable) > max(1, int(0.2 * total)):
            raise UnreadablePhotos(
                f"Could not read {len(unreadable)} of {total} photos ({kinds}) — "
                "nothing was sent, so nothing was charged.")

    endpoint = batch_endpoint(_url())

    bsz = _batch_size()
    results_by_idx: dict[int, dict[str, Any]] = {}
    ckpt = _ckpt_load(preset, scan_mode, deep_grade, limit)
    for i, p, _ in encoded:
        hit = ckpt.get(_ckpt_key(p))
        if hit is not None:
            results_by_idx[i] = hit
    todo = [e for e in encoded if e[0] not in results_by_idx]
    resumed = len(encoded) - len(todo)
    if resumed:
        cb(0.12, f"Resuming — {resumed} photos already graded…")

    failed: list[int] = []
    done = resumed
    streak = {"n": 0}          # consecutive failed requests with no success between
    abort = threading.Event()  # set when the run is doomed: queued batches stop sending

    def _send(chunk: list) -> None:
        """Grade `chunk`; on failure split in halves so one bad photo or one
        oversized request costs only itself, never the whole run."""
        nonlocal done
        if abort.is_set():
            return
        payload = {
            "preset": preset,
            "scan_mode": scan_mode,
            "deep_grade": deep_grade,
            "photos": [
                {"id": str(i), "filename": Path(p).name, "jpeg_b64": b64}
                for i, p, b64 in chunk
            ],
        }
        try:
            data = _post_batch(endpoint, payload)
            with _lock:
                streak["n"] = 0
        except CloudEngineFatal:
            abort.set()
            raise
        except CloudEngineFailed as exc:
            with _lock:
                streak["n"] += 1
                n_fail = streak["n"]
            if n_fail >= 4:
                # Four requests in a row failed: the engine is down, not one
                # bad photo. Stop now; finished batches are already saved.
                abort.set()
                raise CloudEngineFatal(f"{exc} (stopped after {n_fail} failed requests in a row)") from exc
            if len(chunk) == 1:
                with _lock:
                    failed.append(chunk[0][0])
                return
            mid = len(chunk) // 2
            _send(chunk[:mid])
            _send(chunk[mid:])
            return
        ns = next(_NS) * 10_000        # this response's own cluster-id namespace
        by_idx = {i: p for i, p, _ in chunk}
        saved: dict[str, Any] = {}
        with _lock:
            got = 0
            for item in data.get("results") or []:
                try:
                    idx = int(item["id"])
                except (KeyError, TypeError, ValueError):
                    continue
                if idx not in by_idx:
                    continue
                cid = item.get("cluster_id", -1)
                if isinstance(cid, int) and cid >= 0:
                    item["cluster_id"] = ns + cid
                if data.get("encoder_source"):
                    item["_enc"] = str(data["encoder_source"])   # kept in the checkpoint too
                results_by_idx[idx] = item
                saved[_ckpt_key(by_idx[idx])] = item
                got += 1
            _ckpt_save(preset, scan_mode, deep_grade, limit, saved)
            record_usage(got)             # meter what the worker actually graded
            done += len(chunk)

    chunks = [todo[s0:s0 + bsz] for s0 in range(0, len(todo), bsz)]
    par = min(_parallel(), max(1, len(chunks)))
    if par <= 1:
        for c in chunks:
            cb(0.12 + 0.80 * (done / max(1, len(encoded))),
               f"Grading on cloud GPU ({done}/{len(encoded)})…")
            _send(c)
    elif chunks:
        cb(0.12, f"Grading on cloud GPU ({done}/{len(encoded)})…")
        pool = ThreadPoolExecutor(max_workers=par)
        futs = [pool.submit(_send, c) for c in chunks]
        try:
            for fut in as_completed(futs):
                fut.result()              # re-raises the first fatal error
                cb(0.12 + 0.80 * (done / max(1, len(encoded))),
                   f"Grading on cloud GPU ({done}/{len(encoded)})…")
        except BaseException:
            abort.set()
            for f in futs:
                f.cancel()
            raise
        finally:
            pool.shutdown(wait=True)

    if failed and (len(failed) > max(1, int(0.2 * len(encoded))) or len(failed) == len(todo)):
        raise CloudEngineFailed(
            f"Cloud engine failed for {len(failed)} of {len(encoded)} photos — "
            "photos already graded are saved, so running it again resumes.")

    gallery: list[dict[str, Any]] = []
    embeddings: dict[str, Any] = {}
    enc_tags: Counter = Counter()
    strong = mid = weak = 0
    for i, p, _ in encoded:
        item = results_by_idx.get(i)
        if not item:
            continue
        if item.get("emb_b64"):
            try:
                import cloud_wire
                embeddings[p] = cloud_wire.unpack_vec(item["emb_b64"])
                enc_tags[item.get("_enc") or ""] += 1
            except Exception as exc:
                print(f"[cloud_engine] bad embedding for {os.path.basename(p)}: {exc}", flush=True)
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
    _ckpt_clear()

    try:
        import plans
        plans.record("cloud", len(gallery))
    except Exception:
        pass

    _left_out = len(failed) + len(unreadable)
    cb(1.0, f"Graded {len(gallery)} photos on cloud GPU"
            + (f" ({_left_out} could not be graded)" if _left_out else ""))
    return {
        "gallery": gallery,
        "mogco_sequence": [],
        "strong": strong,
        "mid": mid,
        "weak": weak,
        "total": len(gallery),
        "skipped": len(failed) + len(unreadable),
        "unreadable": unreadable[:200],
        "pipeline": "v2+cloud-engine",
        # Image embeddings from the worker, for persist_embeddings(): text search,
        # the Director and Story read them from LanceDB on this computer.
        "_embeddings": embeddings,
        "_encoder_source": enc_tags.most_common(1)[0][0] if enc_tags else "",
    }


def persist_embeddings(result: dict[str, Any]) -> int:
    """Write the cloud grades' embeddings to LanceDB, tagged with the WORKER's encoder.

    Pops them from `result` (≈6 KB per photo is not worth carrying to the UI).
    Never raises: a failed write costs search coverage, not the grade.
    """
    embs = result.pop("_embeddings", None) or {}
    tag = str(result.pop("_encoder_source", "") or "")
    if not embs:
        return 0
    by_path = {g["path"]: g for g in result.get("gallery") or []}
    paths = [p for p in embs if p in by_path]
    try:
        from pipeline_stages import read_exif_timestamps
        stamps = dict(zip(paths, read_exif_timestamps(paths)))
    except Exception:
        stamps = {}
    try:
        import lance_store
        records = []
        for p in paths:
            g = by_path[p]
            bd = g.get("breakdown") or {}
            try:
                personal = float(bd.get("personal", 0.5))
            except (TypeError, ValueError):
                personal = 0.5
            records.append({
                "path": p,
                "embedding": embs[p].tolist(),
                "encoder_source": tag,
                "score": float(g.get("score", 0.0)),
                "personal_score": personal,
                "grade": g.get("grade", ""),
                "reasoning_log": g.get("reasoning_log", ""),
                "breakdown": bd,
                "exif_ts": float(stamps.get(p) or 0.0),
            })
        for s0 in range(0, len(records), 500):
            lance_store.upsert_batch(records[s0:s0 + 500])
        lance_store.compact_after_write()
        lance_store.close_table()
        return len(records)
    except Exception as exc:
        print(f"[cloud_engine] could not save cloud embeddings: {exc}", flush=True)
        return 0


# The worker stays up 300 s after its last request (scaledown_window), so one wake
# per 240 s keeps it warm through a session without starting extra containers.
_WAKE_EVERY_S = 240.0
_last_wake = 0.0


def wake() -> "Optional[threading.Thread]":
    """Start the worker loading its models in the background, so the grade that
    follows does not wait out a 30-60 s cold start. Called when photos come into
    the app. Never blocks and never raises; returns the thread, or None when the
    cloud is off or a wake went out within the last 240 s."""
    global _last_wake
    if not enabled():
        return None
    now = time.monotonic()
    with _lock:
        if _last_wake and now - _last_wake < _WAKE_EVERY_S:
            return None
        _last_wake = now

    def _go() -> None:
        try:
            t0 = time.monotonic()
            _post_batch(feature_endpoint(_url(), "warm"), {}, timeout=300.0, max_retries=1)
            print(f"[cloud_engine] worker warm ({time.monotonic() - t0:.0f} s)", flush=True)
        except Exception as exc:
            print(f"[cloud_engine] wake failed (the grade will start it instead): {exc}", flush=True)

    t = threading.Thread(target=_go, name="cloud-wake", daemon=True)
    t.start()
    return t


def _require_engine(what: str) -> str:
    if not enabled():
        import local_models
        raise local_models.LocalModelsDisabled(
            f"{what} runs on the cloud engine. {local_models.unavailable_reason()}")
    return _url()


def embed_texts(texts: list[str]) -> "Any":
    """SigLIP-2 text vectors from the worker, (N, 1536) float32, in the same space
    as the image embeddings it returns with grades."""
    import numpy as np
    import cloud_wire
    base = _require_engine("Text search")
    texts = [str(t) for t in texts]
    if not texts:
        return np.zeros((0, cloud_wire.EMBED_DIM), np.float32)
    data = _post_batch(feature_endpoint(base, "embed_text"), {"texts": texts}, timeout=180.0)
    vecs = data.get("vectors") or []
    if len(vecs) != len(texts):
        raise CloudEngineFailed(f"Cloud engine returned {len(vecs)} text vectors for {len(texts)} texts")
    return np.stack([cloud_wire.unpack_vec(v) for v in vecs])


_FACE_SEND_PX = 1024   # face_signals detects at 1024 px anyway


def detect_faces(bgr, conf: float = 0.70) -> list:
    """YuNet face boxes from the worker, in `bgr`'s own pixel coordinates.

    The frame is sent at ≤1024 px (EXIF-free JPEG); boxes and landmarks are
    scaled back. `norm` and `area_frac` are fractions, so they need no scaling.
    """
    import base64
    import numpy as np
    base = _require_engine("Face detection")
    h, w = bgr.shape[:2]
    img = Image.fromarray(np.ascontiguousarray(bgr[:, :, ::-1]))
    img.thumbnail((_FACE_SEND_PX, _FACE_SEND_PX), Image.LANCZOS)
    k = w / float(img.width)
    buf = io.BytesIO()
    img.save(buf, "JPEG", quality=88)
    data = _post_batch(feature_endpoint(base, "detect_faces"),
                       {"jpeg_b64": base64.b64encode(buf.getvalue()).decode("ascii"),
                        "conf": float(conf)}, timeout=180.0)
    out = []
    for f in data.get("faces") or []:
        f = dict(f)
        f["box"] = [float(v) * k for v in f.get("box", [0, 0, 0, 0])]
        f["landmarks"] = {name: (float(pt[0]) * k, float(pt[1]) * k)
                          for name, pt in (f.get("landmarks") or {}).items()}
        out.append(f)
    return out
