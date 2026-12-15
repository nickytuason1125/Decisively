"""Cloud-only switch for the VISION models (SigLIP, TOPIQ, NIMA, D-FINE, CLIP…).

Decisively grades on a cloud GPU worker (src/cloud_engine.py). Nothing may load
a model on this computer unless the owner allows it: FIRSTCUT_LOCAL_MODELS=1,
or "Also allow grading on this computer" in Settings (cache/cloud_engine.json,
`allow_local`). Off by default. LLMs have their own gate, cloud_llm.local_llm_allowed.

Every model loader calls require() first, so a forgotten code path fails loudly
with an actionable message instead of silently using 3 GB of RAM.
"""
from __future__ import annotations

import os


class LocalModelsDisabled(RuntimeError):
    """A local AI model was requested while the app is cloud-only."""


def allowed() -> bool:
    env = os.environ.get("FIRSTCUT_LOCAL_MODELS", "").strip().lower()
    if env:
        return env not in ("0", "false", "no", "off")
    try:
        import cloud_engine
        return bool(cloud_engine._file_config().get("allow_local"))
    except Exception:
        return False


def free_vram_gb():
    """Free GPU memory in GB, or None when no GPU work may run here or there is
    no CUDA. Never imports torch in cloud-only mode (the cloud-only build has none)."""
    if not allowed():
        return None
    try:
        import torch
        if torch.cuda.is_available():
            return torch.cuda.mem_get_info()[0] / 1e9
    except Exception:
        pass
    return None


def unavailable_reason() -> str:
    try:
        import cloud_engine
        if cloud_engine.cap_reached():
            return ("Your monthly cloud grading limit is reached. Raise it in "
                    "Cloud settings to keep grading.")
        if cloud_engine.public_status()["switch_on"]:
            return ("The cloud engine could not be reached. Check its URL and "
                    "key in Cloud settings, then try again.")
    except Exception:
        pass
    return ("Grading runs on the cloud engine. Set it up in Cloud settings "
            "(URL and key) — no AI models run on this computer.")


def require(what: str = "a vision model") -> None:
    if not allowed():
        raise LocalModelsDisabled(f"{what} is turned off on this computer. {unavailable_reason()}")
