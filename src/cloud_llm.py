"""
cloud_llm.py — the opt-in, pay-per-use LLM: one OpenAI-compatible client.

Why this module exists
----------------------
Every LLM job in the app (Deep Grade, the Jury, critiques and annotations,
Story Mode's Art Director, RAG extraction, niche classification) ran on a local
model sized for a 6 GB laptop GPU. When the photographer turns this on, those
jobs go to a hosted model instead — Claude Haiku 5.5 through OpenRouter by default
— and are billed per token. No server is rented and nothing runs while idle.

It is OFF unless it has been switched on AND has a key. Off, nothing here
touches the network and every caller takes its local path exactly as before;
that is what keeps CLAUDE.md rule 5 ("offline") true by default.

Only the LLM jobs move. SigLIP, TOPIQ, D-FINE and YuNet stay local: they cost
0.26 s per RAW on the GPU and nothing in money, so sending them out would make
a cull slower and paid.

Contract for callers
--------------------
* ``enabled()`` is cheap and has no side effects — gate features on it.
* ``chat()`` returns the assistant text or None. None means "use your local
  fallback", never "raise": a network blip must degrade a feature, not break a
  grade.
* ``infer()`` answers the sidecar's /infer payload shape, so code written
  against sidecar_client works unchanged.
* ``LlamaCompat`` stands in for a llama_cpp.Llama for modules that build their
  own model object (jury_engine, vision_story_mode, vlm_niche_detector).

What leaves the machine: prompt text, and photos re-encoded as JPEGs at
FIRSTCUT_CLOUD_IMAGE_PX on the long edge. Never a RAW file, never EXIF (the
re-encode drops it), never the API key in a log line. OpenRouter is asked to
route only to hosts that do not keep or train on requests
(``provider.data_collection = "deny"``).

The key at rest
---------------
On Windows the key is stored encrypted with DPAPI (CryptProtectData), bound to
the signed-in Windows account: copying cache/cloud_llm.json to another machine
or account yields nothing usable. A plaintext key found in the file (written
before encryption existed) is sealed in place on first read. Elsewhere the file
is chmod 600. ``redact()`` scrubs key-shaped strings from anything that might
be logged, and a monthly spending cap (default $5) stops requests -- sending
every job back to the local models -- before a leaked key or a runaway loop
can drain the account.

Process model
-------------
Imported by the server AND the grade subprocess, so configuration is read from
the environment and a file, never passed in memory. No torch, no CUDA.
"""
from __future__ import annotations

import base64
from app_paths import cache_dir as _cache_dir, rel_cache_dir as _rel_cache_dir
import io
import json
import os
import threading
import time
from pathlib import Path
from typing import Optional

_ROOT = Path(__file__).resolve().parent.parent
CONFIG_PATH = _cache_dir() / "cloud_llm.json"     # cache/ is gitignored
USAGE_PATH = _cache_dir() / "cloud_llm_usage.jsonl"

DEFAULT_BASE_URL = "https://openrouter.ai/api/v1"
# Pinned, not a "~...-latest" alias: the model is part of the grade signature,
# and an alias that moves under us would change grades with no version bump.
# Chosen by A/B on 200 hand-rated photos (2026-11): Spearman 0.605 vs the
# photographer's stars, 0 failures, ~0.6 s/photo, ~$0.13 per 1,000 photos.
# The previous default, z-ai/glm-5.3-flash, scored 0.413 on the same test.
DEFAULT_MODEL = "anthropic/claude-haiku-5.5"

_CONNECT_TIMEOUT = 10
_READ_TIMEOUT = 120
_RETRY_STATUSES = (408, 429, 500, 502, 503, 504)

_last_error: Optional[str] = None
_send_reasoning_switch = True
# GLM-5.3-Flash is a reasoning model and OpenRouter routes across ~40 hosts,
# many of which ignore reasoning.enabled=false. The hidden reasoning then ate
# the whole 300-token budget: finish_reason "length", content null, and the
# caller saw "no answer" with no error recorded -- 52 of 62 photos in the
# 2026-11-09 pilot. Ask for LOW effort and give the answer room instead; only
# tokens actually generated are billed (~15 for a score), so the larger
# ceiling costs nothing when it is not used.
_REASONING_EFFORT = "low"
_MIN_MAX_TOKENS = 2000
_send_cache_control = True
_usage_lock = threading.Lock()

