"""The opt-in cloud LLM (src/cloud_llm.py) and the places it is wired in.

No test here touches the network: requests.post is replaced by a fake that
records each request body and answers from a script. What is locked:

* off means off — no request is made, and callers keep their local path
* the key never reaches the UI, only its last four characters
* structured output steps down (json_schema → json_object → none) on a 400
  instead of failing the call
* cloud and local Deep Grade grades never share a signature or a checkpoint
* a cloud Deep Grade that mostly failed raises (so the pipeline falls back to
  SigLIP) instead of writing 0.5 for every photo, and never checkpoints a
  placeholder
"""
from __future__ import annotations

import copy
import json
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
for _p in (str(ROOT / "src"), str(ROOT)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import cloud_llm  # noqa: E402


class _Resp:
    def __init__(self, status: int, body: dict):
        self.status_code = status
        self.ok = 200 <= status < 300
        self._body = body
        self.text = json.dumps(body)

    def json(self):
        return self._body


def _answer(text: str, cost: float = 0.0001) -> _Resp:
    return _Resp(200, {"model": "z-ai/glm-5.3-flash",
                       "choices": [{"message": {"content": text}}],
                       "usage": {"prompt_tokens": 800, "completion_tokens": 60,
                                 "cost": cost}})


@pytest.fixture
def fake_api(monkeypatch, tmp_path):
    """Cloud on, a fake key, isolated files, and a scripted transport."""
    monkeypatch.setenv("FIRSTCUT_CLOUD_LLM", "1")
    monkeypatch.setenv("FIRSTCUT_CLOUD_API_KEY", "sk-or-test-1234567890abcd")
    monkeypatch.setattr(cloud_llm, "CONFIG_PATH", tmp_path / "cloud_llm.json")
    monkeypatch.setattr(cloud_llm, "USAGE_PATH", tmp_path / "usage.jsonl")
    monkeypatch.setattr(cloud_llm, "_send_reasoning_switch", True)
    monkeypatch.setattr(cloud_llm.time, "sleep", lambda s: None)

    class _Api:
        def __init__(self):
            self.bodies: list = []
            self.script: list = []          # responses, consumed in order
            self.default = _answer('{"ok": true}')

        def post(self, url, json=None, headers=None, timeout=None):
            self.bodies.append(copy.deepcopy(json))
            assert headers["Authorization"].startswith("Bearer sk-or-test")
            return self.script.pop(0) if self.script else self.default

    api = _Api()
    import requests
    monkeypatch.setattr(requests, "post", api.post)
    return api


def test_off_makes_no_request(monkeypatch):
    monkeypatch.setenv("FIRSTCUT_CLOUD_LLM", "0")
    calls = []
    import requests
    monkeypatch.setattr(requests, "post", lambda *a, **k: calls.append(1))
    assert not cloud_llm.enabled()
    assert cloud_llm.engine_tag() == ""
    assert cloud_llm.chat([{"role": "user", "content": "hi"}]) is None
    assert calls == []


def test_on_without_a_key_is_off(monkeypatch, tmp_path):
    monkeypatch.setenv("FIRSTCUT_CLOUD_LLM", "1")
    monkeypatch.delenv("FIRSTCUT_CLOUD_API_KEY", raising=False)
    monkeypatch.setattr(cloud_llm, "CONFIG_PATH", tmp_path / "none.json")
    assert not cloud_llm.enabled()


def test_status_never_returns_the_key(fake_api):
    st = cloud_llm.public_status()
    assert st["active"] and st["key_hint"] == "…abcd"
    assert "sk-or-test" not in json.dumps(st)


def test_save_config_round_trip(monkeypatch, tmp_path):
    monkeypatch.delenv("FIRSTCUT_CLOUD_LLM", raising=False)
    monkeypatch.setattr(cloud_llm, "CONFIG_PATH", tmp_path / "cloud_llm.json")
    cloud_llm.save_config(enabled=True, api_key="  sk-or-saved-9999  ", model="z-ai/glm-5.4-flash")
    c = cloud_llm.config()
    assert c["enabled"] and c["api_key"] == "sk-or-saved-9999"
    assert c["model"] == "z-ai/glm-5.4-flash"
    assert cloud_llm.engine_tag() == "cloud:z-ai/glm-5.4-flash"


def test_chat_returns_text_and_logs_spend(fake_api):
    fake_api.default = _answer("<think></think>READY")
    assert cloud_llm.chat([{"role": "user", "content": "x"}], purpose="test") == "READY"
    body = fake_api.bodies[0]
    assert body["model"] == "anthropic/claude-haiku-5.5"
    assert body["provider"] == {"data_collection": "deny"}
    assert body["reasoning"] == {"effort": "low", "exclude": True}
    assert body["max_tokens"] >= 2000      # a 300 cap let hidden reasoning eat the answer
    u = cloud_llm.usage_summary()
    assert u["requests"] == 1 and u["cost_usd"] == pytest.approx(0.0001)


def test_json_schema_steps_down_on_400(fake_api):
    fake_api.script = [_Resp(400, {"error": {"message": "json_schema unsupported"}}),
                       _answer('{"a": 1}')]
    out = cloud_llm.chat([{"role": "user", "content": "x"}], json_schema={"type": "object"})
    assert out == '{"a": 1}'
    assert fake_api.bodies[0]["response_format"]["type"] == "json_schema"
    assert fake_api.bodies[1]["response_format"] == {"type": "json_object"}


def test_reasoning_switch_dropped_when_rejected(fake_api):
    fake_api.script = [_Resp(400, {"error": {"message": "reasoning not supported"}}),
                       _answer("fine")]
    assert cloud_llm.chat([{"role": "user", "content": "x"}]) == "fine"
    assert "reasoning" not in fake_api.bodies[1]
    assert cloud_llm._send_reasoning_switch is False


def test_http_error_returns_none_with_reason(fake_api):
    fake_api.default = _Resp(402, {"error": {"message": "Insufficient credits"}})
    assert cloud_llm.chat([{"role": "user", "content": "x"}]) is None
    assert "402" in cloud_llm.last_error() and "credits" in cloud_llm.last_error()


def test_images_are_shrunk_and_stripped(fake_api, tmp_path):
    from PIL import Image
    src = tmp_path / "big.jpg"
    Image.new("RGB", (3000, 2000), (120, 90, 60)).save(src)
    cloud_llm.chat([{"role": "user", "content": [
        {"type": "image_url", "image_url": {"url": f"file://{src}"}},
        {"type": "text", "text": "x"}]}])
    url = fake_api.bodies[0]["messages"][0]["content"][0]["image_url"]["url"]
    import base64, io
    im = Image.open(io.BytesIO(base64.b64decode(url.split(",", 1)[1])))
    assert max(im.size) == 768 and not im.info.get("exif")


def test_infer_matches_the_sidecar_shape(fake_api):
    fake_api.default = _answer("hello")
    assert cloud_llm.infer({"kind": "text", "messages": [], "max_tokens": 5}) == \
        {"ok": True, "text": "hello"}
    fake_api.default = _Resp(500, {})
    assert cloud_llm.infer({"kind": "text", "messages": []})["ok"] is False


def test_llama_compat_both_call_styles(fake_api):
    fake_api.default = _answer('{"verdict": "x"}')
    llm = cloud_llm.LlamaCompat()
    assert llm("prompt", grammar=object(), max_tokens=50)["choices"][0]["text"] == '{"verdict": "x"}'
    assert fake_api.bodies[-1]["response_format"]["type"] == "json_object"
    out = llm.create_chat_completion(messages=[{"role": "user", "content": "x"}])
    assert out["choices"][0]["message"]["content"] == '{"verdict": "x"}'


def test_local_llm_generate_goes_to_cloud_first(fake_api):
    import local_llm
    fake_api.default = _answer("from the cloud")
    assert local_llm.generate("pick one", system="sys") == "from the cloud"
    sys_msg = fake_api.bodies[0]["messages"][0]
    assert sys_msg["role"] == "system"
    assert sys_msg["content"][0]["text"] == "sys"
    assert sys_msg["content"][0]["cache_control"] == {"type": "ephemeral"}


def test_sidecar_infer_goes_to_cloud_first(fake_api, monkeypatch):
    import sidecar_client
    monkeypatch.setattr(sidecar_client, "ensure", lambda: pytest.fail("sidecar spawned"))
    fake_api.default = _answer("vision text")
    assert sidecar_client.infer({"kind": "vision", "messages": []}) == \
        {"ok": True, "text": "vision text"}


def test_jury_uses_cloud_without_caching_it(fake_api):
    import jury_engine
    assert isinstance(jury_engine._load_llm(), cloud_llm.LlamaCompat)
    assert jury_engine._llm is None


def test_grade_signature_separates_cloud_from_local(fake_api, monkeypatch):
    import pipeline_stages as ps
    cloud_sig = ps.grade_signature(scan_mode=False, deep_grade=True)
    assert cloud_sig.endswith("|deep+cloud:anthropic/claude-haiku-5.5")
    row = {"breakdown": {"_grade_sig": cloud_sig}}
    assert ps.row_is_reusable(row, scan_mode=False, deep_grade=True)
    monkeypatch.setenv("FIRSTCUT_CLOUD_LLM", "0")
    assert ps.grade_signature(scan_mode=False, deep_grade=True).endswith("|deep")
    assert not ps.row_is_reusable(row, scan_mode=False, deep_grade=True)
    # Fast grades are unaffected by the switch.
    assert ps.grade_signature(scan_mode=False, deep_grade=False).endswith("|full")


def _photos(tmp_path, n):
    from PIL import Image
    out = []
    for i in range(n):
        p = tmp_path / f"p{i}.jpg"
        Image.new("RGB", (1200, 800), (10 * i, 80, 140)).save(p)
        out.append(str(p))
    return out


def test_cloud_deep_grade_scores_in_parallel(fake_api, tmp_path):
    from qwen_vlm_grader import CloudVLMGrader
    fake_api.default = _answer(json.dumps({
        "Composition": 72, "Lighting": 65, "Narrative": 70,
        "Human/Culture": 60, "Technical": 80, "critique": "Strong diagonal."}))
    g = CloudVLMGrader()
    saved = []
    res = g.grade_images_scored(_photos(tmp_path, 5), mode="street",
                                on_batch=lambda b: saved.extend(b))
    assert len(res) == 5 and all(r.breakdown for r in res)
    assert len(saved) == 5
    assert g.device == "cloud"
    msgs = fake_api.bodies[0]["messages"]
    assert msgs[0]["role"] == "system"            # rubric first: cacheable prefix
    assert fake_api.bodies[0]["temperature"] == 0.0


def test_cloud_deep_grade_failure_raises_and_checkpoints_nothing(fake_api, tmp_path):
    from qwen_vlm_grader import CloudVLMGrader
    fake_api.default = _Resp(402, {"error": {"message": "Insufficient credits"}})
    saved = []
    with pytest.raises(RuntimeError, match="credits"):
        CloudVLMGrader().grade_images_scored(_photos(tmp_path, 4), mode="street",
                                             on_batch=lambda b: saved.extend(b))
    assert saved == []


# ── key at rest, budget, taste profile ───────────────────────────────────────

@pytest.mark.skipif(sys.platform != "win32", reason="DPAPI is Windows-only")
def test_saved_key_is_encrypted_on_disk(monkeypatch, tmp_path):
    monkeypatch.delenv("FIRSTCUT_CLOUD_LLM", raising=False)
    monkeypatch.setattr(cloud_llm, "CONFIG_PATH", tmp_path / "cloud_llm.json")
    cloud_llm.save_config(enabled=True, api_key="sk-or-v1-secret-value-9876")
    raw = (tmp_path / "cloud_llm.json").read_text(encoding="utf-8")
    assert "secret-value" not in raw and '"dpapi"' in raw
    assert cloud_llm.config()["api_key"] == "sk-or-v1-secret-value-9876"
    assert cloud_llm.public_status()["key_encrypted"] is True


@pytest.mark.skipif(sys.platform != "win32", reason="DPAPI is Windows-only")
def test_plaintext_key_from_older_file_is_sealed_on_read(monkeypatch, tmp_path):
    monkeypatch.delenv("FIRSTCUT_CLOUD_LLM", raising=False)
    cfg = tmp_path / "cloud_llm.json"
    cfg.write_text(json.dumps({"enabled": True, "api_key": "sk-or-v1-legacy-plain-1111"}))
    monkeypatch.setattr(cloud_llm, "CONFIG_PATH", cfg)
    monkeypatch.setattr(cloud_llm, "_file_cache", (0.0, None, {}))
    assert cloud_llm.config()["api_key"] == "sk-or-v1-legacy-plain-1111"
    assert "legacy-plain" not in cfg.read_text(encoding="utf-8")


def test_redact_scrubs_keys():
    assert "abc" not in cloud_llm.redact("Bearer sk-or-v1-abcdefghijk failed")


def test_error_messages_never_carry_the_key(fake_api):
    fake_api.default = _Resp(401, {"error": {"message": "bad key sk-or-test-1234567890abcd"}})
    assert cloud_llm.chat([{"role": "user", "content": "x"}]) is None
    assert "1234567890" not in cloud_llm.last_error()


def test_monthly_cap_stops_requests(fake_api, monkeypatch):
    monkeypatch.setenv("FIRSTCUT_CLOUD_MONTHLY_USD", "0.0002")
    monkeypatch.setattr(cloud_llm, "_month_cache", (0.0, None, 0.0))
    fake_api.default = _answer("ok", cost=0.0003)
    assert cloud_llm.chat([{"role": "user", "content": "x"}]) == "ok"
    assert cloud_llm.chat([{"role": "user", "content": "x"}]) is None
    assert "budget" in cloud_llm.last_error()
    assert len(fake_api.bodies) == 1


def test_cache_marker_dropped_when_rejected(fake_api, monkeypatch):
    monkeypatch.setattr(cloud_llm, "_send_cache_control", True)
    fake_api.script = [_Resp(400, {"error": {"message": "cache_control not supported"}}),
                       _answer("fine")]
    out = cloud_llm.chat([{"role": "system", "content": "rubric"},
                          {"role": "user", "content": "x"}])
    assert out == "fine"
    assert fake_api.bodies[1]["messages"][0] == {"role": "system", "content": "rubric"}
    assert cloud_llm._send_cache_control is False


def test_taste_profile_text_from_measured_numbers():
    import cloud_knowledge as ck
    text = ck.profile_text({"n": 100, "keep_share": 0.2, "maybe_share": 0.5,
                            "reject_share": 0.3, "aspects": [
                                {"aspect": "Composition", "gap": 0.3, "corr": 0.55},
                                {"aspect": "Human/Culture", "gap": 0.0, "corr": -0.02}]})
    assert "100 of this photographer's" in text and "20% of their rated frames" in text
    assert "Composition (decisive)" in text and "Human/Culture (barely matters)" in text
    assert ck.profile_text({}) == ""


def test_cloud_deep_grade_puts_taste_first(fake_api, tmp_path, monkeypatch):
    import cloud_knowledge
    monkeypatch.setattr(cloud_knowledge, "taste_profile", lambda: "PHOTOGRAPHER PROFILE — test")
    from qwen_vlm_grader import CloudVLMGrader
    fake_api.default = _answer(json.dumps({"Composition": 70, "Lighting": 60, "Narrative": 65,
                                           "Human/Culture": 50, "Technical": 75}))
    CloudVLMGrader().grade_images_scored(_photos(tmp_path, 1), mode="street")
    system_text = fake_api.bodies[0]["messages"][0]["content"][0]["text"]
    assert system_text.startswith("PHOTOGRAPHER PROFILE — test")


def test_no_local_warm_ahead_while_cloud_is_on(fake_api, monkeypatch):
    import server_impl
    import sidecar_client
    monkeypatch.setattr(server_impl, "_sidecar_last_warm", 0.0)
    monkeypatch.setattr(sidecar_client, "ensure", lambda: pytest.fail("local model warmed"))
    started = []
    monkeypatch.setattr(server_impl.threading, "Thread",
                        lambda *a, **k: started.append(k) or type("T", (), {"start": lambda s: None})())
    server_impl._sidecar_warm_on_browse()
    assert started == []


# ── cloud-only: local LLMs never load by default ─────────────────────────────

@pytest.fixture
def cloud_only_off(monkeypatch, tmp_path):
    """Production default with no key: cloud off, local LLMs not allowed."""
    monkeypatch.setenv("FIRSTCUT_CLOUD_LLM", "0")
    monkeypatch.setenv("FIRSTCUT_LOCAL_LLM", "0")
    monkeypatch.setattr(cloud_llm, "CONFIG_PATH", tmp_path / "none.json")
    import sidecar_client
    monkeypatch.setattr(sidecar_client, "_ensure", lambda: pytest.fail("local sidecar spawned"))


def test_local_llm_is_off_by_default(monkeypatch):
    monkeypatch.delenv("FIRSTCUT_LOCAL_LLM", raising=False)
    assert cloud_llm.local_llm_allowed() is False


def test_cloud_only_text_says_why_instead_of_loading(cloud_only_off):
    import local_llm
    assert local_llm.available() is False
    assert local_llm.generate("hi") is None
    assert "OpenRouter key" in (local_llm.last_skip_reason() or "")


def test_cloud_only_sidecar_never_spawns(cloud_only_off):
    import sidecar_client
    assert sidecar_client.ensure() is False
    j = sidecar_client.infer({"kind": "vision", "messages": []})
    assert j["ok"] is False and "cloud model" in j["error"]


def test_cloud_only_jury_critique_and_ollama(cloud_only_off):
    import jury_engine, critique_engine, local_llm
    assert jury_engine._load_llm() is None
    assert critique_engine.vision_available() is False
    assert critique_engine._check_ollama_available() is False
    assert local_llm._check_ollama_available() is False


def test_cloud_failure_does_not_fall_back_to_local(fake_api, monkeypatch):
    monkeypatch.setenv("FIRSTCUT_LOCAL_LLM", "0")
    import sidecar_client, local_llm
    monkeypatch.setattr(sidecar_client, "_ensure", lambda: pytest.fail("local sidecar spawned"))
    fake_api.default = _Resp(503, {})
    assert local_llm.generate("hi") is None
    assert sidecar_client.infer({"kind": "text", "messages": []})["ok"] is False


def test_local_switch_brings_local_back(monkeypatch, tmp_path):
    monkeypatch.setenv("FIRSTCUT_CLOUD_LLM", "0")
    monkeypatch.setenv("FIRSTCUT_LOCAL_LLM", "1")
    monkeypatch.setattr(cloud_llm, "CONFIG_PATH", tmp_path / "none.json")
    import sidecar_client
    called = []
    monkeypatch.setattr(sidecar_client, "_ensure", lambda: called.append(1) or False)
    sidecar_client.ensure()
    assert called == [1]


def test_empty_answer_is_reported_not_silent(fake_api):
    """2026-11-09: reasoning used the whole budget -> content null -> the caller
    printed 'no answer: None'. The reason must reach last_error."""
    fake_api.default = _Resp(200, {"choices": [{"finish_reason": "length",
                                                "message": {"content": None}}],
                                   "usage": {}})
    assert cloud_llm.chat([{"role": "user", "content": "x"}], purpose="test") is None
    assert "finish_reason=length" in (cloud_llm.last_error() or "")
