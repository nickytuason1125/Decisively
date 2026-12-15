"""Creative routes — moved verbatim from server_impl.py (Milestone 4 split).

Decorators retargeted app -> router; every bare name that used to live in
server_impl resolves lazily through the module __getattr__ below (PEP 562),
so request-time access always sees the fully-initialised app without
circular imports. FastAPI names are imported eagerly because decorator-time
evaluation (parameter defaults like Query(...)) runs at import.
"""
from fastapi import (
    APIRouter, Body, Depends, File, Form, HTTPException, Query, Request,
    Response, UploadFile,
)
from fastapi.responses import (
    FileResponse, HTMLResponse, JSONResponse, PlainTextResponse,
    StreamingResponse,
)
from starlette.concurrency import run_in_threadpool
from pydantic import BaseModel, Field, field_validator, validator, model_validator

from server_impl import (  # shared state & helpers
    Path, _BG_EXECUTOR, _CATALOG_PATH, _DATA_DIR, _load_used_cd_paths,
    _load_used_cd_paths_ordered, _save_used_cd_paths, asyncio,
    _load_saved_cd_paths, _record_saved_cd, _downloaded_paths, _record_download,
)
import json
import os

import plans as _plans

router = APIRouter()


def __getattr__(name):
    # Eager bindings above cover every static reference; this only serves
    # dynamic accesses (e.g. late-bound state added after the split).
    import server_impl as _si
    return getattr(_si, name)


def _run_in_mode_scope(fn, **kw):
    """Run a creative pipeline with its text calls routed to the model
    configured for this mode (cloud_llm.mode_scope); a no-op when none is set."""
    try:
        import cloud_llm as _cl
        scope = _cl.mode_scope(kw.get("mode"))
    except Exception:
        return fn(**kw)
    with scope:
        return fn(**kw)


def _pool_rows_on_disk(rows: list) -> list:
    """Keep only graded photos whose file still exists.

    Story and Contest choose from the whole graded library, which remembers
    photos that were moved or deleted since grading. Choosing one leaves a gap
    in the sequence ("copy failed"); measured 2026-12-15: 5 of 6 Story picks."""
    kept = [r for r in rows if r.get("path") and os.path.isfile(r["path"])]
    if len(kept) != len(rows):
        print(f"[cd] pool: skipped {len(rows) - len(kept)} graded photo(s) whose file is "
              f"gone (moved, deleted or on an unplugged drive)", flush=True)
    return kept


def _release_local_models_for_story() -> None:
    """Free GPU memory held by local grading models before Story's own GPU work.

    Only when VRAM is actually tight: an unconditional release forced a full
    SigLIP reload on the next grade. Cloud-only mode loads nothing here, so
    there is nothing to free, and the release itself imports torch."""
    try:
        import local_models as _lm
        if not _lm.allowed():
            return
        from grade_pipeline_v2 import release_grading_models
        _free_gb = _lm.free_vram_gb()
        if _free_gb is None or _free_gb < 2.5:
            release_grading_models()
    except Exception as _e_rel:
        print(f"[server] release_grading_models skipped: {_e_rel}")
        # A release failure must never leave stale GPU tensors resident before
        # Story Mode's own GPU work starts loading.
        try:
            from vram_manager import VRAMManager
            VRAMManager.purge_vram()
        except Exception:
            pass


@router.post("/api/creative-direction/expand-brief")
async def expand_brief(payload: dict):
    """Rewrite a low-context brief into a proper style brief via the local LLM.

    Keeps the user's goal, adds the craft context the parser and chooser need
    (light, mood, subject, constraints) WITHOUT inventing subjects or places.
    Falls back to a deterministic template expansion built from the parsed
    rule set when the LLM is unavailable — the button never dead-ends.
    """
    prompt = (payload.get("prompt") or "").strip()
    if not prompt:
        raise HTTPException(400, "Empty brief")
    expanded = None
    source = "fallback"
    try:
        import local_llm
        raw = local_llm.generate(
            f"User's short photo brief: '{prompt[:300]}'\n"
            "Rewrite it as ONE concise street-photography style brief (max 35 words) "
            "that keeps the user's goal and adds the missing craft context: light, "
            "mood, subject treatment, constraints. Do NOT invent subjects, places "
            "or events the user did not imply. Output only the rewritten brief.",
            system="You expand terse photo briefs into concise style briefs. Plain text only.",
            max_tokens=120,
            temperature=0.3,
        )
        if raw:
            expanded = raw.strip().strip('"').strip()
            source = "llm"
    except Exception as e:
        print(f"[cd] expand-brief LLM failed ({e}) — using template fallback", flush=True)
    if not expanded:
        from creative_director_agent import _keyword_rule_set
        rs = _keyword_rule_set(prompt)
        parts = [prompt]
        if rs.get("LIGHTING_MOOD") and rs["LIGHTING_MOOD"] != "neutral":
            parts.append(rs["LIGHTING_MOOD"])
        if rs.get("GEOMETRIC_PRIORITY") == "High":
            parts.append("strong geometry")
        if rs.get("HARD_FILTER_PEOPLE"):
            parts.append("no people")
        expanded = ", ".join(parts) + ", strong composition, clean visual storytelling"
        source = "template"
    return {"expanded": expanded, "source": source}