DEFAULT_MONTHLY_CAP_USD = 5.0

import re as _re
_KEY_RE = _re.compile(r"sk-or-[A-Za-z0-9_-]{6,}")


def redact(text) -> str:
    """Replace anything shaped like an OpenRouter key with a fixed marker."""
    return _KEY_RE.sub("sk-or-<redacted>", str(text))


# -- key encryption (Windows DPAPI) -------------------------------------------

_DPAPI_ENTROPY = b"FirstCut cloud_llm v1"


def _dpapi(data: bytes, protect: bool) -> Optional[bytes]:
    """CryptProtectData / CryptUnprotectData via ctypes. None off Windows or
    on failure (e.g. a blob sealed by another Windows account)."""
    if os.name != "nt":
        return None
    try:
        import ctypes
        from ctypes import wintypes

        class _Blob(ctypes.Structure):
            _fields_ = [("cbData", wintypes.DWORD),
                        ("pbData", ctypes.POINTER(ctypes.c_char))]

        keep = []

        def _in(b: bytes):
            buf = ctypes.create_string_buffer(b, len(b))
            keep.append(buf)
            return _Blob(len(b), ctypes.cast(buf, ctypes.POINTER(ctypes.c_char)))

        crypt32, kernel32 = ctypes.windll.crypt32, ctypes.windll.kernel32
        src, ent, out = _in(data), _in(_DPAPI_ENTROPY), _Blob()
        fn = crypt32.CryptProtectData if protect else crypt32.CryptUnprotectData
        ok = fn(ctypes.byref(src), None, ctypes.byref(ent), None, None,
                0x1,                                   # CRYPTPROTECT_UI_FORBIDDEN
                ctypes.byref(out))
        if not ok:
            return None
        try:
            return ctypes.string_at(out.pbData, out.cbData)
        finally:
            kernel32.LocalFree(out.pbData)
    except Exception:
        return None


def _seal(key: str) -> dict:
    blob = _dpapi(key.encode("utf-8"), protect=True)
    if blob is not None:
        return {"scheme": "dpapi", "blob": base64.b64encode(blob).decode("ascii")}
    return {"scheme": "plain", "key": key}


_unsealed: tuple = ("", "")                 # (blob, key): one DPAPI call per change


def _unseal(sealed) -> str:
    global _unsealed, _last_error
    if not isinstance(sealed, dict):
        return ""
    if sealed.get("scheme") == "plain":
        return str(sealed.get("key") or "")
    blob = str(sealed.get("blob") or "")
    if not blob:
        return ""
    if _unsealed[0] == blob:
        return _unsealed[1]
    raw = _dpapi(base64.b64decode(blob), protect=False)
    if raw is None:
        _last_error = ("the saved key cannot be decrypted on this Windows "
                       "account -- paste it again in Settings")
        return ""
    key = raw.decode("utf-8")
    _unsealed = (blob, key)
    return key


def _setting(name: str, default):
    try:
        import run_profile
        return run_profile.setting(name)
    except Exception:
        return default


_FILE_TTL_S = 2.0
_file_cache: tuple = (0.0, None, {})        # (read at, path, data)


def _file_config() -> dict:
    """cache/cloud_llm.json, re-read at most every 2 s.

    pipeline_stages.grade_mode asks for the engine once per stored row when
    the server decides which grades to reuse — 15,000 file reads per catalog
    load without this. save_config() drops the cache, so a change made in
    Settings is seen immediately in this process and within 2 s in others.
    """
    global _file_cache
    now = time.monotonic()
    t, path, data = _file_cache
    if path == CONFIG_PATH and now - t < _FILE_TTL_S:
        return dict(data)
    try:
        data = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
        data = data if isinstance(data, dict) else {}
    except Exception:
        data = {}
    if data.get("api_key"):
        # Written before encryption existed: seal it now, in place.
        data["api_key_sealed"] = _seal(str(data.pop("api_key")).strip())
        _write_file(data)
    _file_cache = (now, CONFIG_PATH, data)
    return dict(data)


