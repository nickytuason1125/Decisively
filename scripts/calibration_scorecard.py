"""Calibration scorecard — terminal version of the app's "Rating check →
Accuracy" panel. Logic lives in src/calibration_tools.py.

    venv\\Scripts\\python.exe scripts/calibration_scorecard.py [--quick]

Writes reports/calibration_scorecard.md and appends to
cache/scorecard_history.jsonl.
"""
from __future__ import annotations

import argparse
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "src"))
sys.stdout.reconfigure(encoding="utf-8", errors="replace")

import calibration_tools as ct  # noqa: E402


def pct(x):
    return "—" if x is None else f"{x:.0%}"


def render(d: dict) -> str:
    c = d["counts"]
    L = ["# Calibration scorecard", "",
         f"{time.strftime('%Y-%m-%d %H:%M', time.localtime(d['at']))} · {d['n']} rated photos · "
         f"{d['shoot_days']} shoot-days · Weak/Mid/Strong = {c['Weak']}/{c['Mid']}/{c['Strong']}", ""]
    if not d["weak_measurable"]:
        L += [f"**Weak has only {c['Weak']} photos (1★)**: too few to measure; balanced accuracy "
              f"averages Mid and Strong only.", ""]
    L += [f"Rank agreement (Spearman score~stars): {d['spearman']:.3f} · lines now: "
          f"Strong ≥ {d['lines']['strong']:.3f}, Mid ≥ {d['lines']['mid']:.3f}", "",
          "## 1. Grade lines, held out by shoot-day", "",
          "| fitter | balanced | 95% CI | QWK | Weak ok | Mid ok | Strong ok | plain agree |",
          "|---|---|---|---|---|---|---|---|"]
    for f in d["fitters"]:
        r = f["recall"]
        L.append(f"| {f['name']} | {f['balanced']:.1%} | [{f['ci'][0]:.1%}, {f['ci'][1]:.1%}] | {f['qwk']:.3f} | "
                 f"{pct(r['Weak'])} | {pct(r['Mid'])} | {pct(r['Strong'])} | {f['agree']:.1%} |")
    lo, hi = d["v2_vs_defaults_ci"]
    L += ["", f"v2 minus defaults: 95% CI {lo:+.1%} … {hi:+.1%} · tuning optimism (shipped − nested): "
              f"{d['tuning_optimism']:+.1%}", "",
          "## 2. Is P(keeper) honest?", "",
          f"ECE {d['keeper']['ece']:.3f} · Brier {d['keeper']['brier']:.3f} "
          f"(base-rate guess {d['keeper']['brier_base']:.3f})", "",
          "| predicted | photos | said | actually keepers |", "|---|---|---|---|"]
    for b in d["keeper"]["bins"]:
        L.append(f"| {b['lo']:.1f}–{b['hi']:.1f} | {b['n']} | {b['said']:.0%} | {b['actual']:.0%} |")
    L += ["", "## 3. Out-of-time (lines from earlier shoots only)", ""]
    if d["oot"]:
        L += ["| shoot | date | photos | trained on | balanced | plain | QWK |", "|---|---|---|---|---|---|---|"]
        for o in d["oot"]:
            q = "—" if o["qwk"] is None else f"{o['qwk']:.2f}"
            L.append(f"| {o['shoot']} | {o['date'] or ''} | {o['n']} | {o['n_train']} | {pct(o['balanced'])} | "
                     f"{pct(o['agree'])} | {q} |")
    else:
        L.append("Not enough dated shoots yet.")
    L += ["", "## 4. Your own consistency (blind re-rate)", ""]
    r = d["retest"]
    L.append("Not measured yet: open the app → Rating check → Re-rate." if not r else
             f"{r['n']} photos re-rated: same star {r['exact_star']:.0%}, within one {r['within_one']:.0%}, "
             f"same grade {r['grade_agree']:.0%}, star QWK {r['star_qwk']:.3f}")
    L += ["", f"_{d['seconds']}s{' · quick' if d['quick'] else ''}_"]
    return "\n".join(L) + "\n"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--quick", action="store_true")
    args = ap.parse_args()
    try:
        d = ct.scorecard(quick=args.quick)
    except ValueError as e:
        sys.exit(str(e))
    md = render(d)
    print(md)
    out = ROOT / "reports" / "calibration_scorecard.md"
    out.parent.mkdir(exist_ok=True)
    out.write_text(md, encoding="utf-8")
    print(f"wrote {out}")


if __name__ == "__main__":
    main()
