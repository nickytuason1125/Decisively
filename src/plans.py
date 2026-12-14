"""Plans, licences and monthly usage (2026-11-15).

    plan()            the active plan dict (from a verified licence, else Free)
    status()          everything the UI shows: plan, limits, usage, features
    check_local(n)    may n more photos be graded locally this month?
    cloud_allowed(n)  may n photos be graded on the cloud this month?
    record(kind, n)   meter graded photos ("local" | "cloud")
    install_license(key) / remove_license()

Licences are signed offline with Ed25519 (scripts/issue_license.py holds the
private key OUTSIDE the repo; only the public key below ships). The app needs
no server to verify one. A licence is

    base64url( json payload ) + "." + base64url( signature over the payload )
    payload = {"plan": "pro", "email": ..., "issued": ts, "expires": ts|null, "id": ...}

Running from SOURCE is the developer's own copy: plan "owner", no limits.
Cloud spend is additionally capped by cloud_llm's monthly dollar cap.

Honest limit of an offline check: a determined user can patch a local app.
Cloud quotas become fully enforceable once cloud calls go through a relay
that holds the API key (needed anyway to sell cloud features: the key cannot
ship in the app). This module is the client side of that design.
"""
from __future__ import annotations

import base64
import json
import os
import sys
import threading
import time
from typing import Optional

from app_paths import cache_dir

PUBLIC_KEY_B64 = "H+piSunjVV6SoqKfFkW8FWbqd00qQhkZ4JXBp4L0x6E="
UPGRADE_URL = os.environ.get("FIRSTCUT_UPGRADE_URL", "")

UNLIMITED = None
_ALL = ("cloud", "deep_grade", "rating_check", "story", "xmp_export", "teach")
PLANS = {
    "free":   {"label": "Free",   "local_month": 500,       "cloud_month": 0,
               "features": ("teach",)},
    "pro":    {"label": "Pro",    "local_month": UNLIMITED, "cloud_month": 2000,
               "features": _ALL},
    "studio": {"label": "Studio", "local_month": UNLIMITED, "cloud_month": 10000,
               "features": _ALL},
    "owner":  {"label": "Owner",  "local_month": UNLIMITED, "cloud_month": UNLIMITED,
               "features": _ALL},
}
FEATURE_LABELS = {"cloud": "Cloud grading & critiques", "deep_grade": "Deep Grade",
                  "rating_check": "Rating check", "story": "Story & sequences",
                  "xmp_export": "Lightroom XMP export", "teach": "Teach (50)"}

_lock = threading.Lock()


# ── licence ──────────────────────────────────────────────────────────────────