@router.post("/api/creative-direction/interpret")
async def interpret_brief(payload: dict):
    """Keyword-only preview of how the pipeline will read a brief.

    Runs the SAME tables as the pipeline's first-stage parser
    (creative_director_agent._keyword_rule_set) — no GGUF, no network, ~ms —
    so the brief editor can show 'will read as: …' live while the user types.
    The GGUF refinement pass may still add nuance at run time; this preview is
    the deterministic floor.
    """
    try:
        from photo_brief import build_brief, RECOMMENDED_KEYWORDS
        text = (payload.get("prompt") or "").strip()
        d = build_brief(text).to_dict()
        # The brief editor's quick-add chips render from here — one source of
        # truth shared with the parser, so a chip can never promise vocabulary
        # the pipeline ignores.
        d["recommended"] = RECOMMENDED_KEYWORDS
        return d
    except Exception as e:
        raise HTTPException(500, f"interpret failed: {e}")


@router.post("/api/creative-direction/stream", dependencies=[Depends(_plans.require("story"))])
async def creative_direction_stream(payload: dict):
    """
    SSE stream — Purist Creative Direction pipeline.

    Selects the best original captures for a 5-image Story Sequence.
    No pixel modification is performed. Output files are copies of originals.

    Payload:
        anchor_path  str  – reference image path (used for metadata only)
        folder_path  str  – base folder (locates Final_Portfolio output)
        style_prompt str  – style brief for the DeepSeek-R1 Agent Rule Set
        n_target     int  – target sequence length (5–10, default 7)
    """
    import json, numpy as _np

    anchor_path     = (payload.get("anchor_path") or "").strip()
    folder_path     = (payload.get("folder_path") or "").strip()
    style_prompt    = (payload.get("style_prompt") or "").strip()
    _remember_last_prompt(style_prompt)
    n_target        = int(payload.get("n_target", 7))
    n_target        = max(3, min(10, n_target))
    peg_image_hash  = (payload.get("peg_image_hash") or "").strip() or None
    mode            = (payload.get("mode") or "story").strip().lower()
    # Pinned images (2026-09-22): frames the user locked from the previous
    # build. They MUST reappear in this run, so they are stripped from the
    # avoid set (used-history + no-immediate-repeat would otherwise block
    # every pinned frame — they were auto-marked used last run).
    pinned_paths    = [p.strip() for p in (payload.get("pinned_paths") or [])
                       if isinstance(p, str) and p.strip()]
    if mode == "auto":
        try:
            from creative_director_agent import classify_mode
            mode = classify_mode(style_prompt)
        except Exception as _e_classify:
            print(f"[server] mode='auto' classification skipped ({_e_classify}) — defaulting to story")
            mode = "story"
    if mode not in ("story", "competition"):
        mode = "story"

    queue = asyncio.Queue()
    loop  = asyncio.get_running_loop()

    # Session context for EVERY other pipeline (2026-09-22): the brief and peg
    # this run received are stored so the JUDGE grading anchor, the mogco
    # story sequencer and vibe search reuse them. set_cd_brief() existed in
    # specvlm_pipeline since the beginning but was never called by anyone —
    # _CD_BRIEF was always "" and the brief silently never reached grading.
    try:
        import specvlm_pipeline as _spec
        _spec.set_cd_brief(style_prompt)
    except Exception as _e_spec:
        print(f"[blend] set_cd_brief skipped: {_e_spec}", flush=True)
    try:
        import blend_anchor as _bl
        _bl.set_session_context(style_prompt, peg_image_hash or "")
        print(f"[blend] session context set: brief='{style_prompt[:60]}' "
              f"peg={'yes' if peg_image_hash else 'no'}", flush=True)
    except Exception as _e_bl:
        print(f"[blend] session context set skipped: {_e_bl}", flush=True)

    def _push(msg: dict):
        loop.call_soon_threadsafe(queue.put_nowait, msg)

    def _progress(frac: float, desc: str):
        _push({"progress": round(frac, 3), "desc": desc})

    def _run():
        try:
            import numpy as np
            import json

            # Creative runs cannot checkpoint, so a resource pause must be
            # BOUNDED — and its reason must reach the user, not just crash.log.
            try:
                import siglip2_encoder as _s2e
                _s2e.set_pause_budget(180.0)
                _s2e.set_pause_notifier(lambda msg: _progress(0.05, msg))
            except Exception:
                pass

            # ── Fetch all graded images (Strong + Mid + Weak) ─────────────────
            _progress(0.01, "Loading graded images…")
            strong_paths:  list[str] = []
            embeddings:    list      = []
            scores:        list      = []
            aspect_scores: list      = []
            IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".tiff", ".tif", ".bmp"}

            # Tier 0: catalog.json — always-available grade cache written by frontend
            try:
                if _CATALOG_PATH.exists():
                    _cat = json.loads(_CATALOG_PATH.read_text(encoding="utf-8"))
                    _photos = _cat.get("photos", [])
                    # The WHOLE graded library, not just the open folder
                    # (2026-10-13: "not just OKA, there are hundreds of new
                    # pictures" — 527 graded JPN 2024 photos were invisible to
                    # stories while OKA was open). App output — Final_Portfolio
                    # / Story_ copies, cache sheets — is never a candidate.
                    import re as _re_out
                    _out_dir = _re_out.compile(
                        r"[\\/](Final_Portfolio|Story_[^\\/]*|cache|contact_sheets|thumbnails)[\\/]",
                        _re_out.I)
                    _photos = [p for p in _photos
                               if p.get("path") and not _out_dir.search(p["path"])]
                    _photos = [p for p in _photos if float(p.get("score", 0)) > 0]
                    _photos = _pool_rows_on_disk(_photos)
                    if _photos:
                        _photos.sort(key=lambda p: float(p.get("score", 0)), reverse=True)
                        strong_paths  = [p["path"]                          for p in _photos]
                        embeddings    = [np.zeros(1536, dtype=np.float32)   for _ in _photos]
                        scores        = [float(p.get("score", 0.5))         for p in _photos]
                        aspect_scores = [
                            p["breakdown"] if isinstance(p.get("breakdown"), dict)
                            else (json.loads(p["breakdown"]) if isinstance(p.get("breakdown"), str) else {})
                            for p in _photos
                        ]
                        _progress(0.02, f"Found {len(strong_paths)} graded images (catalog)")
            except Exception as _e:
                print(f"[cd] catalog.json read failed: {_e}")

            # Tier 1: LanceDB — primary source for embeddings; also fallback when catalog empty.
            # Always run to enrich embeddings even when catalog.json already provided paths —
            # catalog.json has no embeddings, so creative mode needs LanceDB for visual diversity.
            try:
                import lance_store as ls
                if strong_paths:
                    _lance_rows = ls.query_by_paths(strong_paths)
                else:
                    _lance_rows = ls.query_all(min_score=0.0)
                    if folder_path:
                        from pathlib import Path as _Path
                        fp = str(_Path(folder_path).resolve())
                        _lance_rows = [c for c in _lance_rows if c["path"].startswith(fp)]
                    _lance_rows = [c for c in _lance_rows if float(c.get("score", 0)) > 0]
                    _lance_rows = _pool_rows_on_disk(_lance_rows)
                if _lance_rows:
                    if not strong_paths:
                        # Catalog was empty — use LanceDB as primary source
                        _lance_rows.sort(key=lambda c: float(c.get("score", 0)), reverse=True)
                        strong_paths  = [c["path"]                                  for c in _lance_rows]
                        scores        = [float(c.get("score", 0.5))                 for c in _lance_rows]
                        aspect_scores = [
                            c["breakdown"] if isinstance(c.get("breakdown"), dict)
                            else (json.loads(c["breakdown"]) if isinstance(c.get("breakdown"), str) else {})
                            for c in _lance_rows
                        ]
                        embeddings = [np.array(c["embedding"], dtype=np.float32) for c in _lance_rows]
                        _progress(0.02, f"Found {len(strong_paths)} graded images (LanceDB)")
                    else:
                        # Catalog provided paths — enrich embeddings from LanceDB
                        _emb_map = {c["path"]: np.array(c["embedding"], dtype=np.float32) for c in _lance_rows}
                        embeddings = [_emb_map.get(p, np.zeros(1536, dtype=np.float32)) for p in strong_paths]
                        n_real = sum(1 for e in embeddings if np.any(e != 0))
                        print(f"[cd] Embeddings enriched from LanceDB: {n_real}/{len(embeddings)} real")
                        # Zero-embedding guard: catalog rows that missed in
                        # LanceDB carry zero vectors, on which centroid/dedup/
                        # diversity math silently degenerates (all sims = 0).
                        # Drop them and say so instead of pretending.
                        _keep = [i for i, e in enumerate(embeddings) if np.any(e != 0)]
                        if len(_keep) < len(embeddings):
                            _dropped = len(embeddings) - len(_keep)
                            _progress(0.03, f"Skipped {_dropped} photos without stored embeddings")
                            strong_paths  = [strong_paths[i] for i in _keep]
                            embeddings    = [embeddings[i] for i in _keep]
                            scores        = [scores[i] for i in _keep]
                            aspect_scores = [aspect_scores[i] for i in _keep]
            except Exception as e:
                print(f"[cd] LanceDB query failed: {e}")

            # Tier 2: Strong/ subfolder on disk (fallback when LanceDB is empty)
            if not strong_paths and folder_path:
                from pathlib import Path as _Path
                strong_dir = _Path(folder_path) / "Strong"
                if strong_dir.exists():
                    strong_paths = [
                        str(f) for f in sorted(strong_dir.iterdir())
                        if f.is_file() and f.suffix.lower() in IMAGE_EXTS
                    ]
                    embeddings = [np.zeros(1536, dtype=np.float32) for _ in strong_paths]
                    scores     = [0.75] * len(strong_paths)

            # Tier 3: Scan folder directly for any images (cap at 50)
            # Extension alone isn't enough — a renamed/truncated garbage file with a
            # .jpg suffix passes an extension check trivially. The graded paths above
            # (catalog.json / LanceDB) already went through grade_pipeline_v2's
            # early-exit technical gate, which is why this is the one candidate
            # source that needs its own readability check before it can end up
            # copied into the user's Final_Portfolio output.
            if not strong_paths and folder_path:
                from pathlib import Path as _Path
                fp = _Path(folder_path)
                if fp.exists():
                    candidates = sorted(
                        f for f in fp.iterdir()
                        if f.is_file() and f.suffix.lower() in IMAGE_EXTS
                    )
                    all_imgs = []
                    for f in candidates:
                        if len(all_imgs) >= 50:
                            break
                        try:
                            from PIL import Image as _Image
                            with _Image.open(f) as _im:
                                _im.verify()
                        except Exception:
                            print(f"[cd] Tier 3 folder scan: skipping unreadable file {f.name}")
                            continue
                        all_imgs.append(str(f))
                    if all_imgs:
                        strong_paths = all_imgs
                        embeddings   = [np.zeros(1536, dtype=np.float32) for _ in strong_paths]
                        scores       = [0.5] * len(strong_paths)
                        _progress(0.02, f"Using {len(strong_paths)} folder images (grade folder for better selection)")

            if not strong_paths:
                _push({"error": "No images found. Grade your folder first."})
                return

            _progress(0.03, f"Found {len(strong_paths)} images for creative direction")

            # ── Saved photos never come back (2026-10-13) ────────────────────
            # Unlike the rotation history, saved photos are removed from the
            # library BEFORE the pipeline sees it, so no starvation rescue,
            # FIFO retire or count top-up can resurrect them. Pinned photos are
            # the user's explicit override.
            #
            # A saved photo's DUPLICATES go too, with "duplicate" meaning what
            # the gallery shows: the same Similar Shots group (folder +
            # cluster_id), or a practically identical frame (cos > 0.97) the
            # grouping missed. The first version used a bare 0.90 cosine and
            # removed 72 of 78 unsaved OKA photos where only 51 shared a
            # group — 0.90 is "same kind of scene", not "same moment".
            _lib_total = len(strong_paths)
            _saved_excl = (0, 0)
            try:
                _SAVED_TWIN_SIM = 0.97
                _cl_of: dict = {}
                try:
                    from routers.misc import _load_catalog_cached as _lcc
                    for _r in (_lcc() or {}).get("photos", []):
                        _c = _r.get("cluster_id")
                        if _r.get("path") and _c is not None and _c >= 0:
                            _cl_of[str(Path(_r["path"]).resolve())] = (
                                os.path.normcase(str(Path(_r["path"]).resolve().parent)), _c)
                except Exception as _e_cl:
                    print(f"[cd] saved exclusion: no group data ({_e_cl})", flush=True)
                # Saved stories live beside each library folder, so scan every
                # folder the pool draws from, not only the open one.
                _lib_dirs = {str(Path(p).parent) for p in strong_paths}
                if folder_path:
                    _lib_dirs.add(folder_path)
                _saved_raw: set = set()
                for _d in _lib_dirs:
                    _saved_raw |= _load_saved_cd_paths(_d)
                _saved_raw |= _downloaded_paths()
                _saved_res = {str(Path(p).resolve()) for p in _saved_raw}
                _pin_res_s = {str(Path(p).resolve()) for p in pinned_paths}
                _res = [str(Path(p).resolve()) for p in strong_paths]
                _drop = {i for i, r in enumerate(_res)
                         if r in _saved_res and r not in _pin_res_s}
                _n_exact = len(_drop)
                _saved_groups = {_cl_of[_res[i]] for i in _drop if _res[i] in _cl_of}
                for i, r in enumerate(_res):
                    if i not in _drop and r not in _pin_res_s                             and _cl_of.get(r) in _saved_groups:
                        _drop.add(i)
                _sv = [i for i in range(len(_res))
                       if _res[i] in _saved_res and np.any(embeddings[i] != 0)]
                if _sv:
                    _sm = np.stack([np.asarray(embeddings[i], dtype=np.float32) for i in _sv])
                    _sm /= np.linalg.norm(_sm, axis=1, keepdims=True) + 1e-9
                    for i, e in enumerate(embeddings):
                        if i in _drop or _res[i] in _pin_res_s or not np.any(e != 0):
                            continue
                        v = np.asarray(e, dtype=np.float32)
                        v = v / (np.linalg.norm(v) + 1e-9)
                        if float((_sm @ v).max()) > _SAVED_TWIN_SIM:
                            _drop.add(i)
                if _drop:
                    _keep = [i for i in range(len(strong_paths)) if i not in _drop]
                    strong_paths  = [strong_paths[i] for i in _keep]
                    embeddings    = [embeddings[i] for i in _keep]
                    scores        = [scores[i] for i in _keep] if scores else scores
                    aspect_scores = ([aspect_scores[i] for i in _keep]
                                     if aspect_scores else aspect_scores)
                    _twins = len(_drop) - _n_exact
                    _saved_excl = (_n_exact, _twins)
                    print(f"[cd] saved exclusion: {_n_exact} saved + {_twins} "
                          f"near-twin(s) removed, {len(strong_paths)} left", flush=True)
                    _progress(0.03, f"Skipping {_n_exact} already saved/downloaded photo(s)"
                                    + (f" and {_twins} duplicate(s) of them" if _twins else "")
                                    + f" — {len(strong_paths)} left")
            except Exception as _e_saved:
                import traceback as _tb_s
                print(f"[cd] saved exclusion CRASHED: {_e_saved!r}", flush=True)
                _tb_s.print_exc()
            if not strong_paths:
                _push({"error": "Every photo in your library is already saved or "
                                "downloaded. Forget an entry in Download history "
                                "(or delete a Story_ folder) to reuse its photos."})
                return

            # ── Release SigLIP-2 singleton before Creative Mode LLMs load ─────
            # ONLY when VRAM is actually tight — an unconditional release
            # forced a full SigLIP reload on the next grading action (model
            # ping-pong between tabs). The Story GGUF has an offload ladder
            # and can run on CPU when VRAM is free.
            _release_local_models_for_story()

            # ── Run pipeline ──────────────────────────────────────────────────
            from creative_director import run_creative_direction

            # The most recent generation's photos are NEVER eligible in the
            # next run — even if FIFO rotation would otherwise retire them —
            # so the sequence the user just downloaded cannot reappear in the
            # very next story.
            from server_impl import LAST_SEQUENCE as _last_seq
            print(f"[cd] no-immediate-repeat: LAST_SEQUENCE has "
                  f"{len(_last_seq)} path(s)", flush=True)
            avoid_paths = sorted(_load_used_cd_paths() | set(_last_seq))
            _pinned_res = {str(Path(p).resolve()) for p in pinned_paths}
            if _pinned_res:
                avoid_paths = [p for p in avoid_paths
                               if str(Path(p).resolve()) not in _pinned_res]
                print(f"[cd] pinned: {len(_pinned_res)} image(s) kept eligible: "
                      f"{[Path(p).name for p in pinned_paths]}", flush=True)

            result = _run_in_mode_scope(
                run_creative_direction,
                strong_paths      = strong_paths,
                embeddings        = embeddings,
                scores            = scores or None,
                aspect_scores_list= aspect_scores or None,
                anchor_path       = anchor_path,
                output_dir        = folder_path or str(
                    Path(anchor_path).parent if anchor_path else _DATA_DIR / "cache"
                ),
                style_prompt      = style_prompt,
                n_target          = n_target,
                avoid_paths       = avoid_paths,
                recent_paths      = sorted(_last_seq),
                progress          = _progress,
                peg_image_hash    = peg_image_hash,
                mode              = mode,
                pinned_paths      = pinned_paths,
            )

            # Auto-mark generated images as used so next generation picks different ones.
            # Explicit save (save-sequence) persists to Story_<ts>/; this just rotates the pool.
            if result.get("outputs"):
                new_used = {
                    o["source_path"] for o in result["outputs"]
                    if o.get("success") and o.get("source_path")
                }
                if new_used:
                    # FIFO append with timestamps: the pool retires OLDEST
                    # used frames first when it starves, so a saved story
                    # only returns after every other frame has had a turn.
                    from time import time as _now
                    entries = _load_used_cd_paths_ordered()
                    have = {e["path"] for e in entries}
                    entries += [{"path": p, "ts": _now()} for p in new_used if p not in have]
                    # Reset only when every currently-graded image has been
                    # used — comparing against the run's own pool size used
                    # to wipe history prematurely.
                    if set(strong_paths) and set(strong_paths) <= have | set(new_used):
                        entries = [{"path": p, "ts": _now()} for p in new_used]
                    _save_used_cd_paths(entries)
                    # Publish as the "most recent generation" for the
                    # no-immediate-repeat guard at the top of this handler.
                    import server_impl as _si
                    _si.LAST_SEQUENCE = sorted(new_used)

            # Rotation status for the UI: how many photos are set aside, how
            # many the no-immediate-repeat guard excludes, and how many were
            # actually eligible in this build's pool.
            try:
                import server_impl as _si_rot
                _sel = result.get("selection") or {}
                result["rotation"] = {
                    "used_total":         len(_load_used_cd_paths()),
                    "last_sequence":      len(_si_rot.LAST_SEQUENCE),
                    "pool_eligible":      _sel.get("pool_eligible"),
                    # The whole library, not what survived the saved
                    # exclusion — "6/6 eligible" hid 134 set-aside photos.
                    "pool_total":         _lib_total,
                    "saved_excluded":     _saved_excl[0],
                    "saved_dups_excluded": _saved_excl[1],
                    "recent_dup_dropped": _sel.get("recent_dup_dropped", 0),
                    "used_paths":         sorted(_load_used_cd_paths()),
                    "last_paths":         sorted(_si_rot.LAST_SEQUENCE),
                }
            except Exception as _e_rot:
                print(f"[cd] rotation status attach skipped: {_e_rot}", flush=True)

            _push({"done": True, "data": result})

        except Exception as exc:
            # A raw str(exc) ("name '_p' is not defined") is developer
            # detail, not a user message. Log the full traceback server-
            # side; push a readable line to the stream.
            import traceback as _tb
            _tb.print_exc()
            kind = type(exc).__name__
            _push({"error": f"The styling run crashed unexpectedly "
                            f"({kind}). The full traceback is in the "
                            f"server log."})
        finally:
            import gc as _gc
            # Release the run's resident models (CPU text encoder, vision
            # critic, 8B LLM) — they used to sit in RAM forever after the
            # build, which is the 4+ GB spike. FIRSTCUT_KEEP_CD_MODELS=1
            # opts out (faster back-to-back builds, permanently higher RAM).
            import os as _os
            if _os.environ.get("FIRSTCUT_KEEP_CD_MODELS", "") != "1":
                try:
                    from creative_director import release_creative_models
                    release_creative_models()
                except Exception as _e_rel:
                    print(f"[server] release_creative_models skipped: {_e_rel}", flush=True)
            _gc.collect()

    _BG_EXECUTOR.submit(_run)

    async def _event_stream():
        while True:
            try:
                msg = await asyncio.wait_for(queue.get(), timeout=10.0)
            except asyncio.TimeoutError:
                # Heartbeat comment: keeps the connection (and any proxy /
                # middleware) from silently swallowing the stream while a
                # long pipeline stage produces no messages.
                yield ": ping\n\n"
                continue
            yield f"data: {json.dumps(msg)}\n\n"
            if "done" in msg or "error" in msg:
                break

    return StreamingResponse(
        _event_stream(),
        media_type = "text/event-stream",
        headers    = {"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.post("/api/creative-direction/list-portfolio")
async def list_portfolio(payload: dict):
    """
    Return the list of stylized images in Final_Portfolio/ for a given folder.
    Body: { folder_path }
    """
    folder = (payload.get("folder_path") or "").strip()
    if not folder:
        return JSONResponse({"images": []})
    try:
        port_dir = Path(folder) / "Final_Portfolio"
        if not port_dir.is_dir():
            return JSONResponse({"images": []})
        IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp"}
        images = sorted(
            str(f) for f in port_dir.iterdir()
            if f.is_file() and f.suffix.lower() in IMAGE_EXTS
        )
        return JSONResponse({"images": images, "dir": str(port_dir)})
    except Exception as e:
        print(f"[cd/portfolio] list failed: {e}", flush=True)
        raise HTTPException(500, "Could not list the portfolio folder — see the server log for details.")


@router.post("/api/creative-direction/download-sequence")
async def download_sequence(payload: dict):
    """Zip a SAVED story sequence for the browser's Downloads folder.

    Body: { outputs: [{output_path, source_path, params, success}], base_dir }
    The zip contains the story's copies (in the user's chosen order) plus a
    manifest.json recording slot, role, source and reasoning — so the sequence
    is a self-contained artefact, not just a folder on disk.
    """
    import zipfile
    import tempfile
    from datetime import datetime

    outputs = payload.get("outputs") or []
    base_dir = (payload.get("base_dir") or "").strip()
    items = [o for o in outputs if o.get("success") and o.get("output_path")]
    if not items:
        raise HTTPException(400, "No saved sequence outputs to download")
    _record_download("story", [o.get("source_path") for o in items], "Story_Sequence.zip")

    zip_path = None
    try:
        # Build in a temp dir; the browser download is the deliverable.
        tmp = tempfile.mkdtemp(prefix="story_dl_")
        stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
        zip_path = Path(tmp) / f"Story_Sequence_{stamp}.zip"

        manifest = []
        with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_STORED) as zf:
            used: set = set()
            for i, o in enumerate(items):
                src = Path(o["output_path"])
                if not src.exists():
                    continue
                name = src.name
                stem, ext = src.stem, src.suffix
                k = 1
                while name in used:
                    name = f"{stem}_{k}{ext}"
                    k += 1
                used.add(name)
                zf.write(str(src), arcname=name)
                manifest.append({
                    "seq": i + 1,
                    "role": (o.get("params") or {}).get("role", "unknown"),
                    "filename": name,
                    "source_path": o.get("source_path", ""),
                })
            zf.writestr("manifest.json", json.dumps({
                "saved": datetime.now().isoformat(timespec="seconds"),
                "count": len(manifest),
                "sequence": manifest,
            }, indent=2))

        return FileResponse(
            str(zip_path),
            media_type="application/x-zip-compressed",
            filename=zip_path.name,
        )
    except HTTPException:
        raise
    except Exception as e:
        print(f"[cd] download-sequence failed: {e}", flush=True)
        if zip_path and zip_path.exists():
            try:
                zip_path.unlink()
            except Exception:
                pass
        raise HTTPException(500, f"Could not build the sequence zip: {e}")


@router.post("/api/creative-direction/save-sequence")
async def save_cd_sequence(payload: dict):
    """
    Copy stylized outputs to a timestamped Story folder and write a manifest.
    Marks the source images as used so they are excluded from future sequences.

    Body: { outputs: [{source_path, output_path, params, success}], base_dir: str }
    """
    import shutil
    from datetime import datetime

    outputs  = payload.get("outputs", [])
    base_dir = (payload.get("base_dir") or "").strip()

    successes = [o for o in outputs if o.get("success") and o.get("output_path")]
    if not successes:
        return JSONResponse({"ok": False, "error": "No successful outputs to save"})

    # Resolve base dir
    if not base_dir:
        base_dir = str(Path(successes[0]["output_path"]).parent.parent)
    # Trust-boundary check: base_dir arrives from the client; route it through
    # the same validator every other filesystem write in this codebase uses.
    from server_impl import _safe_dir_path as _safe_dir
    base_dir_p = _safe_dir(base_dir)

    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    story_dir = base_dir_p / f"Story_{timestamp}"
    story_dir.mkdir(parents=True, exist_ok=True)

    manifest = []
    ROLE_ORDER = ["opener", "subject", "detail", "contrast", "closer"]
    sorted_out = sorted(
        successes,
        key=lambda o: ROLE_ORDER.index(o.get("params", {}).get("role", "")) if o.get("params", {}).get("role", "") in ROLE_ORDER else 99
    )

    for i, item in enumerate(sorted_out):
        src = Path(item["output_path"])
        if not src.exists():
            continue
        role = item.get("params", {}).get("role", "unknown")
        dest = story_dir / f"{i+1:02d}_{role}_{src.name}"
        shutil.copy2(str(src), str(dest))
        manifest.append({
            "seq": i + 1,
            "role":        role,
            "source_path": item.get("source_path", ""),
            "output_path": str(dest),
            "score":       item.get("params", {}).get("mogco_objectives", {}).get("set_cohesion", 0),
        })

    import json as _j
    (story_dir / "manifest.json").write_text(_j.dumps(manifest, indent=2))

    # Zip straight into the user's Downloads folder, server-side. The old
    # frontend flow fetched a zip blob and anchor-clicked it — which silently
    # does nothing inside the WebView2 desktop window, so users never saw the
    # copy. The server has real filesystem access: write it directly.
    zip_path = None
    try:
        import zipfile as _zf
        _dl = Path(os.environ.get("USERPROFILE", str(Path.home()))) / "Downloads"
        _dl.mkdir(parents=True, exist_ok=True)
        zip_path = _dl / f"Story_Sequence_{timestamp}.zip"
        with _zf.ZipFile(zip_path, "w", _zf.ZIP_DEFLATED) as z:
            for f in sorted(story_dir.iterdir()):
                z.write(f, f.name)
        print(f"[server] save-sequence: zip → {zip_path}", flush=True)
    except Exception as _e_zip:
        print(f"[server] save-sequence: zip to Downloads failed: {_e_zip}", flush=True)

    # Mark source paths as used
    source_paths = {o["source_path"] for o in successes if o.get("source_path")}
    # ...and as SAVED: a permanent exclusion while story_dir exists.
    _record_download("story", sorted(source_paths), story_dir.name)
    try:
        _record_saved_cd(story_dir, source_paths)
    except Exception as _e_rec:
        print(f"[server] save-sequence: saved-store write failed: {_e_rec}", flush=True)
    from time import time as _now
    entries = _load_used_cd_paths_ordered()
    have = {e["path"] for e in entries}
    entries += [{"path": p, "ts": _now()} for p in source_paths if p not in have]
    _save_used_cd_paths(entries)
    # Save counts as "this story was just consumed" — the same no-immediate-
    # repeat guard as the generation endpoint covers the download path.
    import server_impl as _si
    _si.LAST_SEQUENCE = sorted(source_paths)

    return JSONResponse({
        "ok":        True,
        "story_dir": str(story_dir),
        "zip_path":  str(zip_path) if zip_path else None,
        "count":     len(manifest),
        "used_total": len(entries),
    })


# ── Saved briefs (2026-10-13) ─────────────────────────────────────────────────
# User: "allow me to also save my prompt so I don't need to be re-adding it
# over and over again." Stored server-side (not WebView localStorage) so it
# survives app restarts and WebView cache clears. `last` is the brief of the
# most recent story run and refills the box on the next launch.
_PROMPTS_FILE = _DATA_DIR / "cache" / "saved_prompts.json"
_MAX_SAVED_PROMPTS = 30


def _load_prompts() -> dict:
    try:
        d = json.loads(_PROMPTS_FILE.read_text(encoding="utf-8"))
        if isinstance(d, dict):
            return {"last": str(d.get("last") or ""),
                    "saved": [str(t) for t in d.get("saved", []) if str(t).strip()]}
    except Exception:
        pass
    return {"last": "", "saved": []}


def _write_prompts(d: dict) -> None:
    from server_impl import _atomic_write_text
    _PROMPTS_FILE.parent.mkdir(parents=True, exist_ok=True)
    _atomic_write_text(_PROMPTS_FILE, json.dumps(d, ensure_ascii=False, indent=2))


def _remember_last_prompt(text: str) -> None:
    text = (text or "").strip()
    if not text:
        return
    try:
        d = _load_prompts()
        if d["last"] != text:
            d["last"] = text
            _write_prompts(d)
    except Exception as e:
        print(f"[cd] last-prompt write skipped: {e}", flush=True)


@router.get("/api/creative-direction/prompts")
async def get_prompts():
    return JSONResponse(_load_prompts())


@router.post("/api/creative-direction/prompts")
async def update_prompts(payload: dict):
    """Body: {action: "save" | "delete", text}. Newest saved first, no repeats."""
    action = (payload.get("action") or "").strip()
    text = (payload.get("text") or "").strip()
    if action not in ("save", "delete") or not text:
        raise HTTPException(400, "Expected {action: save|delete, text}")
    if len(text) > 4000:
        raise HTTPException(400, "That brief is too long to save (4000 characters max).")
    d = _load_prompts()
    saved = [t for t in d["saved"] if t != text]
    if action == "save":
        saved.insert(0, text)
    d["saved"] = saved[:_MAX_SAVED_PROMPTS]
    _write_prompts(d)
    return JSONResponse(d)


@router.get("/api/downloads/history")
async def download_history():
    """Newest first. Each entry: {id, ts, kind, name, count, paths}."""
    from server_impl import _load_download_history
    hist = list(reversed(_load_download_history()))
    return JSONResponse({
        "entries": [{**e, "count": len(e.get("paths", []))} for e in hist],
        "total_photos": len({p for e in hist for p in e.get("paths", [])}),
    })


@router.post("/api/downloads/forget")
async def forget_download(payload: dict):
    """Body: {id} to forget one entry, or {all: true}. Forgotten photos can be
    picked for stories again (unless they are also in a saved Story_ folder)."""
    from server_impl import _forget_download
    if payload.get("all"):
        _forget_download(all_entries=True)
    elif payload.get("id"):
        _forget_download(str(payload["id"]))
    else:
        raise HTTPException(400, "Expected {id} or {all: true}")
    return await download_history()


@router.post("/api/creative-direction/clear-used")
async def clear_used_cd_paths():
    """Reset the used-image history so all photos are eligible again."""
    _save_used_cd_paths(set())
    return JSONResponse({"ok": True, "used_total": 0})


@router.get("/api/creative-direction/rotation-status")
async def rotation_status():
    """Rotation state for the Creative Director sidebar: used-history size,
    how many photos the no-immediate-repeat guard excludes, and the actual
    path lists so the picker can badge set-aside / just-used photos."""
    import server_impl as _si
    return JSONResponse({
        "used_total":    len(_load_used_cd_paths()),
        "used_paths":    sorted(_load_used_cd_paths()),
        "last_paths":    sorted(_si.LAST_SEQUENCE),
    })


@router.get("/api/creative-direction/used-count")
async def get_used_cd_count():
    """Return how many source images are currently excluded from future sequences."""
    return JSONResponse({"count": len(_load_used_cd_paths())})


