"""
cloud_knowledge.py — what the cloud model should already know about THIS photographer.

A hosted model cannot be fine-tuned through OpenRouter, so the photographer's
taste reaches it the other way: as a short profile at the top of the system
prompt. That prefix is identical for every photo in a cull, so it is billed at
the cache-read rate after the first request (cloud_llm marks it as a cache
breakpoint) — the knowledge is effectively free per photo.

The profile is computed from the star ratings and the grade-time features
ratings_store keeps with each one (attach_features), not from LanceDB: rated
photos are relinked by content fingerprint, so their paths often no longer
match the library rows (preference_model.taste_summary() returns {} for that
reason on a relinked library).

Two things go in, both measured from the ratings, neither invented:
  * how selective the photographer is (share of keepers / maybes / rejects),
    which anchors the model's scale — the grade cut-offs are absolute, so a
    generous grader floods Strong;
  * which aspects separate keepers from rejects, strongest first.

Cached in cache/cloud_taste_profile.json, keyed on the ratings file's size and
mtime, so a cull pays for it once per change in ratings.
"""
from __future__ import annotations

import json
from app_paths import cache_dir as _cache_dir, rel_cache_dir as _rel_cache_dir
from pathlib import Path
from typing import Optional

_ROOT = Path(__file__).resolve().parent.parent
_CACHE = _cache_dir() / "cloud_taste_profile.json"

_ASPECTS = ("Composition", "Narrative", "Lighting", "Technical", "Human/Culture")
_MIN_RATINGS = 25          # below this the gaps are noise; say nothing


def _ratings_stamp() -> Optional[str]:
    try:
        import ratings_store as _rs
        p = Path(getattr(_rs, "_PATH", _cache_dir() / "user_ratings.json"))
        st = p.stat()
        return f"{st.st_size}:{int(st.st_mtime)}"
    except Exception:
        return None


def _pearson(xs: list, ys: list) -> float:
    n = len(xs)
    if n < 3:
        return 0.0
    mx, my = sum(xs) / n, sum(ys) / n
    sxy = sum((x - mx) * (y - my) for x, y in zip(xs, ys))
    sxx = sum((x - mx) ** 2 for x in xs)
    syy = sum((y - my) ** 2 for y in ys)
    return sxy / (sxx * syy) ** 0.5 if sxx > 0 and syy > 0 else 0.0


def build_profile() -> dict:
    """The measured numbers behind the profile text. {} with too few ratings."""
    import ratings_store as _rs
    rows = []
    for r in _rs.load_records():
        stars = int(r.get("stars") or 0)
        f = _rs.get_features(r["path"]) or {}
        if stars <= 0:
            continue
        rows.append((stars, f))
    if len(rows) < _MIN_RATINGS:
        return {}
    n = len(rows)
    keep = sum(1 for s, _ in rows if s >= 4)
    reject = sum(1 for s, _ in rows if s <= 2)
    aspects = []
    for a in _ASPECTS:
        pts = [(s, float(f[a])) for s, f in rows
               if isinstance(f.get(a), (int, float)) and not isinstance(f.get(a), bool)]
        if len(pts) < _MIN_RATINGS:
            continue
        k = [v for s, v in pts if s >= 4]
        j = [v for s, v in pts if s <= 2]
        gap = (sum(k) / len(k) - sum(j) / len(j)) if k and j else 0.0
        aspects.append({"aspect": a, "gap": round(gap, 4),
                        "corr": round(_pearson([s for s, _ in pts], [v for _, v in pts]), 3)})
    aspects.sort(key=lambda d: -d["corr"])
    return {"n": n, "keep_share": keep / n, "reject_share": reject / n,
            "maybe_share": (n - keep - reject) / n, "aspects": aspects}


def _strength(corr: float) -> str:
    if corr >= 0.45:
        return "decisive"
    if corr >= 0.25:
        return "strong"
    if corr >= 0.10:
        return "moderate"
    if corr > -0.10:
        return "barely matters"
    return "if anything, works against a keep"


def profile_text(prof: dict) -> str:
    if not prof:
        return ""
    lines = [
        f"PHOTOGRAPHER PROFILE — measured from {prof['n']} of this photographer's "
        "own star ratings. Use it to weigh your judgement; still score only what "
        "you see in the photo.",
        f"- Selectivity: {prof['keep_share']:.0%} of their rated frames are keepers "
        f"(4-5 stars), {prof['maybe_share']:.0%} are maybes (3 stars) and "
        f"{prof['reject_share']:.0%} are rejects (1-2 stars). A competent but "
        "ordinary frame is a maybe, not a keeper: reserve high scores for frames "
        "that would make their keeper pile.",
    ]
    if prof.get("aspects"):
        parts = [f"{d['aspect']} ({_strength(d['corr'])})" for d in prof["aspects"]]
        lines.append("- What separates their keepers from their rejects, strongest "
                     "first: " + ", ".join(parts) + ".")
    return "\n".join(lines)


def taste_profile() -> str:
    """The profile text for the system prompt, or '' when there is too little
    rating data. Never raises: grading must not depend on it."""
    try:
        stamp = _ratings_stamp()
        if stamp and _CACHE.exists():
            cached = json.loads(_CACHE.read_text(encoding="utf-8"))
            if cached.get("stamp") == stamp:
                return cached.get("text", "")
        prof = build_profile()
        text = profile_text(prof)
        if stamp:
            _CACHE.parent.mkdir(parents=True, exist_ok=True)
            _CACHE.write_text(json.dumps({"stamp": stamp, "profile": prof, "text": text},
                                         indent=1), encoding="utf-8")
        return text
    except Exception as e:
        print(f"[cloud_knowledge] taste profile unavailable ({e})")
        return ""