def _write_file(data: dict) -> None:
    CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
    tmp = CONFIG_PATH.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(data, indent=2), encoding="utf-8")
    if os.name != "nt":
        os.chmod(tmp, 0o600)
    tmp.replace(CONFIG_PATH)


def config() -> dict:
    """Effective configuration: environment first, then the Settings file."""
    f = _file_config()
    env_on = str(_setting("FIRSTCUT_CLOUD_LLM", "") or "").strip().lower()
    if env_on:
        on = env_on not in ("0", "false", "no", "off")
    else:
        on = bool(f.get("enabled"))
    key = (str(_setting("FIRSTCUT_CLOUD_API_KEY", "") or "")
           or os.environ.get("OPENROUTER_API_KEY", "")
           or _unseal(f.get("api_key_sealed"))).strip()
    env_cap = float(_setting("FIRSTCUT_CLOUD_MONTHLY_USD", 0.0) or 0.0)
    cap = env_cap or f.get("monthly_cap_usd", DEFAULT_MONTHLY_CAP_USD)
    return {
        "enabled": on,
        "api_key": key,
        "model": (str(_setting("FIRSTCUT_CLOUD_MODEL", "") or "")
                  or str(f.get("model") or "") or DEFAULT_MODEL).strip(),
        "base_url": (str(_setting("FIRSTCUT_CLOUD_BASE_URL", "") or "")
                     or str(f.get("base_url") or "") or DEFAULT_BASE_URL).rstrip("/"),
        "image_px": int(_setting("FIRSTCUT_CLOUD_IMAGE_PX", 768) or 768),
        "concurrency": max(1, int(_setting("FIRSTCUT_CLOUD_CONCURRENCY", 8) or 8)),
        "monthly_cap_usd": float(cap) if cap is not None else DEFAULT_MONTHLY_CAP_USD,
    }


def save_config(*, enabled: Optional[bool] = None, api_key: Optional[str] = None,
                model: Optional[str] = None,
                monthly_cap_usd: Optional[float] = None,
                mode_models: Optional[dict] = None) -> dict:
    """Merge the given fields into cache/cloud_llm.json (atomic write).

    ``api_key=""`` clears the stored key; ``None`` leaves a field unchanged.
    The key is sealed (DPAPI) before it touches the disk. A cap of 0 means
    no cap.
    """
    f = _file_config()
    if enabled is not None:
        f["enabled"] = bool(enabled)
    if api_key is not None:
        k = api_key.strip()
        if k:
            f["api_key_sealed"] = _seal(k)
        else:
            f.pop("api_key_sealed", None)
        f.pop("api_key", None)
    if model is not None:
        f["model"] = model.strip()
    if monthly_cap_usd is not None:
        f["monthly_cap_usd"] = max(0.0, float(monthly_cap_usd))
    if mode_models is not None:
        # {mode: slug}; an empty slug removes that mode's override.
        clean = {str(k).strip().lower(): str(v).strip()
                 for k, v in mode_models.items() if str(k).strip() and str(v or "").strip()}
        if clean:
            f["mode_models"] = clean
        else:
            f.pop("mode_models", None)
    _write_file(f)
    global _file_cache
    _file_cache = (0.0, None, {})
    return public_status()


def enabled() -> bool:
    c = config()
    return bool(c["enabled"] and c["api_key"])


def local_llm_allowed() -> bool:
    """May any local LLM (Qwen-VL, Qwen3, the sidecar, Ollama) be loaded?

    No, by default (2026-10-31): FirstCut is cloud-only for LLM work. The
    weights stay on disk and FIRSTCUT_LOCAL_LLM=1 brings them back, but no
    code path loads a 2-4.5 GB local model just because the cloud is off or
    failed -- the feature reports why instead (see unavailable_reason()).
    The image encoder, IQA and detectors are not LLMs and are unaffected.
    """
    return bool(_setting("FIRSTCUT_LOCAL_LLM", False))


