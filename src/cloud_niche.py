"""Pre-grade niche recommendation via the cloud LLM (folder-select picker).

One request per folder: ~9 evenly spaced photos as small EXIF-stripped JPEGs,
plus the niche registry as a closed list. The model must answer with a
registry slug; anything else is rejected and the caller falls back to the
local CLIP detector (fast_niche_detector), so the picker is never worse off
than before.

Why cloud: the local detector loads CLIP ViT-B/32 (~350 MB, ~23 s cold) into
the server just to label a folder — RAM the grade then has to claw back. A
vision LLM also reads the scene ("rain-soaked alley at night") rather than
averaging cosine scores against fixed probe phrases.
"""
from __future__ import annotations

import json
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Optional

N_SAMPLE = 9            # photos sent per folder
IMAGE_PX = 384          # enough to read genre; ~1/4 the tokens of 768
READ_TIMEOUT_S = 25.0   # the picker is waiting on this


def _menu() -> tuple[str, list[str]]:
    from niche_registry import REGISTRY
    lines, keys = [], []
    for k, v in REGISTRY.items():
        keys.append(k)
        lines.append(f"- {k}: {v['label']} ({v['category']}) - {v['mode_label']}")
    return "\n".join(lines), keys


def _decode(path: str):
    from raw_support import load_rgb
    img, _ = load_rgb(path, "RGB")
    if img is not None:
        img.thumbnail((IMAGE_PX, IMAGE_PX))
    return img


def detect(image_paths: list[str], sample_limit: int = 0) -> Optional[dict]:
    """Recommend a niche for a folder, or None (cloud off/failed) so the caller
    can fall back to the local detector. Never raises."""
    try:
        import cloud_llm
        if not cloud_llm.enabled():
            return None
        from fast_niche_detector import _even_sample
        from niche_registry import resolve_key

        t0 = time.time()
        paths = [p for p in (image_paths or []) if p]
        if not paths:
            return None
        sample = _even_sample(paths, min(N_SAMPLE, sample_limit or N_SAMPLE))
        with ThreadPoolExecutor(max_workers=min(8, len(sample))) as ex:
            imgs = [im for im in ex.map(_decode, sample) if im is not None]
        if not imgs:
            return None

        menu, keys = _menu()
        system = (
            "You label a folder of photographs with the ONE genre (niche) it belongs "
            "to, so the right grading rubric is used. Choose only from this list, "
            "using the exact key before the colon:\n" + menu + "\n\n"
            "Judge the folder as a whole (most photos), not one outlier. "
            'Reply with JSON only: {"preset": "<key>", "confidence": <0-1>, '
            '"runner_up": "<key>", "why": "<under 15 words>"}'
        )
        content = [{"type": "image_url",
                    "image_url": {"url": cloud_llm.encode_image(im, IMAGE_PX)}} for im in imgs]
        content.append({"type": "text",
                        "text": f"{len(imgs)} photos sampled from one folder. Which niche?"})
        raw = cloud_llm.chat([{"role": "system", "content": system},
                              {"role": "user", "content": content}],
                             max_tokens=150, temperature=0.0, json_mode=True,
                             purpose="niche_detect", seed=0, image_px=IMAGE_PX,
                             read_timeout=READ_TIMEOUT_S)
        if not raw:
            return None
        s = raw[raw.find("{"): raw.rfind("}") + 1]
        data = json.loads(s)
        preset = resolve_key(str(data.get("preset", "")).strip())
        if preset not in keys:
            print(f"[cloud_niche] model answered an unknown niche {data.get('preset')!r} -- local fallback")
            return None
        try:
            conf = max(0.0, min(1.0, float(data.get("confidence", 0.0))))
        except (TypeError, ValueError):
            conf = 0.0
        scores = {preset: round(conf, 3)}
        ru = resolve_key(str(data.get("runner_up", "")).strip())
        if ru in keys and ru != preset:
            scores[ru] = round(max(0.0, 1.0 - conf), 3)
        return {
            "preset": preset,
            "confidence": round(conf, 3),
            "scores": scores,
            "sampled": len(imgs),
            "elapsed_ms": int((time.time() - t0) * 1000),
            "engine": cloud_llm.engine_tag(),
            "why": str(data.get("why", ""))[:160],
        }
    except Exception as e:
        print(f"[cloud_niche] failed ({type(e).__name__}: {e}) -- local fallback")
        return None
