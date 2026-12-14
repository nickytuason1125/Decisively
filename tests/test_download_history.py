"""Download history + people-filter guard (2026-10-13).

User: "it should have download history and know what pictures have been
downloaded so it doesn't duplicate." And: an Instagram brief with no
people words came back as a 2-photo story because the text model switched
the hard people filter on.
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))


def test_history_records_merges_and_forgets(tmp_path, monkeypatch):
    import server_impl as si
    monkeypatch.setattr(si, "_DOWNLOAD_HISTORY_FILE", tmp_path / "dl.json")
    si._record_download("photo", ["C:\\x\\a.jpg"])
    si._record_download("photo", ["C:\\x\\b.jpg", "C:\\x\\a.jpg"])   # same burst
    si._record_download("zip", ["C:\\x\\c.jpg"], "batch.zip")
    hist = si._load_download_history()
    assert [e["kind"] for e in hist] == ["photo", "zip"]
    assert hist[0]["paths"] == ["C:\\x\\a.jpg", "C:\\x\\b.jpg"]
    assert si._downloaded_paths() == {"C:\\x\\a.jpg", "C:\\x\\b.jpg", "C:\\x\\c.jpg"}
    si._forget_download(hist[1]["id"])
    assert si._downloaded_paths() == {"C:\\x\\a.jpg", "C:\\x\\b.jpg"}
    si._forget_download(all_entries=True)
    assert si._downloaded_paths() == set()


def test_record_never_raises_on_empty_or_bad_input(tmp_path, monkeypatch):
    import server_impl as si
    monkeypatch.setattr(si, "_DOWNLOAD_HISTORY_FILE", tmp_path / "dl.json")
    si._record_download("photo", [])
    si._record_download("photo", None)
    assert si._load_download_history() == []


def test_model_cannot_switch_on_people_filter(monkeypatch):
    import creative_director_agent as cda
    monkeypatch.setattr(cda, "_gguf_refine_rule_set", lambda *a, **k: {
        "HARD_FILTER_PEOPLE": True, "GEOMETRIC_PRIORITY": "Normal",
        "LIGHTING_MOOD": "calm", "EXCLUDE": ["people", "cars"]})
    rs = cda.generate_rule_set("Best sequences for continuity for images on my Instagram feed.")
    assert rs["HARD_FILTER_PEOPLE"] is False
    assert "people" not in rs["EXCLUDE"] and "cars" in rs["EXCLUDE"]
    assert rs["LIGHTING_MOOD"] == "calm"          # the model still refines mood


def test_brief_words_still_switch_on_people_filter():
    import creative_director_agent as cda
    assert cda.generate_rule_set("empty streets at dawn, no people")["HARD_FILTER_PEOPLE"] is True
