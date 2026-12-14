# -*- mode: python ; coding: utf-8 -*-
#
# FirstCut.spec
#
# Usage (run from the project root with venv active):
#   Windows:  pyinstaller FirstCut.spec
#   Mac:      pyinstaller FirstCut.spec
#
# Output lands in dist/FirstCut/
# The folder is self-contained — zip it and distribute.

import sys
from pathlib import Path

import os

ROOT = Path(".").resolve()
SRC  = str(ROOT / "src")

# ── Model set per engine flavor (2026-11-14) ────────────────────────────────
# FIRSTCUT_ENGINE_FLAVOR=cuda (default) | cpu — set by scripts/build_release.ps1
# and scripts/build_engine_cpu.py.
#
#  both    NIMA (models/onnx/nima.onnx) — part of EVERY grade's aesthetic axis;
#          it was missing from the bundle, so installed grades silently used
#          the weaker CLIP aesthetic. TOPIQ's weights (models/weight_cache,
#          staged by scripts/stage_weight_cache.py) — grading is offline, so
#          without them TOPIQ never loads on a fresh PC (42% of buckets moved).
#  cuda    the ONNX graphs. They are what the accuracy numbers were measured
#          on, and they peak at 1.2 GB instead of the torch path's 2.7 GB;
#          without them GPU installs ran the torch path, which is not
#          bit-identical (2 of 135 borderline grades moved). All three HF
#          tiers stay as the RAM ladder and torch fallback.
#  cpu     ONLY the 'low' tier: tier_select caps CPU machines at it
#          (_CPU_MAX_TIER), so high+mid were 5.3 GB that can never load.
FLAVOR = os.environ.get("FIRSTCUT_ENGINE_FLAVOR", "cuda").strip().lower()
assert FLAVOR in ("cuda", "cpu"), FLAVOR

_M = ROOT / "models"
MODEL_DATAS = [
    (str(_M / "siglip2_B_hf_fp16"),   "models/siglip2_B_hf_fp16"),
    (str(_M / "vision_probe"),        "models/vision_probe"),
    (str(_M / "dfine_nano"),          "models/dfine_nano"),
    (str(_M / "dpo_adapter"),         "models/dpo_adapter"),
    (str(_M / "ViT-B-32.pt"),         "models"),
    (str(_M / "face_detection_yunet_2023mar.onnx"), "models"),
    (str(_M / "onnx" / "nima.onnx"),  "models/onnx"),
    (str(_M / "weight_cache"),        "models/weight_cache"),
]
if FLAVOR == "cuda":
    MODEL_DATAS += [
        (str(_M / "siglip2_hf_fp16"),   "models/siglip2_hf_fp16"),
        (str(_M / "siglip2_L_hf_fp16"), "models/siglip2_L_hf_fp16"),
    ]
    # vision.onnx keeps its weights as external tensor files beside it; take
    # every file in models/onnx except the export-time NIMA Keras weights.
    MODEL_DATAS += [(str(f), "models/onnx") for f in sorted((_M / "onnx").iterdir())
                    if f.is_file() and f.name not in ("nima.onnx", "nima_ava_weights.hdf5")]
# pyiqa (TOPIQ) discovers its models by SCANNING its own package directory
# (pyiqa/models/__init__.py scandir → importlib). Inside the PYZ archive there
# is no directory, so `import pyiqa` failed in the frozen engine. "pyz+py"
# also writes the .py files to disk; collect_submodules/data_files make sure
# every scanned module and its config files are there.
from PyInstaller.utils.hooks import collect_data_files, collect_submodules
PYIQA_HIDDEN = collect_submodules("pyiqa")
PYIQA_DATAS = collect_data_files("pyiqa")

for _src, _ in MODEL_DATAS:
    assert Path(_src).exists(), f"missing model input for the {FLAVOR} engine: {_src}"

block_cipher = None

