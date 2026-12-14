"""Grader calibration, measured the standard way (2026-11-11).

Two jobs, shared by the app (routers/grading.py /api/calibration/*) and the
scripts (scripts/calibration_scorecard.py, scripts/rating_session.py):

SCORECARD — scorecard(quick) -> dict. Every number is held out by shoot-day
  (5-fold, a shoot-day never straddles folds):
    fitters     all-Mid baseline / shipped defaults / v2 (shipped) / v2 nested
                (its settings re-chosen inside each training fold) / ordinal
                logit. Balanced accuracy over classes with >= MIN_CLASS
                photos, quadratic weighted kappa, per-class recall, 95% CI
                resampling whole shoot-days.
    keeper      is P(keeper) honest? ECE + Brier + reliability table.
    oot         out-of-time: each shoot graded with lines fitted only on
                EARLIER shoots, i.e. what a brand-new shoot sees.
    retest      the photographer's own test-retest consistency (the ceiling).

RE-RATE — the rater protocol perceptual-quality studies use (ITU-R BT.500,
  ITU-T P.910): fixed reference photos first, then a blind repeat of earlier
  ratings. Answers go to cache/retest_ratings.json ({path: stars}); the
  original ratings are never touched. Finished sessions are archived to
  cache/retest_archive/ and later sessions skip those photos.
"""
from __future__ import annotations

import json
import os
import random
import threading
import time

import numpy as np

import accuracy as acc
from app_paths import cache_dir

MIN_CLASS = 10
GRID_S = (10.0, 25.0, 40.0)
GRID_M = (5.0, 10.0, 20.0)
MEANING = {5: "best of the shoot, portfolio", 4: "keeper, would deliver or post",
           3: "decent, nothing special", 2: "weak but not broken", 1: "reject, delete"}
_LOCK = threading.Lock()


def retest_path():
    return cache_dir() / "retest_ratings.json"


def _archive_dir():
    return cache_dir() / "retest_archive"


# ── helpers ──────────────────────────────────────────────────────────────────

def _bal(pred, true):
    ks = [k for k in (0, 1, 2) if (true == k).sum() >= MIN_CLASS]
    return acc.balanced_accuracy(pred, true, classes=ks)


def _classes(score, mid, strong):
    return np.where(score >= strong, 2, np.where(score >= mid, 1, 0))


def _bal_weights(y):
    w = np.ones(len(y))
    for k in np.unique(y):
        w[y == k] = len(y) / (len(np.unique(y)) * (y == k).sum())
    return w


def _f(x, nd=4):
    x = float(x)
    return round(x, nd) if np.isfinite(x) else None


# ── scorecard ────────────────────────────────────────────────────────────────

def _load():
    import master_judge as mj
    import ratings_store as rs
    rated_at = {r["path"]: r.get("rated_at") for r in rs.load_records()}
    rows = mj.collect_rows()
    paths = [r["path"] for r in rows]
    recs = [{"path": p, "stars": r["stars"], "score": r["score"], "rated_at": rated_at.get(p)}
            for p, r in zip(paths, rows)]
    stars = np.array([r["stars"] for r in rows], int)
    score = np.array([r["score"] for r in rows], float)
    true = np.array([acc.stars_to_class(s) for s in stars], int)
    groups = np.array([mj._shoot_day(p) for p in paths])
    return recs, stars, score, true, groups


def _v2(R, sq=25.0, mq=10.0):
    import rating_calibration as rc
    return rc.thresholds_from_records_v2(R, strong_q=sq, mid_q=mq)[:2]


def _nested_v2(R, groups_tr, score_tr, true_tr):
    import master_judge as mj
    inner = np.array(mj._group_folds(list(groups_tr), 3, 7))
    best, best_v = (25.0, 10.0), -1.0
    for sq in GRID_S:
        for mq in GRID_M:
            pred = np.zeros(len(R), int)
            for f in range(3):
                st, md = _v2([R[i] for i in np.flatnonzero(inner != f)], sq, mq)
                pred[inner == f] = _classes(score_tr[inner == f], md, st)
            v = _bal(pred, true_tr)
            if v > best_v:
                best, best_v = (sq, mq), v
    return _v2(R, *best)