def unavailable_reason() -> str:
    """Why an AI feature cannot answer right now, in the user's words."""
    c = config()
    if not c["api_key"]:
        return "AI features need the cloud model: add an OpenRouter key in Settings"
    if not c["enabled"]:
        return "AI features need the cloud model: switch it on in Settings"
    return f"the cloud model did not answer ({_last_error or 'no answer'})"


def model() -> str:
    return config()["model"]


# ── Per-mode model routing ───────────────────────────────────────────────────
# Photo grading is the default model's job (it is part of the grade signature
# and was A/B-tested against the photographer's stars). The text jobs of the
# creative modes -- Story, Competition, ... -- may use a different model:
# cache/cloud_llm.json {"mode_models": {"competition": "<slug>", ...}}.
# The mode is set by mode_scope() around a creative run; calls made for
# photo grading are exempt, so an override can never change a grade.
_active_mode: Optional[str] = None
_MODE_EXEMPT_PURPOSES = frozenset({"deep_grade", "niche_detect"})


class mode_scope:
    """``with cloud_llm.mode_scope("competition"):`` -- route text calls made
    inside the block to that mode's model (when one is configured)."""

    def __init__(self, mode: Optional[str]):
        self._mode = (str(mode or "").strip().lower()) or None
        self._prev: Optional[str] = None

    def __enter__(self):
        global _active_mode
        self._prev = _active_mode
        _active_mode = self._mode
        return self

    def __exit__(self, *exc):
        global _active_mode
        _active_mode = self._prev
        return False


def model_for(purpose: str = "chat") -> str:
    """The model a call of this purpose should use right now."""
    base = config()["model"]
    if not _active_mode or purpose in _MODE_EXEMPT_PURPOSES:
        return base
    routed = _file_config().get("mode_models") or {}
    return str(routed.get(_active_mode) or "").strip() or base


def engine_tag() -> str:
    """'cloud:<model>' when on, '' when off — goes into grade signatures and
    checkpoint keys so cloud and local grades are never served for each other."""
    return f"cloud:{model()}" if enabled() else ""


def last_error() -> Optional[str]:
    return _last_error


def public_status() -> dict:
    """What the UI may see. The key is reduced to its last four characters."""
    c = config()
    k = c["api_key"]
    return {
        "enabled": bool(c["enabled"]),
        "active": bool(c["enabled"] and k),
        "has_key": bool(k),
        "key_hint": ("…" + k[-4:]) if len(k) >= 8 else ("set" if k else ""),
        "model": c["model"],
        "mode_models": dict(_file_config().get("mode_models") or {}),
        "base_url": c["base_url"],
        "image_px": c["image_px"],
        "key_encrypted": (_file_config().get("api_key_sealed") or {}).get("scheme") == "dpapi",
        "monthly_cap_usd": c["monthly_cap_usd"],
        "month_usd": round(month_spend(), 4),
        "last_error": _last_error,
        "usage": usage_summary(),
    }


# ── images ───────────────────────────────────────────────────────────────────