def _b64d(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def verify_license(key: str, now: Optional[float] = None) -> tuple:
    """(payload | None, reason). Never raises."""
    try:
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
        body, sig = key.strip().split(".", 1)
        raw = _b64d(body)
        Ed25519PublicKey.from_public_bytes(base64.b64decode(PUBLIC_KEY_B64)).verify(_b64d(sig), raw)
        payload = json.loads(raw.decode("utf-8"))
    except ValueError:
        return None, "not a FirstCut licence key"
    except Exception as e:  # InvalidSignature, bad base64, missing library
        name = type(e).__name__
        return None, "licence signature is not valid" if name == "InvalidSignature" else f"licence unreadable ({name})"
    if payload.get("plan") not in PLANS or payload.get("plan") == "owner":
        return None, "licence names an unknown plan"
    exp = payload.get("expires")
    if exp and (now or time.time()) > float(exp):
        return None, f"licence expired on {time.strftime('%Y-%m-%d', time.localtime(float(exp)))}"
    return payload, "ok"


def _license_file():
    return cache_dir() / "license.json"


def _stored_license() -> Optional[dict]:
    try:
        key = json.loads(_license_file().read_text(encoding="utf-8")).get("key", "")
    except (OSError, ValueError):
        return None
    payload, _ = verify_license(key)
    return payload


def install_license(key: str) -> dict:
    payload, reason = verify_license(key)
    if payload is None:
        raise ValueError(reason)
    tmp = _license_file().with_suffix(".tmp")
    tmp.write_text(json.dumps({"key": key.strip(), "installed": time.time()}), encoding="utf-8")
    os.replace(tmp, _license_file())
    return status()


def remove_license() -> dict:
    try:
        _license_file().unlink()
    except FileNotFoundError:
        pass
    return status()


def _is_owner_copy() -> bool:
    """Source checkout = the developer's own copy. FIRSTCUT_PLAN lets tests and
    the developer preview another plan; it is ignored in the installed app."""
    return not getattr(sys, "frozen", False)


def plan() -> dict:
    if _is_owner_copy():
        name = os.environ.get("FIRSTCUT_PLAN", "owner").strip().lower()
        name = name if name in PLANS else "owner"
        return {"name": name, **PLANS[name], "license": None}
    lic = _stored_license()
    name = lic["plan"] if lic else "free"
    return {"name": name, **PLANS[name], "license": lic}


def has_feature(feature: str) -> bool:
    return feature in plan()["features"]


# ── usage meter ──────────────────────────────────────────────────────────────

def _month() -> str:
    return time.strftime("%Y-%m")


def _meter_file():
    return cache_dir() / "usage_meter.json"


def _read_meter() -> dict:
    try:
        return json.loads(_meter_file().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def usage(month: Optional[str] = None) -> dict:
    m = _read_meter().get(month or _month(), {})
    return {"local": int(m.get("local", 0)), "cloud": int(m.get("cloud", 0))}


def record(kind: str, n: int) -> None:
    """Meter n newly graded photos. Never raises — metering must not break a grade."""
    if n <= 0 or kind not in ("local", "cloud"):
        return
    try:
        with _lock:
            data = _read_meter()
            month = data.setdefault(_month(), {})
            month[kind] = int(month.get(kind, 0)) + int(n)
            tmp = _meter_file().with_suffix(".tmp")
            tmp.write_text(json.dumps(data), encoding="utf-8")
            os.replace(tmp, _meter_file())
    except Exception as e:
        print(f"[plans] usage meter write failed: {e}", flush=True)


def _remaining(limit, used) -> Optional[int]:
    return None if limit is UNLIMITED else max(0, int(limit) - int(used))


def check_local(n: int) -> tuple:
    """(allowed, message). Grading is refused only when the month is used up;
    a selection bigger than what is left is refused with the exact number."""
    p, u = plan(), usage()
    left = _remaining(p["local_month"], u["local"])
    if left is None:
        return True, ""
    if left <= 0:
        return False, (f"The {p['label']} plan includes {p['local_month']} photos a month and they're used up. "
                       f"It resets on {_next_month_label()}. Upgrade for unlimited grading.")
    if n > left:
        return False, (f"The {p['label']} plan has {left} of {p['local_month']} photos left this month — "
                       f"select up to {left} photos, or upgrade for unlimited grading.")
    return True, ""


def cloud_allowed(n: int) -> tuple:
    """(allowed, reason). False just means: grade locally this time."""
    p, u = plan(), usage()
    if "cloud" not in p["features"]:
        return False, f"cloud grading isn't included in the {p['label']} plan"
    left = _remaining(p["cloud_month"], u["cloud"])
    if left is not None and left < max(1, n):
        return False, f"{left} cloud grades left this month (this folder needs {n})"
    return True, ""


def _next_month_label() -> str:
    t = time.localtime()
    y, m = (t.tm_year + 1, 1) if t.tm_mon == 12 else (t.tm_year, t.tm_mon + 1)
    return time.strftime("%b 1", time.strptime(f"{y}-{m:02d}-01", "%Y-%m-%d"))


def status() -> dict:
    p, u = plan(), usage()
    lic = p.get("license")
    email = (lic or {}).get("email") or ""
    if "@" in email:
        name, dom = email.split("@", 1)
        email = name[:2] + "…@" + dom
    return {
        "plan": p["name"], "label": p["label"],
        "limits": {"local_month": p["local_month"], "cloud_month": p["cloud_month"]},
        "usage": u, "resets": _next_month_label(),
        "features": {f: (f in p["features"]) for f in _ALL},
        "feature_labels": FEATURE_LABELS,
        "license": ({"email": email, "expires": lic.get("expires"), "id": lic.get("id")} if lic else None),
        "owner_copy": _is_owner_copy(),
        "upgrade_url": UPGRADE_URL,
        "plans": {k: {"label": v["label"], "local_month": v["local_month"], "cloud_month": v["cloud_month"],
                      "features": list(v["features"])} for k, v in PLANS.items() if k != "owner"},
    }


def require(feature: str):
    """FastAPI dependency: 402 with a plain-language message when the active
    plan lacks `feature`. Usage: @router.post(..., dependencies=[Depends(plans.require("story"))])"""
    def _dep():
        if not has_feature(feature):
            from fastapi import HTTPException
            p = plan()
            raise HTTPException(status_code=402, detail=(
                f"{FEATURE_LABELS.get(feature, feature)} is part of the Pro plan "
                f"(you're on {p['label']}). Enter a licence key under Plan to unlock it."))
    return _dep