FITTERS = ("all-Mid (baseline)", "defaults 0.60/0.41", "v2 (shipped)", "v2 nested", "ordinal logit")


def _cross_validate(recs, score, true, groups, seeds):
    import master_judge as mj
    n = len(recs)
    preds = {f: [] for f in FITTERS}
    pkeep = []
    for seed in seeds:
        folds = np.array(mj._group_folds(list(groups), 5, seed))
        P = {f: np.zeros(n, int) for f in FITTERS}
        pk = np.zeros(n)
        for f in range(5):
            tr, te = np.flatnonzero(folds != f), folds == f
            R = [recs[i] for i in tr]
            P["all-Mid (baseline)"][te] = 1
            P["defaults 0.60/0.41"][te] = _classes(score[te], 0.41, 0.60)
            st, md = _v2(R)
            P["v2 (shipped)"][te] = _classes(score[te], md, st)
            st, md = _nested_v2(R, groups[tr], score[tr], true[tr])
            P["v2 nested"][te] = _classes(score[te], md, st)
            m = acc.fit_ordinal_logit(score[tr], true[tr], sample_weight=_bal_weights(true[tr]), iters=600)
            P["ordinal logit"][te] = acc.predict_ordinal(m, score[te])[0]
            kb = acc.fit_ordinal_logit(score[tr], (true[tr] == 2).astype(int), n_classes=2, iters=600)
            pk[te] = acc.predict_ordinal(kb, score[te])[1][:, 1]
        for k in FITTERS:
            preds[k].append(P[k])
        pkeep.append(pk)
    return preds, np.mean(pkeep, axis=0)


def _out_of_time(recs, score, true, groups, min_test=10, min_train=100):
    def gdate(g):
        d = g.split("|")[-1]
        return d if len(d) == 10 else "9999-99-99"
    out = []
    for g in sorted(set(groups), key=gdate):
        te = groups == g
        if te.sum() < min_test:
            continue
        tr = np.array([gdate(x) < gdate(g) for x in groups])
        if tr.sum() < min_train:
            continue
        st, md = _v2([recs[i] for i in np.flatnonzero(tr)])
        p = _classes(score[te], md, st)
        folder, _, day = g.partition("|")
        out.append({"shoot": os.path.basename(folder) or folder, "folder": folder, "date": day or None,
                    "n": int(te.sum()), "n_train": int(tr.sum()),
                    "balanced": _f(_bal(p, true[te])), "agree": _f(acc.agreement(p, true[te])),
                    "qwk": _f(acc.weighted_kappa(true[te], p, 3))})
    return out


