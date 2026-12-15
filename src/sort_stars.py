"""Star ratings as the photographer uses them: for sorting. Lives in
cache/sort_stars.json, keyed by image path.

Decoupled from grading on 2026-12-15. Photographers use stars as workflow
marks ("seen", "send to client", "portfolio") and rate relative to the shoot,
so treating every star as a taste label regraded photos behind their back.
Now:
  * stars (this store)   → display, sort, the star filter. Never a grade.
  * ratings_store        → teaching labels, set by the Strong/Mid/Weak
                           buttons. These override the grade and train the
                           learner, exactly as stars used to.

Before the split every star WAS a teaching label, so the first read copies
ratings_store's stars here once ("seeded"): the user's existing stars stay
visible and their 800+ labels keep teaching.
"""
from __future__ import annotations

import json
import os
import threading
import time
from pathlib import Path

from app_paths import cache_dir as _cache_dir

_PATH = Path(os.environ["FIRSTCUT_SORT_STARS_PATH"]) \
    if os.environ.get("FIRSTCUT_SORT_STARS_PATH", "").strip() \
    else _cache_dir() / "sort_stars.json"
_lock = threading.Lock()


def _write(doc: dict) -> None:
    _PATH.parent.mkdir(parents=True, exist_ok=True)
    tmp = _PATH.with_suffix(".tmp.json")
    tmp.write_text(json.dumps(doc, indent=1, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, _PATH)


def _load() -> dict:
    """{'seeded': bool, 'stars': {path: {stars, fp?, size?}}}, seeding once."""
    if _PATH.exists():
        try:
            d = json.loads(_PATH.read_text(encoding="utf-8"))
            if isinstance(d, dict) and isinstance(d.get("stars"), dict):
                return d
        except Exception:
            pass
    stars: dict = {}
    try:
        import ratings_store
        for path, v in ratings_store.entries().items():
            n = ratings_store._stars_of(v)
            if n > 0:
                e = {"stars": n}
                if isinstance(v, dict):
                    for k in ("fp", "size"):
                        if v.get(k):
                            e[k] = v[k]
                stars[path] = e
    except Exception as exc:
        print(f"[sort_stars] seed from ratings skipped: {exc}")
    doc = {"_doc": "Star ratings for sorting. Never change a grade.",
           "seeded": True, "stars": stars}
    _write(doc)
    if stars:
        print(f"[sort_stars] copied {len(stars)} existing star ratings")
    return doc


def set_stars(path: str, stars: int) -> None:
    """Set (1-5) or clear (0) one photo's sorting stars."""
    stars = int(stars)
    if not 0 <= stars <= 5:
        raise ValueError("stars must be 0-5")
    if not path:
        return
    with _lock:
        doc = _load()
        if stars == 0:
            doc["stars"].pop(path, None)
        else:
            e: dict = {"stars": stars, "rated_at": time.time()}
            try:
                from photo_identity import fingerprint as _fp
                fp = _fp(path)
                if fp:
                    e["fp"] = fp
                    e["size"] = os.path.getsize(path)
            except Exception:
                pass
            doc["stars"][path] = e
        doc["_saved"] = time.strftime("%Y-%m-%d %H:%M")
        _write(doc)


def stars_for_paths(paths: list) -> dict:
    """{path: stars} for every starred photo among `paths` — exact path
    first, then content fingerprint (a star made on the SD card follows the
    photo once it's copied off)."""
    with _lock:
        raw = _load()["stars"]
    out, misses = {}, []
    for p in paths:
        e = raw.get(p)
        if e and int(e.get("stars", 0)) > 0:
            out[p] = int(e["stars"])
        else:
            misses.append(p)
    by_fp = {e["fp"]: int(e["stars"]) for e in raw.values() if e.get("fp")}
    if misses and by_fp:
        sizes = {e.get("size") for e in raw.values() if e.get("fp")}
        import photo_identity
        for p in misses:
            try:
                if None not in sizes and os.path.getsize(p) not in sizes:
                    continue
            except OSError:
                continue
            fp = photo_identity.fingerprint(p)
            if fp and fp in by_fp:
                out[p] = by_fp[fp]
    return out


def all_stars() -> dict:
    """{path: stars} for every starred path."""
    with _lock:
        return {p: int(e["stars"]) for p, e in _load()["stars"].items()
                if int(e.get("stars", 0)) > 0}
