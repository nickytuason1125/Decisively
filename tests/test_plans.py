"""Plans, licences, quotas and cloud routing (src/plans.py, 2026-11-15)."""
import base64
import json
import sys
import time
from pathlib import Path

import pytest

_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(_ROOT / "src"))
import plans  # noqa: E402
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey  # noqa: E402
from cryptography.hazmat.primitives import serialization  # noqa: E402


@pytest.fixture()
def shop(tmp_path, monkeypatch):
    """A throwaway signing key, an isolated cache, and the INSTALLED-app mode."""
    priv = Ed25519PrivateKey.generate()
    pub = priv.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    monkeypatch.setattr(plans, "PUBLIC_KEY_B64", base64.b64encode(pub).decode())
    monkeypatch.setattr(plans, "cache_dir", lambda: tmp_path)
    monkeypatch.setattr(sys, "frozen", True, raising=False)

    def issue(plan="pro", days=30, **extra):
        payload = {"plan": plan, "email": "buyer@example.com", "issued": int(time.time()),
                   "expires": int(time.time()) + days * 86400 if days else None, "id": "t1", **extra}
        raw = json.dumps(payload).encode()
        b = lambda x: base64.urlsafe_b64encode(x).decode().rstrip("=")
        return b(raw) + "." + b(priv.sign(raw))
    return issue


def test_fresh_install_is_free_with_local_quota(shop):
    assert plans.plan()["name"] == "free"
    assert plans.check_local(500) == (True, "")
    ok, msg = plans.check_local(501)
    assert not ok and "500" in msg
    assert plans.cloud_allowed(1)[0] is False          # Free has no cloud


def test_quota_counts_down_and_blocks_when_used(shop):
    plans.record("local", 480)
    ok, msg = plans.check_local(30)
    assert not ok and "20 of 500" in msg
    plans.record("local", 20)
    ok, msg = plans.check_local(1)
    assert not ok and "used up" in msg


def test_valid_licence_unlocks_plan(shop):
    st = plans.install_license(shop("pro"))
    assert st["plan"] == "pro" and st["features"]["story"] and st["limits"]["local_month"] is None
    assert st["license"]["email"].startswith("bu…@")          # never shown in full
    assert plans.check_local(10_000)[0]
    assert plans.cloud_allowed(2000)[0] and not plans.cloud_allowed(2001)[0]
    plans.record("cloud", 1990)
    assert not plans.cloud_allowed(20)[0]


def test_forged_or_expired_licences_are_refused(shop):
    good = shop("pro")
    body, sig = good.split(".")
    raw = json.loads(base64.urlsafe_b64decode(body + "=="))
    raw["plan"] = "studio"
    forged = base64.urlsafe_b64encode(json.dumps(raw).encode()).decode().rstrip("=") + "." + sig
    for bad, why in ((forged, "signature"), (good[:-4] + "AAAA", "signature"),
                     (shop("pro", days=-1), "expired"), (shop("owner"), "unknown plan"), ("hello", "not a")):
        with pytest.raises(ValueError, match=why):
            plans.install_license(bad)
    assert plans.plan()["name"] == "free"


def test_source_checkout_is_the_owner_copy(monkeypatch):
    monkeypatch.delattr(sys, "frozen", raising=False)
    monkeypatch.delenv("FIRSTCUT_PLAN", raising=False)
    assert plans.plan()["name"] == "owner" and plans.check_local(10**6)[0]


def test_feature_gate_raises_402(shop):
    from fastapi import HTTPException
    with pytest.raises(HTTPException) as e:
        plans.require("story")()
    assert e.value.status_code == 402 and "Pro plan" in e.value.detail
    plans.install_license(shop("pro"))
    plans.require("story")()                                   # no raise


def test_pipeline_routes_to_cloud_only_when_allowed_and_reruns_locally():
    """Grading must work on a fresh install (no key): the cloud is a route, not
    a requirement, and a cloud failure re-runs the folder locally."""
    src = (_ROOT / "src" / "grade_pipeline_v2.py").read_text(encoding="utf-8")
    assert "if not scan_mode:\n        deep_grade = True\n" not in src
    assert "_plans_route.cloud_allowed(" in src and "raise CloudGradeFailed(" in src
    worker = (_ROOT / "grade_worker.py").read_text(encoding="utf-8")
    assert "except CloudGradeFailed" in worker and "FIRSTCUT_FORCE_LOCAL_GRADE" in worker
    # A broad `except Exception` there would swallow the MemoryError resume path.
    assert "except Exception as _cloud_exc" not in worker