def scorecard(quick: bool = False, write_history: bool = True) -> dict:
    """Structured scorecard. Raises ValueError when there is too little data."""
    import master_judge as mj
    seeds = (0,) if quick else (0, 1, 2)
    nboot = 300 if quick else 1000
    t0 = time.time()
    recs, stars, score, true, groups = _load()
    if len(recs) < 50:
        raise ValueError(f"need at least 50 rated photos with a grade (have {len(recs)})")
    counts = {k: int((true == i).sum()) for i, k in enumerate(("Weak", "Mid", "Strong"))}
    preds, pkeep = _cross_validate(recs, score, true, groups, seeds)
    fitters = []
    for name, runs in preds.items():
        p0 = runs[0]
        lo, hi = acc.grouped_bootstrap_ci(lambda i: _bal(p0[i], true[i]), groups, n=nboot)
        rec = [np.mean([(p[true == k] == k).mean() for p in runs]) if (true == k).any() else np.nan
               for k in (0, 1, 2)]
        fitters.append({"name": name,
                        "balanced": _f(np.mean([_bal(p, true) for p in runs])),
                        "ci": [_f(lo), _f(hi)],
                        "qwk": _f(np.mean([acc.weighted_kappa(true, p, 3) for p in runs])),
                        "recall": {"Weak": _f(rec[0]), "Mid": _f(rec[1]), "Strong": _f(rec[2])},
                        "agree": _f(np.mean([acc.agreement(p, true) for p in runs]))})
    a, b = preds["defaults 0.60/0.41"][0], preds["v2 (shipped)"][0]
    dlo, dhi = acc.grouped_bootstrap_ci(lambda i: _bal(b[i], true[i]) - _bal(a[i], true[i]), groups, n=nboot)
    keep = (true == 2).astype(float)
    e, rows = acc.ece(pkeep, keep, 10)
    by = {f["name"]: f for f in fitters}
    st_all, md_all = _v2(recs)
    out = {
        "at": time.time(), "n": len(recs), "shoot_days": int(len(set(groups))), "counts": counts,
        "weak_measurable": counts["Weak"] >= MIN_CLASS,
        "spearman": _f(mj.spearman(score, stars)),
        "lines": {"strong": _f(st_all), "mid": _f(md_all)},
        "fitters": fitters,
        "v2_vs_defaults_ci": [_f(dlo), _f(dhi)],
        "tuning_optimism": _f(by["v2 (shipped)"]["balanced"] - by["v2 nested"]["balanced"]),
        "keeper": {"ece": _f(e), "brier": _f(acc.brier(pkeep, keep)),
                   "brier_base": _f(acc.brier(np.full_like(keep, keep.mean()), keep)),
                   "bins": [{"lo": lo_, "hi": hi_, "n": n, "said": _f(mp), "actual": _f(ob)}
                            for lo_, hi_, n, mp, ob in rows]},
        "oot": _out_of_time(recs, score, true, groups),
        "retest": retest_summary(),
        "seconds": round(time.time() - t0, 1), "quick": quick,
    }
    if write_history:
        try:
            with open(cache_dir() / "scorecard_history.jsonl", "a", encoding="utf-8") as fh:
                fh.write(json.dumps({"at": out["at"], "n": out["n"], "shoot_days": out["shoot_days"],
                                     "counts": counts, "spearman": out["spearman"],
                                     "fitters": {f["name"]: {"balanced": f["balanced"], "qwk": f["qwk"]}
                                                 for f in fitters},
                                     "ece_keeper": out["keeper"]["ece"],
                                     "retest": out["retest"]}) + "\n")
        except OSError:
            pass
    return out


def history(limit: int = 50) -> list:
    f = cache_dir() / "scorecard_history.jsonl"
    if not f.exists():
        return []
    out = []
    for line in f.read_text(encoding="utf-8").splitlines()[-limit:]:
        try:
            out.append(json.loads(line))
        except ValueError:
            pass
    return out


# ── re-rate session ──────────────────────────────────────────────────────────

def choose_retest(records: list, n: int, seed: int = 0, exclude=()) -> list:
    """Stratified by star (equal share per level, so the scarce levels are all
    tested), round-robin over folders so one shoot cannot dominate."""
    rng = random.Random(seed)
    ex = set(exclude)
    on_disk = [r for r in records if int(r.get("stars") or 0) > 0
               and r["path"] not in ex and os.path.exists(r["path"])]
    by_star: dict = {}
    for r in on_disk:
        by_star.setdefault(int(r["stars"]), []).append(r)
    levels = sorted(by_star)

    def spread(pool):
        folders: dict = {}
        for r in pool:
            folders.setdefault(os.path.dirname(r["path"]), []).append(r)
        for f in folders:
            rng.shuffle(folders[f])
        order = []
        while any(folders.values()):
            for f in sorted(folders):
                if folders[f]:
                    order.append(folders[f].pop())
        return order

    queues = {s: spread(by_star[s]) for s in levels}
    picked = []
    while len(picked) < n and any(queues.values()):
        for s in levels:
            if queues[s] and len(picked) < n:
                picked.append(queues[s].pop(0))
    rng.shuffle(picked)
    return [r["path"] for r in picked]


