"""The warm encoder's ready handshake must work where there is no wrapper process.

On Windows the spawned pid is a launcher trampoline, so the ready marker's pid
must DIFFER from it. On Linux (the cloud worker) there is no wrapper: the
marker pid equals the spawned pid, and rejecting that meant the warm encoder
never became "ready", so every request reloaded a 3.7 GB model in a fresh
process.
"""
import json
import os
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

import siglip2_encoder as se  # noqa: E402


class _Proc:
    def __init__(self, pid):
        self.pid = pid

    def poll(self):
        return None


def _marker(tmp_path, monkeypatch, pid):
    monkeypatch.setenv("FIRSTCUT_DATA_DIR", str(tmp_path))
    (tmp_path / "encode_worker.ready.json").write_text(
        json.dumps({"pid": pid, "ts": time.time()}), encoding="utf-8")


def test_same_pid_is_ready_when_no_wrapper_exists(tmp_path, monkeypatch):
    monkeypatch.setattr(se, "_spawn_has_wrapper_process", lambda: False)
    _marker(tmp_path, monkeypatch, os.getpid())
    assert se._warm_ready_wait(_Proc(os.getpid()), timeout_s=2.0) is True


def test_same_pid_is_still_rejected_when_a_wrapper_exists(tmp_path, monkeypatch):
    monkeypatch.setattr(se, "_spawn_has_wrapper_process", lambda: True)
    _marker(tmp_path, monkeypatch, os.getpid())
    assert se._warm_ready_wait(_Proc(os.getpid()), timeout_s=0.6) is False