def encode_image(src, max_px: Optional[int] = None, quality: int = 85) -> str:
    """A path or PIL image → ``data:image/jpeg;base64,...`` at max_px.

    The re-encode is the privacy boundary as much as the cost lever: it strips
    EXIF (GPS, serial numbers) and caps the pixels that leave the machine.
    """
    from PIL import Image as _PIL
    max_px = int(max_px or config()["image_px"])
    if isinstance(src, (str, Path)):
        from raw_support import RAW_EXTS, load_rgb
        if Path(str(src)).suffix.lower() in RAW_EXTS:
            # PIL cannot open RW2/CR3/NEF: every cloud feature handed a RAW path
            # failed here. load_rgb reads the embedded preview first.
            img, _ = load_rgb(str(src), "RGB")
            if img is None:
                raise OSError(f"unreadable RAW: {src}")
        else:
            img = _PIL.open(str(src))
            try:
                img.draft("RGB", (max_px, max_px))   # JPEG DCT downscale: low RAM
            except Exception:
                pass
    else:
        img = src
    img = img.convert("RGB")
    w, h = img.size
    if max(w, h) > max_px:
        s = max_px / max(w, h)
        img = img.resize((max(1, int(w * s)), max(1, int(h * s))),
                         _PIL.Resampling.LANCZOS)
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=quality)
    return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def _prepare_messages(messages: list, image_px: Optional[int] = None) -> list:
    """Make local-model messages API-safe: resolve file:// images, shrink
    every data URI to image_px (callers built them at 896-1280 px for the local
    model; image tokens are most of the bill), and turn transformers-style
    {"type":"image"} parts (PIL objects) into image_url parts."""
    px = int(image_px or config()["image_px"])
    out = []
    for m in messages:
        content = m.get("content")
        if not isinstance(content, list):
            out.append(m)
            continue
        parts = []
        for p in content:
            if not isinstance(p, dict):
                parts.append(p)
                continue
            if p.get("type") == "image" and p.get("image") is not None:
                parts.append({"type": "image_url",
                              "image_url": {"url": encode_image(p["image"], px)}})
                continue
            if p.get("type") == "image_url":
                url = (p.get("image_url") or {}).get("url", "")
                try:
                    if url.startswith("file://"):
                        url = encode_image(url[len("file://"):], px)
                    elif url.startswith("data:image"):
                        from PIL import Image as _PIL
                        im = _PIL.open(io.BytesIO(base64.b64decode(url.split(",", 1)[1])))
                        if max(im.size) > px:
                            url = encode_image(im, px)
                except Exception as e:
                    print(f"[cloud] image prep failed ({e}) — sending as-is")
                parts.append({"type": "image_url", "image_url": {"url": url}})
                continue
            parts.append(p)
        out.append({**m, "content": parts})
    return out


# ── the request ──────────────────────────────────────────────────────────────

def _strip_thinking(text: str) -> str:
    try:
        import local_llm as _ll
        return _ll._strip_thinking(text)
    except Exception:
        return text


def _record_usage(model_id: str, usage: dict, purpose: str) -> None:
    """Append one line per request. Append-only so the server and the grade
    subprocess can both write without coordinating."""
    try:
        global _month_cache
        cost = float(usage.get("cost") or 0.0)
        line = json.dumps({
            "t": round(time.time(), 1), "model": model_id, "purpose": purpose,
            "in": int(usage.get("prompt_tokens") or 0),
            "cached": int((usage.get("prompt_tokens_details") or {}).get("cached_tokens") or 0),
            "out": int(usage.get("completion_tokens") or 0),
            "cost": cost,
        })
        t, path, total = _month_cache
        _month_cache = (t, path, total + cost)
        with _usage_lock:
            USAGE_PATH.parent.mkdir(parents=True, exist_ok=True)
            with USAGE_PATH.open("a", encoding="utf-8") as fh:
                fh.write(line + "\n")
    except Exception:
        pass


def _month_start() -> float:
    lt = time.localtime()
    return time.mktime((lt.tm_year, lt.tm_mon, 1, 0, 0, 0, 0, 0, -1))


_MONTH_TTL_S = 30.0
_month_cache: tuple = (0.0, None, 0.0)      # (read at, path, usd)


def month_spend() -> float:
    """Spend since the 1st of this month, across every process. Re-read from
    the usage log every 30 s and kept current in between by _record_usage, so
    eight parallel Deep Grade threads do not each re-read a growing file."""
    global _month_cache
    now = time.monotonic()
    t, path, total = _month_cache
    if path == USAGE_PATH and now - t < _MONTH_TTL_S:
        return total
    total = usage_summary(since=_month_start())["cost_usd"]
    _month_cache = (now, USAGE_PATH, total)
    return total


def usage_summary(since: float = 0.0) -> dict:
    tot = {"requests": 0, "prompt_tokens": 0, "cached_tokens": 0,
           "completion_tokens": 0, "cost_usd": 0.0}
    try:
        with USAGE_PATH.open(encoding="utf-8") as fh:
            for line in fh:
                try:
                    r = json.loads(line)
                except Exception:
                    continue
                if r.get("t", 0) < since:
                    continue
                tot["requests"] += 1
                tot["prompt_tokens"] += int(r.get("in") or 0)
                tot["cached_tokens"] += int(r.get("cached") or 0)
                tot["completion_tokens"] += int(r.get("out") or 0)
                tot["cost_usd"] += float(r.get("cost") or 0.0)
    except FileNotFoundError:
        pass
    except Exception:
        pass
    tot["cost_usd"] = round(tot["cost_usd"], 4)
    return tot


