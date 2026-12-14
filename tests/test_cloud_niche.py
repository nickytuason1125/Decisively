"""Cloud niche recommendation: closed-list answers only, never raises, falls back."""
import pytest
from PIL import Image
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

import cloud_llm
import cloud_niche


@pytest.fixture
def photos(tmp_path):
    out = []
    for i in range(3):
        p = tmp_path / f"p{i}.jpg"
        Image.new("RGB", (64, 48), (i * 40, 80, 120)).save(p)
        out.append(str(p))
    return out


@pytest.fixture
def cloud_on(monkeypatch):
    monkeypatch.setattr(cloud_llm, "enabled", lambda: True)
    monkeypatch.setattr(cloud_llm, "engine_tag", lambda: "cloud:test/model")
    calls = []

    def answer(text):
        def fake_chat(messages, **kw):
            calls.append((messages, kw))
            return text
        monkeypatch.setattr(cloud_llm, "chat", fake_chat)
    return answer, calls


def test_valid_slug_is_returned(photos, cloud_on):
    answer, calls = cloud_on
    answer('{"preset": "landscape", "confidence": 0.8, "runner_up": "travel_cultural", "why": "canyons"}')
    r = cloud_niche.detect(photos)
    assert r["preset"] == "landscape" and r["confidence"] == 0.8
    assert r["scores"] == {"landscape": 0.8, "travel_cultural": 0.2}
    assert r["engine"] == "cloud:test/model" and r["sampled"] == 3
    msgs, kw = calls[0]
    imgs = [c for c in msgs[1]["content"] if c["type"] == "image_url"]
    assert len(imgs) == 3, "one request carries every sampled photo"
    assert kw["read_timeout"] and kw["read_timeout"] <= 30, "the picker must not wait 120 s"


def test_unknown_slug_falls_back(photos, cloud_on):
    answer, _ = cloud_on
    answer('{"preset": "underwater_basket_weaving", "confidence": 0.9}')
    assert cloud_niche.detect(photos) is None


@pytest.mark.parametrize("raw", [None, "", "not json", '{"confidence": 1}'])
def test_bad_answers_fall_back(photos, cloud_on, raw):
    answer, _ = cloud_on
    answer(raw)
    assert cloud_niche.detect(photos) is None


def test_cloud_off_makes_no_request(photos, monkeypatch):
    monkeypatch.setattr(cloud_llm, "enabled", lambda: False)
    monkeypatch.setattr(cloud_llm, "chat", lambda *a, **k: pytest.fail("no request while off"))
    assert cloud_niche.detect(photos) is None


def test_encode_image_reads_raw_paths(monkeypatch, tmp_path):
    """A RAW path used to hit PIL.open and fail for every cloud feature."""
    import raw_support
    p = tmp_path / "x.rw2"
    p.write_bytes(b"not really raw")
    monkeypatch.setattr(raw_support, "load_rgb", lambda path, mode="RGB": (Image.new("RGB", (32, 32)), "preview"))
    assert cloud_llm.encode_image(str(p), 64).startswith("data:image/jpeg;base64,")
