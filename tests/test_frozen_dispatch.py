"""The installed engine must run helper scripts, `-c` probes and multiprocessing
children instead of relaunching the desktop app (2026-11-14)."""
import subprocess
import sys
from pathlib import Path

_ROOT = Path(__file__).resolve().parent.parent
_LAUNCHER = _ROOT / "src" / "local_launcher.py"


def _dispatch_src() -> str:
    s = _LAUNCHER.read_text(encoding="utf-8")
    return s[s.index("def _frozen_dispatch"):s.index("_frozen_dispatch()\n")]


def _run(tmp_path, argv, meipass):
    """Execute the dispatcher alone, pretending to be frozen."""
    code = ("import os, sys\nsys.frozen = True\n"
            f"sys._MEIPASS = {str(meipass)!r}\n"
            f"sys.argv = {['FirstCut.exe', *argv]!r}\n"
            + _dispatch_src() + "\n_frozen_dispatch()\nprint('FELL-THROUGH-TO-APP')\n")
    f = tmp_path / "harness.py"
    f.write_text(code, encoding="utf-8")
    return subprocess.run([sys.executable, str(f)], capture_output=True, text=True, timeout=60)


def test_runs_a_helper_script_with_its_args(tmp_path):
    s = tmp_path / "worker.py"
    s.write_text("import sys\nprint('WORKER', sys.argv[1:])\n", encoding="utf-8")
    r = _run(tmp_path, [str(s), "a", "b"], tmp_path)
    assert "WORKER ['a', 'b']" in r.stdout and "FELL-THROUGH" not in r.stdout, r.stdout + r.stderr


def test_finds_a_script_shipped_under_src(tmp_path):
    (tmp_path / "src").mkdir()
    (tmp_path / "src" / "encode_worker.py").write_text("print('ENCODE')\n", encoding="utf-8")
    r = _run(tmp_path, [str(tmp_path / "encode_worker.py")], tmp_path)
    assert "ENCODE" in r.stdout, r.stdout + r.stderr


def test_runs_dash_c_like_python(tmp_path):
    r = _run(tmp_path, ["-c", "print(6*7)"], tmp_path)
    assert r.stdout.strip().splitlines()[0] == "42" and "FELL-THROUGH" not in r.stdout


def test_no_args_starts_the_app(tmp_path):
    r = _run(tmp_path, [], tmp_path)
    assert "FELL-THROUGH-TO-APP" in r.stdout


def test_dispatch_runs_before_the_launcher_does_anything_else():
    s = _LAUNCHER.read_text(encoding="utf-8")
    call = s.index("\n_frozen_dispatch()\n")
    for later in ("from app_paths import", "def _resolve_root", "CreateMutexW", "_log("):
        assert call < s.index(later), later