a = Analysis(
    [str(ROOT / "src" / "local_launcher.py")],
    pathex=[SRC, str(ROOT)],
    binaries=[],
    datas=[
        # Pre-built React frontend
        (str(ROOT / "frontend" / "dist"),  "frontend/dist"),
        # ML models — enumerated, NOT the whole directory.
        #
        # models/ is 22 GB and bundling it whole made the installer 22 GB. What
        # ships is what a first cull actually loads; the rest is either an
        # accelerator for hardware not every user has, a fallback for a
        # checkpoint that already ships, or an opt-in feature. All of it stays
        # on disk — this list decides what goes in the BUNDLE, nothing is
        # deleted, and model_registry already treats every one of them as
        # optional ("None of these is required to grade").
        #
        # Deliberately NOT bundled, with the reason each:
        #   siglip2/        7.1 GB  open_clip fp32 fallback for a checkpoint we
        #                           already ship, measured 10.3 GB peak - more
        #                           RAM than the path it backs up. Reachable
        #                           only via SIGLIP_ENC_USE_OC=1.
        #   onnx/           3.5 GB  CPU flavor only (onnx_enabled() is false on
        #                           CPU: 6.5-7.6 GB, 11-14 s/img). The CUDA
        #                           flavor DOES ship it now — see MODEL_DATAS.
        #   *Qwen*.gguf     3.1 GB  Deep Grade is already opt-in.
        #   LFM2.5-VL*.gguf 698 MB  ditto.
        #   _quarantine/    702 MB  quarantined artefacts, not a live path.
        #
        # 22 GB -> ~6.6 GB. The three encoder tiers all stay, so the RAM
        # degradation ladder is untouched: a weak machine still has somewhere
        # to fall back to, which is the one thing that must not become an
        # optional download.
        *MODEL_DATAS,   # per-flavor model set, see top of file
        *PYIQA_DATAS,
        # Python source modules (server.py lives at root)
        (str(ROOT / "server.py"),          "."),
        # server.py is a thin launcher: `from server_impl import app`. The app
        # itself, and the routers it mounts, live at the ROOT rather than in
        # src/, so bundling src/ does not reach them. Missing these is not a
        # degraded build, it is ModuleNotFoundError before the first pixel.
        (str(ROOT / "server_impl.py"),     "."),
        (str(ROOT / "routers"),            "routers"),
        # local_launcher.py imports suppress_console on line 13, BEFORE anything
        # else — it patches subprocess/multiprocessing so native children do not
        # flash a console window. Missing it is not a degraded build, it is a
        # ModuleNotFoundError on the first line that runs.
        (str(ROOT / "suppress_console.py"), "."),
        # Spawned as a real subprocess by routers/grading.py, by PATH, so the
        # file itself has to exist in the bundle — a hiddenimport is not enough.
        (str(ROOT / "grade_runner.py"),    "."),
        (str(ROOT / "grade_worker.py"),    "."),
        (str(ROOT / "src"),                "src"),
        # Pacing presets JSON
        (str(ROOT / "src" / "pacing_presets.json"), "src"),
        # Calibration fallback anchors. WITHOUT THIS a fresh install has no
        # anchors (cache/ is gitignored and never bundled), so _calibrate falls
        # back to batch-relative scoring — grading on a curve, where the same
        # photo is Weak or Strong depending on what it was culled alongside.
        (str(ROOT / "data" / "calibration_defaults.json"), "data"),
        # App icon
        (str(ROOT / "icon.ico"),           "."),
    ],
    hiddenimports=[
        # ── App modules ───────────────────────────────────────────────
        "server",
        "server_impl",
        # routers.mount_all() imports these INSIDE the function, deliberately,
        # so the app module is fully initialised before they bind. That is also
        # exactly the pattern PyInstaller's static scan cannot follow, so every
        # one has to be named. tests/test_packaging_spec.py discovers routers/
        # from disk and fails if a new one is added without being listed here.
        "routers",
        "routers.system", "routers.library", "routers.grading",
        "routers.creative", "routers.sequence", "routers.export",
        "routers.extras", "routers.misc",
        # Imported lazily inside request handlers and main(), same reason.
        "catalog_store",
        "system_check",
        # Imported lazily inside exif_reader, so PyInstaller's static scan
        # never sees it and the packaged build would return no RAW EXIF.
        "exifread",
        # NOTE: lightweight_analyzer, niche_engine, niche_classifier,
        # reference_bank and fast_io were listed here and do not exist in the
        # tree at all — deleted modules whose entries were never removed.
        # PyInstaller logged five ERRORs and carried on, so nothing ever
        # forced the question. tests/test_packaging_spec.py now checks it.
        # Helper processes. They are launched as [exe, "<name>.py", …] and run
        # by local_launcher._frozen_dispatch — never imported by the entry
        # point, so without naming them PyInstaller would not follow THEIR
        # imports (pyiqa/timm for TOPIQ, rawpy, onnxruntime) into the bundle.
        "grade_runner", "grade_worker",
        "encode_worker", "iqa_worker", "detect_worker", "raw_decode_pool",
        "grade_pipeline_v2", "vision_grading_heads", "nima_scorer",
        "pyiqa", *PYIQA_HIDDEN, "timm", "rawpy",
        "sequence_engine",
        "vlm_niche_detector",
        "editorial_renderer",
        "engine_utils",
        "model_loader",

        # ── FastAPI / ASGI stack ──────────────────────────────────────
        "fastapi", "fastapi.middleware.cors",
        "fastapi.staticfiles", "fastapi.responses",
        "starlette", "starlette.staticfiles",
        "uvicorn", "uvicorn.logging",
        "uvicorn.loops", "uvicorn.loops.auto",
        "uvicorn.protocols", "uvicorn.protocols.http",
        "uvicorn.protocols.http.auto",
        "uvicorn.protocols.websockets",
        "uvicorn.protocols.websockets.auto",
        "uvicorn.lifespan", "uvicorn.lifespan.on",
        "anyio", "httptools", "watchfiles", "websockets",

        # ── pywebview ─────────────────────────────────────────────────
        "webview",

        # ── Vision / ML ───────────────────────────────────────────────
        "cv2", "cv2.dnn",
        "PIL", "PIL.Image", "PIL.ImageDraw", "PIL.ImageFont",
        "numpy", "scipy", "scipy.spatial.distance",
        "sklearn", "sklearn.cluster", "sklearn.metrics.pairwise",
        "onnxruntime",
        "torch", "torchvision",
        "clip",

        # ── Misc ──────────────────────────────────────────────────────
        "fpdf", "fpdf.fpdf",
        "piexif",
        "tqdm",
        "joblib",
        "ftfy",
        "pydantic", "pydantic.v1",
    ],
    hookspath=[],
    runtime_hooks=[],
    excludes=[
        "gradio", "gradio_client",
        "matplotlib", "IPython", "notebook",
        "pytest", "tkinter._test",
        # NOT "unittest": torch imports it at startup (torch._dispatch.python →
        # unittest.mock). Excluding it made `import torch` fail in the frozen
        # engine, so the backend refused to start and nothing could grade.
        # tests/test_packaging_spec.py guards this.
    ],
    win_no_prefer_redirects=False,
    win_private_assemblies=False,
    cipher=block_cipher,
    noarchive=False,
    module_collection_mode={"pyiqa": "pyz+py"},
)

pyz = PYZ(a.pure, a.zipped_data, cipher=block_cipher)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="FirstCut",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,
    icon=str(ROOT / "icon.ico"),
    # argv_emulation enables Mac app bundle to receive dropped files
    argv_emulation=sys.platform == "darwin",
)

coll = COLLECT(
    exe,
    a.binaries,
    a.zipfiles,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name="FirstCut",
)

# On Mac, wrap in an .app bundle
if sys.platform == "darwin":
    app = BUNDLE(
        coll,
        name="FirstCut.app",
        icon=str(ROOT / "icon.ico"),
        bundle_identifier="com.firstcut.app",
        info_plist={
            "NSHighResolutionCapable": True,
            "NSCameraUsageDescription": "Camera access for photo import",
        },
    )
