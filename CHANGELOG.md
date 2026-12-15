# Changelog

All notable changes to Decisively (formerly FirstCut). Format: [Keep a Changelog](https://keepachangelog.com).

## [Unreleased]
### Changed
- Stars no longer regrade photos. They are display, sort and filter marks only; the Strong /
  Mid / Weak buttons are what teach the grader. Existing star ratings are copied into the new
  star store on first read, so they keep teaching and stay visible. "Agrees with your grades"
  moved into the header's "…" menu.
- The app and its user-facing copy are named Decisively throughout (the `firstcut` command,
  `FIRSTCUT_*` variables, `firstcut://` links and data folder keep the old name).
- Gallery chrome reskinned toward Lightroom's cloud app: a slimmer header and a left rail.

### Added
- Command line (`firstcut-cli`) and MCP server: `quote`, `run`, `contest-pack`, `wallet`, `mcp`.
  Anything that can spend money needs an explicit `--max-spend`, checked before charging.
- Contest entries: shortlist against a contest's rules (size, aspect, watermark), then write the
  JPEGs and `submission.json` only after the photographer approves. Never submits.
- Pay-per-use client and website (`web/`): wallet dashboard, savings calculator, Aftershoot
  switch page, contest directory, phone grading page. The hosted API behind it is private and
  not deployed yet.
- Desktop sign-in (keychain), uploader, signed auto-update channels (`full`, `cpu-lite`),
  `206_CPU_FALLBACK_ACTIVE` when no GPU provider is usable, and `scripts/hardening_audit.py`.
- Cloud grading engine (`cloud/modal_grader.py`, `src/cloud_engine.py`): grades on a pay-per-use
  serverless GPU. Cloud-only by default: no vision model loads on this computer unless allowed.
- Cloud-only side features: Creative Director text search, the Director's brief ranking and the
  Close-Ups face panel run on the cloud worker (new `embed_text` and `detect_faces` endpoints).
  Cloud grades now return each photo's embedding, saved to LanceDB under the worker's encoder tag,
  so search and Story see cloud-graded photos. `/api/encoder/warm` no longer loads an encoder
  when the cloud engine is on. With the cloud off and local models off, these features say so
  instead of loading a model.
- Opening a folder (or uploading a reference photo) wakes the cloud worker in the background
  (new `warm` endpoint, at most once per 4 minutes). Measured after a wake: 3-photo grade 27 s
  instead of 57 s cold; text search 1.5 s instead of 33 s.
### Changed
- Cloud worker keeps its detection and quality models loaded between requests
  (`FIRSTCUT_RESIDENT_MODELS=1`, worker only; laptops still use throwaway subprocesses) and loads
  every model before a new container takes its first request. 100 photos, measured from the
  laptop: about 77 s → 18 s warm; grading on the worker 34 s → 12 s. Grades are identical: all
  100 scores matched the old path to six decimals across three runs.

### Added
- Accuracy tooling: `scripts/cloud_vs_local.py` and `reports/cloud_accuracy_report.md` compare
  cloud grades, local grades and your stars.

### Fixed
- Cloud client dropped every RAW photo without a word (it called a decoder API that does not
  exist). RAW now previews from the camera's embedded JPEG, upright. Unreadable photos are
  counted and named, and a folder that is mostly unreadable fails before anything is uploaded.
- `FIRSTCUT_CLOUD_ENGINE_PX` above 1280 was silently cut to 1280, so a larger preview size could be
  labelled one size and sent as another. The ceiling is now 2048, and `scripts/cloud_vs_local.py`
  refuses a size the client would change.
- With cloud grading on, the launch check no longer says "Grading needs 3.8 GB", and the RAM chip
  no longer flashes that warning at startup (`/api/models/status` now carries `cloud_engine`).
  Nothing AI loads locally then, so the local RAM floor does not apply.
- Cloud worker speed: no per-request recompile, warm encoder recognised on Linux, 100-photo
  requests with three in flight. Measured: 24 photos 283 s to 28 s warm on the worker; 100 photos
  from a cold start 159 s to 80 s through the app. The key check now fails closed, with a
  constant-time compare and a generic 401.

### Changed
- Repository hygiene: debug scripts, probe output and logs moved out of the
  tracked tree into a gitignored `scratch/` directory.
- `.gitignore` hardened against scratch artefacts (`_*.py`, `_*.json`, logs).

### Added
- `SECURITY.md` (threat model and reporting process).
- `CHANGELOG.md`.
- Dependabot configuration for pip, npm and cargo.
