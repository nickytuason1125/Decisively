"""drop_paths.resolve — what a drop onto the FirstCut window turns into."""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

import drop_paths as dp  # noqa: E402


def _touch(p: Path) -> str:
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_bytes(b"x")
    return str(p)


def test_keeps_images_in_drop_order_and_counts_the_rest(tmp_path):
    b = _touch(tmp_path / "b.ARW")
    a = _touch(tmp_path / "a.jpg")
    txt = _touch(tmp_path / "notes.txt")
    images, skipped = dp.resolve([b, txt, a])
    assert images == [b, a]
    assert skipped == 1


def test_folder_expands_non_recursively_sorted(tmp_path):
    d = tmp_path / "shoot"
    z = _touch(d / "z.jpg")
    a = _touch(d / "a.ARW")
    _touch(d / "sub" / "deep.jpg")          # not included: non-recursive
    _touch(d / "readme.md")                  # skipped
    images, skipped = dp.resolve([str(d)])
    assert images == [a, z]
    assert skipped == 1


def test_duplicates_removed_case_insensitively(tmp_path):
    a = _touch(tmp_path / "a.jpg")
    images, _ = dp.resolve([a, a.upper() if sys.platform == "win32" else a, str(tmp_path)])
    assert images == [a]


def test_missing_paths_are_skipped(tmp_path):
    images, skipped = dp.resolve([str(tmp_path / "gone.ARW"), "", "G:\\\\nope\\\\x.jpg"])
    assert images == []
    assert skipped == 3


def test_drop_handler_sends_resolved_paths_to_the_page(tmp_path):
    import json
    a = _touch(tmp_path / "a.ARW")
    sent = []
    handler = dp.make_drop_handler(sent.append)
    handler({"dataTransfer": {"files": [
        {"name": "a.ARW", "pywebviewFullPath": a},
        {"name": "x.txt", "pywebviewFullPath": str(tmp_path / "x.txt")},
        {"name": "nopath.jpg"},                       # no full path: ignored
    ]}})
    assert len(sent) == 2
    assert sent[0] == "window.__firstcutDropPending && window.__firstcutDropPending()"
    js = sent[1]
    assert js.startswith("window.__firstcutDropped && window.__firstcutDropped(")
    payload = json.loads(js[js.index("(") + 1: js.rindex(")")])
    assert payload == {"paths": [a], "skipped": 1, "subfolders": 0}


def test_drop_handler_never_raises(tmp_path):
    a = _touch(tmp_path / "a.ARW")
    handler = dp.make_drop_handler(lambda js: (_ for _ in ()).throw(RuntimeError("boom")))
    # reaches send(), which raises: must be swallowed
    handler({"dataTransfer": {"files": [{"name": "a.ARW", "pywebviewFullPath": a}]}})
    handler({"dataTransfer": None})
    handler({})


def test_subfolders_are_counted_not_opened(tmp_path):
    d = tmp_path / "DCIM"
    _touch(d / "100MSDCF" / "a.ARW")
    _touch(d / "101MSDCF" / "b.ARW")
    images, skipped, sub = dp.resolve_ex([str(d)])
    assert images == [] and skipped == 0 and sub == 2
    # the 2-tuple API is unchanged
    assert dp.resolve([str(d)]) == ([], 0)


def test_subfolders_with_photos_present(tmp_path):
    a = _touch(tmp_path / "a.jpg")
    _touch(tmp_path / "sub" / "x.jpg")
    images, _s, sub = dp.resolve_ex([str(tmp_path)])
    assert images == [a] and sub == 1


def test_handler_payload_carries_subfolders_and_pending_comes_first(tmp_path):
    import json
    d = tmp_path / "DCIM"
    _touch(d / "100MSDCF" / "a.ARW")
    sent = []
    dp.make_drop_handler(sent.append)({"dataTransfer": {"files": [
        {"pywebviewFullPath": str(d)}]}})
    assert "__firstcutDropPending" in sent[0]
    js = sent[1]
    assert json.loads(js[js.index("(") + 1: js.rindex(")")]) == {
        "paths": [], "skipped": 0, "subfolders": 1}


def test_pending_not_sent_when_no_path(tmp_path):
    sent = []
    dp.make_drop_handler(sent.append)({"dataTransfer": {"files": [{"name": "x.jpg"}]}})
    assert sent == []
