"""Stage the third-party weights the installed build must carry itself.

    venv\\Scripts\\python.exe scripts/stage_weight_cache.py

pyiqa (TOPIQ) and timm fetch their weights into the USER's caches on first
use. Grading is offline by contract, so a fresh install has nothing to fetch
from and TOPIQ cannot load. This copies exactly those files into
models/weight_cache/ in the layout the libraries expect, so FirstCut.spec can
bundle them and app_paths.use_bundled_weight_caches() can point the
libraries there:

    models/weight_cache/torch/hub/pyiqa/<topiq checkpoint>.pth   (TORCH_HOME)
    models/weight_cache/hf/models--timm--resnet50.a1_in1k/...     (HF_HUB_CACHE)

Fails loudly when a source file is missing — a build without them is broken.
"""
from __future__ import annotations

import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DST = ROOT / "models" / "weight_cache"
HOME = Path.home()

FILES = [  # (source, destination relative to DST)
    (HOME / ".cache/torch/hub/pyiqa/cfanet_nr_koniq_res50-9a73138b.pth",
     "torch/hub/pyiqa/cfanet_nr_koniq_res50-9a73138b.pth"),
]
DIRS = [
    (HOME / ".cache/huggingface/hub/models--timm--resnet50.a1_in1k",
     "hf/models--timm--resnet50.a1_in1k"),
]


def main() -> int:
    missing = [str(s) for s, _ in FILES + DIRS if not s.exists()]
    if missing:
        print("missing source weights (run one grade from source first, online):")
        for m in missing:
            print("  ", m)
        return 1
    for src, rel in FILES:
        out = DST / rel
        out.parent.mkdir(parents=True, exist_ok=True)
        if not out.exists() or out.stat().st_size != src.stat().st_size:
            shutil.copy2(src, out)
        print(f"  {rel}  {out.stat().st_size / 1e6:.0f} MB")
    for src, rel in DIRS:
        out = DST / rel
        if out.exists():
            shutil.rmtree(out)
        # symlinks=False dereferences HF's snapshot links into real files.
        shutil.copytree(src, out, symlinks=False)
        size = sum(f.stat().st_size for f in out.rglob("*") if f.is_file())
        print(f"  {rel}/  {size / 1e6:.0f} MB")
    return 0


if __name__ == "__main__":
    sys.exit(main())
