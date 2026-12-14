"""Files dropped onto the FirstCut window -> photos to preview (2026-10-04).

The page cannot see a dropped file's path (WebView2 hides it), so the window's
Python side receives the drop (pywebview `pywebviewFullPath`), filters it here
and hands the result to the page. Pure path logic, no pywebview import.
"""
from __future__ import annotations

import os

from raw_support import RAW_EXTS

IMAGE_EXTS = frozenset({
    ".jpg", ".jpeg", ".png", ".webp", ".tif", ".tiff",
    ".bmp", ".gif", ".heic", ".heif",
}) | frozenset(RAW_EXTS)


def _is_image(p: str) -> bool:
    return os.path.splitext(p)[1].lower() in IMAGE_EXTS


def resolve(paths: list) -> tuple:
    """(image paths, skipped count). See resolve_ex for the subfolder count.
    """
    images, skipped, _sub = resolve_ex(paths)
    return images, skipped


def resolve_ex(paths: list) -> tuple:
    """(image paths, skipped count, subfolders not opened). Folders expand to the images directly
    inside them (non-recursive, name-sorted, like Add Folder); drop order is
    kept; duplicates (case-insensitive on Windows) are removed; anything that
    is not an existing image file is counted as skipped. Folders found INSIDE a
    dropped folder are not opened (non-recursive) but are counted so the page
    can tell the user why a card/DCIM drop found nothing."""
    out: list = []
    seen: set = set()
    skipped = 0
    subfolders = 0

    def _add(p: str) -> None:
        key = os.path.normcase(os.path.normpath(p))
        if key not in seen:
            seen.add(key)
            out.append(p)

    for raw in paths or []:
        p = str(raw or "").strip()
        if not p:
            skipped += 1
            continue
        try:
            if os.path.isdir(p):
                entries = sorted(os.listdir(p), key=str.lower)
                for name in entries:
                    full = os.path.join(p, name)
                    if os.path.isfile(full) and _is_image(full):
                        _add(full)
                    elif os.path.isfile(full):
                        skipped += 1
                    elif os.path.isdir(full):
                        subfolders += 1
            elif os.path.isfile(p) and _is_image(p):
                _add(p)
            else:
                skipped += 1
        except OSError:
            skipped += 1
    return out, skipped, subfolders


def make_drop_handler(send):
    """Build the pywebview DOM drop callback. `send(js)` runs JavaScript in the
    page (window.evaluate_js). Items without pywebviewFullPath (dragged from a
    browser, not Explorer) are ignored; the page's picker fallback covers an
    all-empty drop."""
    import json

    def _on_drop(event):
        try:
            files = ((event or {}).get("dataTransfer") or {}).get("files") or []
            raw = [f.get("pywebviewFullPath") for f in files if isinstance(f, dict)]
            raw = [p for p in raw if p]
            if not raw:
                return
            # Tell the page a native drop is on its way BEFORE the (possibly
            # slow) stat walk, so its HTML fallback never opens the picker.
            try:
                send("window.__firstcutDropPending && window.__firstcutDropPending()")
            except Exception as exc:
                print(f"[drop] pending signal failed: {exc}", flush=True)
            images, skipped, subfolders = resolve_ex(raw)
            payload = json.dumps({"paths": images, "skipped": skipped,
                                  "subfolders": subfolders})
            send(f"window.__firstcutDropped && window.__firstcutDropped({payload})")
        except Exception as exc:   # never into pywebview's event thread
            print(f"[drop] handler failed: {exc}", flush=True)

    return _on_drop
