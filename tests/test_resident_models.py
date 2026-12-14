"""Resident models on the cloud worker (FIRSTCUT_RESIDENT_MODELS=1).

The laptop runs detection and quality scoring in throwaway subprocesses (a
Windows GPU-crash guard), which reloads both models on every grade. The cloud
worker keeps them loaded in its own process instead. These tests pin that the
switch changes WHERE the work runs, never WHAT it returns, and that the laptop
default is untouched.
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

import grade_pipeline_v2 as gp  # noqa: E402
import iqa_worker  # noqa: E402
import detect_worker  # noqa: E402


PATHS = ["/x/a.jpg", "/x/b.jpg"]
PAYLOAD = {
    "subject_sharpness": {"/x/a.jpg": 0.9},
    "breakdowns": [{"Technical": 0.5}, {"Technical": 0.6}],
    "composition_overrides": {},
    "chiaroscuro_flags": {},
    "person_detected": {"/x/a.jpg": True},
    "subject_bboxes": {},
}


@pytest.fixture
def no_subprocess(monkeypatch):
    import win_job

    def _boom(*a, **k):
        raise AssertionError("a subprocess was started")
    monkeypatch.setattr(win_job, "run", _boom)
    monkeypatch.setattr(win_job, "popen", _boom)


def _iqa(**kw):
    return gp._iqa_via_subprocess(PATHS, np.zeros((2, 4), np.float32), None,
                                  np.zeros(2, np.float32), None, None, None, None)


def test_resident_flag_reads_the_environment(monkeypatch):
    monkeypatch.delenv("FIRSTCUT_RESIDENT_MODELS", raising=False)
    assert gp._resident_models() is False
    monkeypatch.setenv("FIRSTCUT_RESIDENT_MODELS", "1")
    assert gp._resident_models() is True


def test_resident_iqa_runs_in_process_with_the_same_result_shape(monkeypatch, no_subprocess):
    monkeypatch.setenv("FIRSTCUT_RESIDENT_MODELS", "1")
    seen = {}

    def fake_score(**kw):
        seen.update(kw)
        return np.array([0.4, 0.7], np.float32), dict(PAYLOAD)
    monkeypatch.setattr(iqa_worker, "score", fake_score)
    out = _iqa()
    assert seen["image_paths"] == PATHS
    assert list(out["quality"]) == pytest.approx([0.4, 0.7])
    assert list(out["tech"]) == pytest.approx([0.4, 0.7])
    for k in ("breakdowns", "composition_overrides", "chiaroscuro_flags",
              "person_detected", "subject_bboxes", "subject_sharpness"):
        assert out[k] == PAYLOAD[k]


def test_laptop_default_still_uses_the_subprocess(monkeypatch):
    monkeypatch.delenv("FIRSTCUT_RESIDENT_MODELS", raising=False)
    import win_job
    called = {}

    def fake_run(cmd, **k):
        called["cmd"] = cmd
        raise RuntimeError("stop here")
    monkeypatch.setattr(win_job, "run", fake_run)
    monkeypatch.setattr(iqa_worker, "score", lambda **k: pytest.fail("ran in-process"))
    with pytest.raises(RuntimeError):
        _iqa()
    assert "iqa_worker.py" in " ".join(map(str, called["cmd"]))


def test_resident_phase_a_runs_in_process_and_is_reused(monkeypatch, no_subprocess):
    monkeypatch.setenv("FIRSTCUT_RESIDENT_MODELS", "1")
    monkeypatch.setenv("FIRSTCUT_PHASE_A_MIN_FREE_GB", "0")
    monkeypatch.setattr(detect_worker, "detect_slices", lambda slices: [
        {"paths": list(sl), "person_detected": {p: True for p in sl},
         "subject_bboxes": {}, "subject_sharpness": {p: 0.8 for p in sl}} for sl in slices])
    try:
        gp._phase_a_start(PATHS)
        hit = gp._phase_a_lookup(PATHS)
        assert hit is not None
        assert hit["subject_sharpness"] == {p: 0.8 for p in PATHS}
    finally:
        gp._phase_a_reset()


def test_resident_phase_a_failure_falls_back_cleanly(monkeypatch, no_subprocess):
    monkeypatch.setenv("FIRSTCUT_RESIDENT_MODELS", "1")
    monkeypatch.setenv("FIRSTCUT_PHASE_A_MIN_FREE_GB", "0")

    def boom(slices):
        raise RuntimeError("detector broke")
    monkeypatch.setattr(detect_worker, "detect_slices", boom)
    try:
        gp._phase_a_start(PATHS)
        assert gp._phase_a_lookup(PATHS) is None     # iqa then detects itself
    finally:
        gp._phase_a_reset()


def test_quality_model_is_kept_only_when_resident(monkeypatch):
    import vision_grading_heads as vgh
    released = []
    monkeypatch.setattr(vgh, "release_iqa_models", lambda: released.append(1))
    monkeypatch.setenv("FIRSTCUT_RESIDENT_MODELS", "1")
    gp._release_iqa_after_run()
    assert released == []
    monkeypatch.delenv("FIRSTCUT_RESIDENT_MODELS")
    gp._release_iqa_after_run()
    assert released == [1]


def test_worker_turns_resident_models_on():
    src = (Path(__file__).resolve().parent.parent / "cloud" / "modal_grader.py").read_text(encoding="utf-8")
    assert '"FIRSTCUT_RESIDENT_MODELS": "1"' in src
