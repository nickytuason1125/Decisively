"""runtime_config picks a provider from a list; no model is ever loaded here."""
import builtins
import json
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))
import runtime_config as rc  # noqa: E402

ALL_GPU = ["CUDAExecutionProvider", "DmlExecutionProvider", "CPUExecutionProvider"]


def test_prefers_the_first_gpu_in_order(monkeypatch):
    monkeypatch.delenv("FIRSTCUT_FORCE_CPU", raising=False)
    info = rc.select_providers(available=ALL_GPU)
    assert info["providers"] == ["CUDAExecutionProvider", "DmlExecutionProvider", "CPUExecutionProvider"]
    assert info["cpu_fallback"] is False and info["code"] is None


def test_directml_when_cuda_is_absent(monkeypatch):
    monkeypatch.delenv("FIRSTCUT_FORCE_CPU", raising=False)
    info = rc.select_providers(available=["DmlExecutionProvider", "CPUExecutionProvider"])
    assert info["selected"] == "DmlExecutionProvider"


def test_cpu_only_build_reports_206(monkeypatch):
    monkeypatch.delenv("FIRSTCUT_FORCE_CPU", raising=False)
    info = rc.select_providers(available=["CPUExecutionProvider"])
    assert info["providers"] == ["CPUExecutionProvider"]
    assert info["code"] == "206_CPU_FALLBACK_ACTIVE"
    assert "no GPU provider" in info["reason"]


def test_force_cpu_wins(monkeypatch):
    monkeypatch.setenv("FIRSTCUT_FORCE_CPU", "1")
    info = rc.select_providers(available=ALL_GPU)
    assert info["providers"] == ["CPUExecutionProvider"]
    assert info["reason"] == "FIRSTCUT_FORCE_CPU=1"


def test_missing_onnxruntime_degrades_instead_of_raising(monkeypatch):
    monkeypatch.delenv("FIRSTCUT_FORCE_CPU", raising=False)
    real_import = builtins.__import__

    def no_ort(name, *a, **k):
        if name == "onnxruntime":
            raise ImportError("not installed")
        return real_import(name, *a, **k)

    monkeypatch.setattr(builtins, "__import__", no_ort)
    info = rc.select_providers()
    assert info["selected"] == "CPUExecutionProvider"
    assert info["code"] == "206_CPU_FALLBACK_ACTIVE"
    assert "onnxruntime unavailable" in info["reason"]


def test_cli_prints_one_json_object(monkeypatch):
    script = Path(rc.__file__)
    out = subprocess.run([sys.executable, str(script), "--json"], capture_output=True, text=True,
                         env={"FIRSTCUT_FORCE_CPU": "1", "SYSTEMROOT": __import__("os").environ.get("SYSTEMROOT", "")},
                         timeout=60)
    assert out.returncode == 0
    assert json.loads(out.stdout)["code"] == "206_CPU_FALLBACK_ACTIVE"