def choose_anchors(records: list, per_level: int = 2) -> dict:
    """{stars: [paths]}: on-disk photos closest to their level's median score."""
    out = {}
    for s in range(1, 6):
        rows = [r for r in records if int(r.get("stars") or 0) == s
                and isinstance(r.get("score"), (int, float)) and os.path.exists(r["path"])]
        if rows:
            med = float(np.median([r["score"] for r in rows]))
            out[s] = [r["path"] for r in sorted(rows, key=lambda r: abs(r["score"] - med))[:per_level]]
    return out


def consistency(first: dict, second: dict) -> dict | None:
    common = [p for p in second if p in first]
    if len(common) < 5:
        return None
    a = np.array([first[p] for p in common]); b = np.array([second[p] for p in common])
    ca = np.array([acc.stars_to_class(x) for x in a]); cb = np.array([acc.stars_to_class(x) for x in b])
    return {"n": len(common), "exact_star": _f(float((a == b).mean())),
            "within_one": _f(float((np.abs(a - b) <= 1).mean())),
            "star_qwk": _f(acc.weighted_kappa(a - 1, b - 1, 5)),
            "grade_agree": _f(float((ca == cb).mean())), "grade_qwk": _f(acc.weighted_kappa(ca, cb, 3))}


def _read_json(p) -> dict:
    try:
        return json.loads(p.read_text(encoding="utf-8")) if p.exists() else {}
    except (OSError, ValueError):
        return {}


def _archived() -> list:
    d = _archive_dir()
    return sorted(d.glob("retest_*.json")) if d.exists() else []


def _all_retests() -> dict:
    """Every blind re-rate answer, archived sessions first, current last."""
    merged: dict = {}
    for f in _archived():
        merged.update(_read_json(f))
    merged.update(_read_json(retest_path()))
    return merged


def retest_summary() -> dict | None:
    import ratings_store as rs
    return consistency(rs.load(), _all_retests())


def session(n: int = 50) -> dict:
    """The current re-rate session: same photos until it is finished/reset."""
    import ratings_store as rs
    records = rs.load_records()
    answers = _read_json(retest_path())
    archived = {p for f in _archived() for p in _read_json(f)}
    meta = cache_dir() / "retest_session.json"
    sess = _read_json(meta)
    paths = [p for p in sess.get("paths", []) if os.path.exists(p)]
    if not paths:
        paths = choose_retest(records, n, seed=len(_archived()), exclude=archived)
        tmp = meta.with_suffix(".tmp")
        tmp.write_text(json.dumps({"paths": paths, "created": time.time()}), encoding="utf-8")
        os.replace(tmp, meta)
    return {"paths": paths, "anchors": {str(k): v for k, v in choose_anchors(records).items()},
            "meaning": {str(k): v for k, v in MEANING.items()},
            "answers": {p: answers[p] for p in paths if p in answers},
            "done": sum(p in answers for p in paths), "sessions_archived": len(_archived()),
            "result": consistency(rs.load(), answers)}


def save_answer(path: str, stars: int) -> dict:
    meta = _read_json(cache_dir() / "retest_session.json")
    if path not in set(meta.get("paths", [])):
        raise ValueError("photo is not in the current re-rate session")
    if not 1 <= int(stars) <= 5:
        raise ValueError("stars must be 1-5")
    with _LOCK:
        answers = _read_json(retest_path())
        answers[path] = int(stars)
        tmp = retest_path().with_suffix(".tmp")
        tmp.write_text(json.dumps(answers, indent=1), encoding="utf-8")
        os.replace(tmp, retest_path())
    return {"done": sum(p in answers for p in meta["paths"]), "total": len(meta["paths"])}


def new_session() -> None:
    """Archive the current answers and forget the photo list, so the next
    session() draws photos not re-rated before."""
    with _LOCK:
        cur = retest_path()
        if _read_json(cur):
            d = _archive_dir(); d.mkdir(exist_ok=True)
            os.replace(cur, d / f"retest_{time.strftime('%Y%m%d-%H%M%S')}.json")
        try:
            (cache_dir() / "retest_session.json").unlink()
        except FileNotFoundError:
            pass
