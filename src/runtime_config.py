"""Which ONNX Runtime execution provider grading will use.

Decided WITHOUT loading a model: it only asks onnxruntime which providers this
build has. GPU first (CUDA, DirectML, CoreML, ROCm), CPU always last. When no
GPU provider is usable the answer carries ``206_CPU_FALLBACK_ACTIVE`` so the
desktop shell and the CLI can say so; it never raises, because a machine
without a GPU must still grade.

    python src/runtime_config.py --json      (frozen: <engine> runtime_config.py --json)
"""
from __future__ import annotations

import json
import os
import sys
from typing import Iterable, Optional

CPU = "CPUExecutionProvider"
DEFAULT_ORDER = ["CUDAExecutionProvider", "DmlExecutionProvider",
                 "CoreMLExecutionProvider", "ROCMExecutionProvider", CPU]
CPU_FALLBACK_CODE = "206_CPU_FALLBACK_ACTIVE"


def _available() -> tuple[list[str], Optional[str]]:
    try:
        import onnxruntime as ort  # a provider list, not a model
        return list(ort.get_available_providers()), None
    except Exception as e:  # noqa: BLE001 — any failure means "CPU only"
        return [], f"onnxruntime unavailable ({type(e).__name__}: {e})"


def select_providers(order: Optional[Iterable[str]] = None,
                     available: Optional[Iterable[str]] = None) -> dict:
    """Return the provider list to hand to InferenceSession, and why."""
    order = [p for p in (order or DEFAULT_ORDER) if p]
    probe_error = None
    if available is None:
        available, probe_error = _available()
    have = set(available)

    providers = [p for p in order if p in have and p != CPU]
    reason = None
    if os.environ.get("FIRSTCUT_FORCE_CPU", "").strip() == "1":
        providers, reason = [], "FIRSTCUT_FORCE_CPU=1"
    elif probe_error:
        reason = probe_error
    elif not providers:
        wanted = [p for p in order if p != CPU]
        reason = ("no GPU provider in this onnxruntime build (looked for "
                  + ", ".join(wanted) + ")") if wanted else "CPU requested"
    providers.append(CPU)                     # always the last resort

    fallback = providers[0] == CPU
    return {
        "providers": providers,
        "selected": providers[0],
        "available": sorted(have),
        "cpu_fallback": fallback,
        "code": CPU_FALLBACK_CODE if fallback else None,
        "reason": reason if fallback else None,
    }


def main(argv: list[str]) -> int:
    order = os.environ.get("FIRSTCUT_ORT_PROVIDERS", "")
    info = select_providers([p.strip() for p in order.split(",")] if order.strip() else None)
    if "--json" in argv:
        print(json.dumps(info))
    else:
        print(f"provider: {info['selected']}"
              + (f"  ({info['code']}: {info['reason']})" if info["cpu_fallback"] else ""))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
