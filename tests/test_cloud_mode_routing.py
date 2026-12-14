"""Per-mode model routing: Story/Competition text calls may use their own model,
but photo grading (Deep Grade, niche detection) must always use the default."""
from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

import cloud_llm  # noqa: E402
import test_cloud_llm as _cl_tests  # noqa: E402

# Fixture reuse. Bound as an attribute, not `from ... import fake_api`: an imported
# name taken again as a test argument trips the pre-commit F811 check.
fake_api = _cl_tests.fake_api
_answer = _cl_tests._answer


MSG = [{"role": "user", "content": "x"}]


def _route(tmp_path, mapping):
    cloud_llm.save_config(mode_models=mapping)


def test_default_model_when_no_mode_scope(fake_api):
    _route(None, {"competition": "openai/gpt-6-luna"})
    cloud_llm.chat(MSG, purpose="text")
    assert fake_api.bodies[-1]["model"] == "anthropic/claude-haiku-5.5"


def test_competition_scope_uses_its_model(fake_api):
    _route(None, {"competition": "openai/gpt-6-luna"})
    with cloud_llm.mode_scope("competition"):
        cloud_llm.chat(MSG, purpose="text")
        cloud_llm.chat(MSG, purpose="verdict")
    assert [b["model"] for b in fake_api.bodies] == ["openai/gpt-6-luna"] * 2


def test_unrouted_mode_falls_back_to_default(fake_api):
    _route(None, {"competition": "openai/gpt-6-luna"})
    with cloud_llm.mode_scope("story"):
        cloud_llm.chat(MSG, purpose="text")
    assert fake_api.bodies[-1]["model"] == "anthropic/claude-haiku-5.5"


@pytest.mark.parametrize("purpose", ["deep_grade", "niche_detect"])
def test_photo_grading_is_never_rerouted(fake_api, purpose):
    _route(None, {"competition": "openai/gpt-6-luna", "story": "z-ai/glm-5.3-flash"})
    for mode in ("competition", "story"):
        with cloud_llm.mode_scope(mode):
            cloud_llm.chat(MSG, purpose=purpose)
    assert {b["model"] for b in fake_api.bodies} == {"anthropic/claude-haiku-5.5"}


def test_scope_restores_on_exit_and_nests(fake_api):
    _route(None, {"competition": "openai/gpt-6-luna", "story": "z-ai/glm-5.3-flash"})
    with cloud_llm.mode_scope("competition"):
        with cloud_llm.mode_scope("story"):
            assert cloud_llm.model_for("text") == "z-ai/glm-5.3-flash"
        assert cloud_llm.model_for("text") == "openai/gpt-6-luna"
    assert cloud_llm.model_for("text") == "anthropic/claude-haiku-5.5"


def test_scope_restores_after_an_exception(fake_api):
    _route(None, {"competition": "openai/gpt-6-luna"})
    with pytest.raises(RuntimeError):
        with cloud_llm.mode_scope("competition"):
            raise RuntimeError("boom")
    assert cloud_llm.model_for("text") == "anthropic/claude-haiku-5.5"


def test_grade_signature_engine_tag_ignores_mode_routing(fake_api):
    _route(None, {"competition": "openai/gpt-6-luna"})
    with cloud_llm.mode_scope("competition"):
        assert cloud_llm.engine_tag() == "cloud:anthropic/claude-haiku-5.5"


def test_save_config_clears_and_cleans_overrides(fake_api):
    _route(None, {"Competition": " openai/gpt-6-luna ", "story": ""})
    assert cloud_llm.public_status()["mode_models"] == {"competition": "openai/gpt-6-luna"}
    _route(None, {})
    assert cloud_llm.public_status()["mode_models"] == {}


def test_status_never_leaks_the_key_with_routing(fake_api):
    _route(None, {"competition": "openai/gpt-6-luna"})
    assert "sk-or-test" not in json.dumps(cloud_llm.public_status())