def _response_formats(json_schema: Optional[dict], json_mode: bool) -> list:
    """Structured-output requests to try, strictest first. Hosts differ in what
    they accept, so a 400 on one steps down to the next instead of failing."""
    fmts: list = []
    if json_schema is not None:
        fmts.append({"type": "json_schema",
                     "json_schema": {"name": "output", "schema": json_schema,
                                     "strict": False}})
    if json_schema is not None or json_mode:
        fmts.append({"type": "json_object"})
    fmts.append(None)
    return fmts


def chat(messages: list, *, max_tokens: int = 400, temperature: float = 0.2,
         json_schema: Optional[dict] = None, json_mode: bool = False,
         purpose: str = "chat", seed: Optional[int] = None,
         image_px: Optional[int] = None,
         read_timeout: Optional[float] = None) -> Optional[str]:
    """One chat completion. Returns the text, or None (caller falls back).

    ``image_px`` overrides FIRSTCUT_CLOUD_IMAGE_PX for one call (a contact
    sheet needs its labels legible)."""
    global _last_error, _send_reasoning_switch, _send_cache_control
    c = config()
    if not (c["enabled"] and c["api_key"]):
        return None
    cap = c["monthly_cap_usd"]
    if cap > 0 and month_spend() >= cap:
        _last_error = (f"monthly cloud budget reached (${cap:.2f}) -- using the "
                       f"local models until next month or a higher limit")
        return None
    try:
        import requests as _rq
    except Exception as e:
        _last_error = f"requests unavailable ({e})"
        return None

    msgs = _prepare_messages(messages, image_px)
    cache_marked = False
    if _send_cache_control and msgs and msgs[0].get("role") == "system" \
            and isinstance(msgs[0].get("content"), str):
        # Mark the system prompt (rubric + taste profile, identical for every
        # photo) as a cache breakpoint. Hosts that cache automatically ignore
        # it; those that need it then bill the prefix at the cache-read rate.
        msgs[0] = {**msgs[0], "content": [{"type": "text", "text": msgs[0]["content"],
                                           "cache_control": {"type": "ephemeral"}}]}
        cache_marked = True
    body = {
        "model": model_for(purpose),
        "messages": msgs,
        "max_tokens": max(int(max_tokens), _MIN_MAX_TOKENS),
        "temperature": float(temperature),
        "usage": {"include": True},
        "provider": {"data_collection": "deny"},
    }
    if _send_reasoning_switch:
        # Short answers are the cost lever: no hidden reasoning tokens.
        body["reasoning"] = {"effort": _REASONING_EFFORT, "exclude": True}
    if seed is not None:
        body["seed"] = int(seed)
    headers = {
        "Authorization": f"Bearer {c['api_key']}",
        "Content-Type": "application/json",
        "X-Title": "FirstCut",
    }
    url = f"{c['base_url']}/chat/completions"

    for fmt in _response_formats(json_schema, json_mode):
        if fmt is None:
            body.pop("response_format", None)
        else:
            body["response_format"] = fmt
        for attempt in range(3):
            try:
                r = _rq.post(url, json=body, headers=headers,
                             timeout=(_CONNECT_TIMEOUT, read_timeout or _READ_TIMEOUT))
            except Exception as e:
                _last_error = f"network error ({type(e).__name__})"
                if attempt < 2:
                    time.sleep(1.5 * (attempt + 1))
                    continue
                print(f"[cloud] {purpose}: {_last_error}")
                return None
            if r.status_code in _RETRY_STATUSES and attempt < 2:
                time.sleep(2.0 * (attempt + 1))
                continue
            break
        if r.status_code == 400 and fmt is not None:
            continue                     # host rejected this format: step down
        if r.status_code == 400 and cache_marked:
            # A host that rejects the cache marker: drop it for the process.
            _send_cache_control = False
            return chat(messages, max_tokens=max_tokens, temperature=temperature,
                        json_schema=json_schema, json_mode=json_mode,
                        purpose=purpose, seed=seed, image_px=image_px,
                        read_timeout=read_timeout)
        if r.status_code == 400 and "reasoning" in body:
            # A model that cannot turn reasoning off rejects the switch; ask
            # again without it rather than lose the answer.
            # Remembered for the process, so it costs one extra request once.
            _send_reasoning_switch = False
            return chat(messages, max_tokens=max_tokens, temperature=temperature,
                        json_schema=json_schema, json_mode=json_mode,
                        purpose=purpose, seed=seed, image_px=image_px,
                        read_timeout=read_timeout)
        if not r.ok:
            try:
                msg = (r.json().get("error") or {}).get("message", "")
            except Exception:
                msg = ""
            _last_error = redact(f"HTTP {r.status_code}{': ' + msg[:160] if msg else ''}")
            print(f"[cloud] {purpose}: {_last_error}")
            return None
        try:
            j = r.json()
            choice = j["choices"][0]
            text = (choice["message"].get("content") or "")
        except Exception as e:
            err = ""
            try:
                err = str((j.get("error") or {}).get("message", ""))[:160]   # 200 with an error body
            except Exception:
                pass
            _last_error = redact(f"unreadable response ({err or e})")
            print(f"[cloud] {purpose}: {_last_error}")
            return None
        _record_usage(j.get("model") or body["model"], j.get("usage") or {}, purpose)
        text = _strip_thinking(text).strip()
        if not text:
            # Never a silent None: say why, so "no answer" is diagnosable.
            fr = choice.get("finish_reason")
            _last_error = (f"empty answer (finish_reason={fr}"
                           f"{', reasoning used the token limit' if fr == 'length' else ''})")
            print(f"[cloud] {purpose}: {_last_error}")
            return None
        _last_error = None
        return text
    return None


