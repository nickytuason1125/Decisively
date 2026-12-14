"""Pick the photos most worth rating next (active learning, 2026-11-11).

The first version spread picks evenly over the machine-score range. That
covers the range but spends most ratings where the grader is already sure.
Standard active learning (uncertainty sampling) asks where a rating can
still change a verdict — next to the grade lines — and keeps a slice for
exploration so the sample is not all borderline frames:

    20%  lowest-scored photos      likely rejects; Weak has almost no 1★
                                   ratings, so it cannot be calibrated yet
    35%  nearest the Weak/Mid line
    30%  nearest the Mid/Strong line
    rest even spread over what remains (exploration; keeps the range covered)

Each bucket caps photos per folder so one burst cannot fill a session.
Never offers rated photos or hidden duplicates. Returned in score order.
"""
from __future__ import annotations

import math
import os


def _rated(paths: list) -> dict:
    import ratings_store as rs
    return rs.stars_for_paths(paths)


def _lines() -> tuple:
    """(strong, mid) — the lines the next grade will use."""
    try:
        import ratings_store as rs
        import rating_calibration as rc
        s, m, _ = rc.thresholds_from_records_v2(rs.load_records())
        return float(s), float(m)
    except Exception:
        return 0.60, 0.41


def pick(photos: list, n: int = 50, lines: tuple | None = None) -> list:
    visible = [p for p in photos
               if not (int(p.get("cluster_id", -1)) >= 0 and "Best" not in (p.get("sim_flag") or ""))]
    rated = _rated([p["path"] for p in visible])
    pool = sorted((p for p in visible if p["path"] not in rated
                   and isinstance(p.get("score"), (int, float))), key=lambda p: p["score"])
    if len(pool) <= n:
        return [p["path"] for p in pool]
    strong, mid = lines or _lines()

    folders = {os.path.dirname(p["path"]) for p in pool}
    cap = max(2, math.ceil(n / max(1, len(folders))) * 2)
    taken: set = set()
    per_folder: dict = {}

    def take(cands, k):
        got = 0
        for strict in (True, False):           # honour the folder cap, then fill
            for p in cands:
                if got >= k:
                    return
                if p["path"] in taken:
                    continue
                f = os.path.dirname(p["path"])
                if strict and per_folder.get(f, 0) >= cap:
                    continue
                taken.add(p["path"]); per_folder[f] = per_folder.get(f, 0) + 1; got += 1

    n_low, n_mid, n_strong = int(0.20 * n), int(0.35 * n), int(0.30 * n)   # floor: >= 2 exploration slots reach both ends
    take(pool, n_low)
    take(sorted(pool, key=lambda p: abs(p["score"] - mid)), n_mid)
    take(sorted(pool, key=lambda p: abs(p["score"] - strong)), n_strong)
    rest = [p for p in pool if p["path"] not in taken]
    k = n - len(taken)
    if k > 0 and rest:
        step = (len(rest) - 1) / max(1, k - 1)
        take([rest[round(i * step)] for i in range(min(k, len(rest)))], k)
    return [p["path"] for p in pool if p["path"] in taken]
