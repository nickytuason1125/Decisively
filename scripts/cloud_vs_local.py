r"""Does grading on the cloud engine match YOUR stars as well as the local grader?

Usage (engine must be set up in Cloud settings, or FIRSTCUT_CLOUD_ENGINE_URL/KEY set):
  venv\Scripts\python.exe scripts/cloud_vs_local.py --limit 40      # smoke run
  venv\Scripts\python.exe scripts/cloud_vs_local.py                 # all rated photos
  venv\Scripts\python.exe scripts/cloud_vs_local.py --px 1024       # larger previews

Cloud scores are cached in reports/cloud_vs_local.json by (path, px), so a rerun
only pays for photos not yet graded. Plan: docs/superpowers/plans/2026-12-14-cloud-accuracy-check.md
"""
import argparse
import json
import os
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "src"))

ap = argparse.ArgumentParser()
ap.add_argument("--px", type=int, default=640)
ap.add_argument("--limit", type=int, default=0)
ap.add_argument("--chunk", type=int, default=48)
ap.add_argument("--strong", type=float, default=0.58)
ap.add_argument("--mid", type=float, default=0.39)
ap.add_argument("--out", default=str(ROOT / "reports" / "cloud_vs_local.json"))
args = ap.parse_args()

os.environ["FIRSTCUT_CLOUD_ENGINE_PX"] = str(args.px)
import cloud_engine as ce  # noqa: E402
import cloud_compare as cc  # noqa: E402
import master_judge as mj  # noqa: E402

if not ce.enabled():
    sys.exit("Cloud engine is not set up (or its monthly limit is reached). See Cloud settings.")
if ce._max_px() != args.px:   # results are cached under this size: never label one size as another
    sys.exit(f"--px {args.px} is outside what the client sends (it would use {ce._max_px()} px). Allowed: 256-2048.")

rows = [r for r in mj.collect_rows() if os.path.isfile(r["path"])]
if args.limit:
    rows = rows[:args.limit]
out = Path(args.out)
cache = json.loads(out.read_text(encoding="utf-8")) if out.exists() else {}
scores = cache.setdefault(str(args.px), {})
todo = [r["path"] for r in rows if r["path"] not in scores]
print(f"{len(rows)} rated photos on disk; {len(todo)} to grade in the cloud at {args.px}px")

for i in range(0, len(todo), args.chunk):
    chunk = todo[i:i + args.chunk]
    res = ce.grade_folder(chunk, progress=lambda f, d: None)
    for g in res["gallery"]:
        scores[g["path"]] = g["score"]
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(cache), encoding="utf-8")
    print(f"  graded {min(i + args.chunk, len(todo))}/{len(todo)}", flush=True)

r = cc.compare(rows, scores, args.strong, args.mid)
if not r["n"]:
    sys.exit(r["verdict"])
names = ("Weak", "Mid", "Strong")
print(f"\nphotos compared        : {r['n']}  (missing from cloud: {r['missing']})")
print(f"'everything is Mid' would score: {r['all_mid_baseline']:.3f}   <- the bar to beat")
for k in ("local", "cloud"):
    s = r[k]
    print(f"{k:5}  agreement {s['agreement']:.3f}   balanced {s['balanced_accuracy']:.3f}   spearman {s['spearman']:.3f}")
b = r["bootstrap"]
print(f"cloud - local agreement: {r['delta']:+.3f}   95% CI [{b['lo']:+.3f}, {b['hi']:+.3f}]   spearman {r['spearman_delta']:+.3f}")
print(f"mean |cloud - local| score: {r['mean_abs_diff']:.3f}")
for k in ("local", "cloud"):
    print(f"confusion {k} (rows = YOUR grade, cols = machine)  Weak Mid Strong")
    for n, row in zip(names, r[k]["confusion"]):
        print(f"  {n:6}{row[0]:5}{row[1]:5}{row[2]:7}")
print("\n" + r["verdict"])