def infer(payload: dict) -> dict:
    """Answer a sidecar /infer payload. Same dict shape the sidecar returns."""
    has_grammar = bool(payload.get("grammar_src"))
    text = chat(payload.get("messages") or [],
                max_tokens=int(payload.get("max_tokens", 200)),
                temperature=float(payload.get("temperature", 0.1)),
                json_schema=payload.get("json_schema"),
                json_mode=has_grammar,
                purpose=str(payload.get("kind", "vision")))
    if text is None:
        return {"ok": False, "error": f"cloud: {_last_error or 'no answer'}"}
    return {"ok": True, "text": text}


class LlamaCompat:
    """Duck-types the two llama_cpp.Llama calls this codebase makes.

    ``grammar=`` (a compiled LlamaGrammar) cannot travel over HTTP; its
    presence is read as "the caller wants JSON" and becomes JSON mode. Every
    caller already parses and validates the JSON it gets back.
    """

    def __call__(self, prompt: Optional[str] = None, *, messages: Optional[list] = None,
                 grammar=None, max_tokens: int = 200, temperature: float = 0.2,
                 seed: Optional[int] = None, **_ignored) -> dict:
        if messages is not None:
            return self.create_chat_completion(messages=messages, grammar=grammar,
                                               max_tokens=max_tokens,
                                               temperature=temperature, seed=seed)
        text = chat([{"role": "user", "content": prompt or ""}],
                    max_tokens=max_tokens, temperature=temperature,
                    json_mode=grammar is not None, purpose="completion", seed=seed)
        if text is None:
            raise RuntimeError(f"cloud LLM: {_last_error or 'no answer'}")
        return {"choices": [{"text": text}]}

    def create_chat_completion(self, *, messages: list, grammar=None,
                               max_tokens: int = 200, temperature: float = 0.2,
                               seed: Optional[int] = None, **_ignored) -> dict:
        text = chat(messages, max_tokens=max_tokens, temperature=temperature,
                    json_mode=grammar is not None, purpose="chat", seed=seed)
        if text is None:
            raise RuntimeError(f"cloud LLM: {_last_error or 'no answer'}")
        return {"choices": [{"message": {"role": "assistant", "content": text}}]}
