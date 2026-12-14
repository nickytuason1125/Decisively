"""Clean-PC test of a built engine — run before every release (2026-11-14).

    venv\\Scripts\\python.exe scripts/cleanroom_check.py --engine dist-release\\FirstCut

A customer's PC has none of the developer's caches, environment variables or
Python. This runs the FROZEN engine exactly as the installed app does, inside
an empty user profile, and checks:

  1. helper dispatch      exe -c "…" answers (the GPU probe uses it)
  2. GPU detected         on an NVIDIA machine the engine sees CUDA
  3. bundled libraries    pyiqa / timm / rawpy / onnxruntime import
  4. grades               the golden photo set graded by the frozen engine
                          vs the SAME photos graded from source, photo for
                          photo — any difference is a packaging bug
                          (missing weights, wrong encoder path, ...)
  5. quality models       TOPIQ and NIMA actually ran in the frozen grade

Exit 0 only when everything passes.
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
sys.stdout.reconfigure(encoding="utf-8", errors="replace")
PY = ROOT / "venv" / "Scripts" / "python.exe"


def clean_env(profile: Path) -> dict:
    """An empty user profile: no caches, no developer settings."""
    env = {k: v for k, v in os.environ.items()
           if not k.startswith(("FIRSTCUT_", "SIGLIP_", "HF_", "TORCH", "PYTHON", "XDG_",
                                "CURATOR_", "TRANSFORMERS_", "VIRTUAL_ENV"))}
    for d in ("home", "local", "roaming", "data", "tmp"):
        (profile / d).mkdir(parents=True, exist_ok=True)
    env.update({"USERPROFILE": str(profile / "home"), "HOME": str(profile / "home"),
                "LOCALAPPDATA": str(profile / "local"), "APPDATA": str(profile / "roaming"),
                "TEMP": str(profile / "tmp"), "TMP": str(profile / "tmp"),
                "CURATOR_DATA_DIR": str(profile / "data"), "PYTHONIOENCODING": "utf-8"})
    env["PATH"] = os.pathsep.join(p for p in env.get("PATH", "").split(os.pathsep)
                                  if "venv" not in p.lower() and "python" not in p.lower())
    return env


def grade_request(work: Path, explicit: dict) -> tuple[Path, Path]:
    (work / "cache").mkdir(parents=True, exist_ok=True)
    (work / "ratings_empty.json").write_text("{}", encoding="utf-8")
    req, prog = work / "req.json", work / "prog.jsonl"
    prog.write_text("")
    req.write_text(json.dumps({
        "folders": list(explicit), "preset": "classic_street", "force_rescan": True,
        "scan_mode": False, "deep_grade": False,
        "catalog_path": str(work / "catalog.json"), "data_dir": str(work),
        "mogco_target": 0, "explicit_paths": explicit}), encoding="utf-8")
    return req, prog


def grade_env(base: dict, work: Path) -> dict:
    env = dict(base)
    env.update({"FIRSTCUT_LANCE_DIR": str(work / "lance.db"),
                "FIRSTCUT_RATINGS_PATH": str(work / "ratings_empty.json"),
                "FIRSTCUT_MASTER_JUDGE_OFF": "1", "SIGLIP_TIER": "high"})
    return env


def read_grades(work: Path) -> dict:
    f = work / "catalog.json"
    if not f.exists():
        return {}
    out = {}
    for p in json.loads(f.read_text(encoding="utf-8")).get("photos", []):
        out[os.path.normcase(p["path"])] = {"grade": p.get("grade"), "score": p.get("score"),
                                            "breakdown": p.get("breakdown") or {}}
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--engine", required=True, help="built engine dir (holds FirstCut.exe or curator-api.exe)")
    ap.add_argument("--set", default="quick")
    ap.add_argument("--keep", action="store_true", help="keep the temp profile for inspection")
    args = ap.parse_args()
    eng = Path(args.engine).resolve()
    exe = next((eng / n for n in ("curator-api.exe", "FirstCut.exe") if (eng / n).exists()), None)
    if exe is None:
        print(f"no engine exe in {eng}"); return 1
    meipass = eng / "_internal"
    tmp = Path(tempfile.mkdtemp(prefix="firstcut_cleanroom_"))
    env = clean_env(tmp / "profile")
    fails = []

    def check(name, ok, detail=""):
        print(f"{'PASS' if ok else 'FAIL'}  {name}{('  ' + detail) if detail else ''}", flush=True)
        if not ok:
            fails.append(name)

    def run_c(code, timeout=300):
        return subprocess.run([str(exe), "-c", code], env=env, capture_output=True, text=True,
                              encoding="utf-8", errors="replace", timeout=timeout)

    print(f"engine  {exe}\nprofile {tmp / 'profile'}\n")
    r = run_c("print('DISPATCH-OK')")
    check("helper dispatch (exe -c)", "DISPATCH-OK" in r.stdout, (r.stdout + r.stderr).strip()[-200:])
    r = run_c("import torch;print('CUDA', int(torch.cuda.is_available()))")
    check("GPU detected", "CUDA 1" in r.stdout, (r.stdout + r.stderr).strip()[-200:])
    r = run_c("import pyiqa, timm, rawpy, onnxruntime;print('LIBS-OK', onnxruntime.get_available_providers())")
    check("bundled libraries import", "LIBS-OK" in r.stdout, (r.stdout + r.stderr).strip()[-300:])

    import perf_guard as pg
    explicit = pg.expand(pg.load_sets()[args.set])
    n = sum(len(v) for v in explicit.values())

    # Frozen engine, empty profile.
    fz = tmp / "frozen"
    req, prog = grade_request(fz, explicit)
    with open(fz / "run.log", "w", encoding="utf-8") as log:
        rc = subprocess.run([str(exe), str(meipass / "grade_runner.py"), str(req), str(prog)],
                            cwd=str(meipass), env=grade_env(env, fz), stdout=log, stderr=log,
                            timeout=3600).returncode
    frozen = read_grades(fz)
    check(f"frozen engine graded the set ({len(frozen)}/{n})", rc == 0 and len(frozen) == n,
          f"rc={rc}, log {fz / 'run.log'}")

    # Same code from source, same isolation (developer caches allowed here).
    sr = tmp / "source"
    req, prog = grade_request(sr, explicit)
    senv = {k: v for k, v in os.environ.items() if not k.startswith(("FIRSTCUT_", "SIGLIP_"))}
    senv["PYTHONIOENCODING"] = "utf-8"
    with open(sr / "run.log", "w", encoding="utf-8") as log:
        subprocess.run([str(PY), str(ROOT / "grade_runner.py"), str(req), str(prog)], cwd=str(ROOT),
                       env=grade_env(senv, sr), stdout=log, stderr=log, timeout=3600)
    source = read_grades(sr)

    common = sorted(set(frozen) & set(source))
    diff_grade = [p for p in common if frozen[p]["grade"] != source[p]["grade"]]
    diff_score = max((abs((frozen[p]["score"] or 0) - (source[p]["score"] or 0)) for p in common), default=0)
    check(f"grades match source ({len(common) - len(diff_grade)}/{len(common)} identical)",
          bool(common) and not diff_grade, f"max score gap {diff_score:.4f}")
    for p in diff_grade[:8]:
        print(f"      {Path(p).name}: frozen {frozen[p]['grade']} {frozen[p]['score']:.3f} "
              f"vs source {source[p]['grade']} {source[p]['score']:.3f}")

    log_txt = (fz / "run.log").read_text(encoding="utf-8", errors="replace")
    topiq_ok = "TOPIQ inference" in log_txt and "UniQAHead FATAL" not in log_txt         and "topiq_nr error" not in log_txt and "topiq_nr timed out" not in log_txt
    check("TOPIQ ran in the frozen grade", topiq_ok, "see run.log")
    check("NIMA ran in the frozen grade", "[nima] aesthetic:" in log_txt
          and "scorer unavailable" not in log_txt and "ONNX session failed" not in log_txt)

    print(f"\n{'ALL PASS' if not fails else 'FAILED: ' + ', '.join(fails)}")
    if not args.keep and not fails:
        shutil.rmtree(tmp, ignore_errors=True)
    else:
        print(f"kept for inspection: {tmp}")
    return 0 if not fails else 1


if __name__ == "__main__":
    sys.exit(main())
