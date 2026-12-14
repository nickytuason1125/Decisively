# Decisively

**AI photo culling for a faster workflow.**
Open a shoot and Decisively grades every frame, groups near-duplicates and sequences
your strongest shots, all on your own machine. It works for any kind of photography.

![Decisively welcome screen](docs/images/welcome.png)

## Features

- **Absolute grading.** Every photo is scored Strong, Mid or Weak on its own merit,
  never ranked against the rest of the batch.
- **Duplicate detection.** SigLIP-2 embeddings group near-identical frames and surface
  the best of each group.
- **Sequencing.** Multi-objective (NSGA-III) ordering builds a coherent edit from the
  frames you keep.
- **Learns your taste.** Your star ratings train a personal model that is only adopted
  if it beats the default grader on held-out shoots.
- **Private by default.** Grading runs fully offline. Optional cloud features are off
  unless you enable them and add your own key.
- **Keyboard-first.** Loupe (`E`), grid (`G`), rate (`1-5`), command palette (`Ctrl+K`).
- **Tells you when it loses its engine.** A banner appears if the local backend stops
  answering, and clears itself when it reconnects.

## Reliability

Measured on a Windows laptop with 16 GB RAM, using the repository's own scripts
(`scripts/reliability_check.py`, `scripts/benchmark.py`):

| Check | Result |
|---|---|
| Automated test suite | 1107 passed, 13 skipped |
| Reliability check (real pipeline, no mocks) | 11 / 11 passed |
| Repeat-run score drift | 0 |
| Corrupt file among good ones | skipped, run completes |
| Empty folder | finishes cleanly |
| Scan-mode cull, 100 photos | 36.9 s, 2.1 GB peak RAM |

## Architecture

- **Backend:** Python 3.12, FastAPI, LanceDB vector store.
- **Models:** SigLIP-2 embeddings, TOPIQ image quality, NIMA aesthetics (ONNX).
- **Frontend:** React, TypeScript, Vite, Tailwind.
- **Desktop shell:** pywebview, with an optional Tauri build.

See [architecture.md](architecture.md), [MODELS.md](MODELS.md) and [SECURITY.md](SECURITY.md).

## Getting started

Windows (Python 3.12, Node.js LTS and Git required):

```powershell
git clone https://github.com/nickytuason1125/Decisively.git
cd Decisively
.\Setup.bat
```

For a manual install, development workflow and build steps, see
[INSTALL.md](INSTALL.md) and [BUILD.md](BUILD.md).

## Tests

```powershell
python -m pytest tests -q
```

## Naming note

Decisively was previously called FirstCut and FrameGrade. Some internal identifiers
(the `FIRSTCUT_*` environment variables, the `com.firstcut.app` bundle id and the API
header) keep the old prefix so existing installs and scripts keep working.

## License

Source-available under the [Business Source License 1.1](LICENSE). You may read,
change and use it, including to cull your own photos for paid work. You may not
offer it as a hosted service or sell a competing product. Each version becomes
Apache 2.0 four years after release (2030-12-15 for this one).
Third-party components are listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
