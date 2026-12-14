# FirstCut

**A local-first photo culling engine for street photographers.**
Open a folder, and FirstCut grades every frame, removes near-duplicates and
sequences your strongest shots, entirely on your own machine.

![FirstCut welcome screen](docs/images/welcome.png)

## Features

- **Absolute grading.** Every photo is scored as Strong, Mid or Weak from its own
  quality, never ranked against the rest of the batch.
- **Duplicate detection.** SigLIP-2 embeddings group near-identical frames and
  surface the best of each group.
- **Sequencing.** Multi-objective (NSGA-III) ordering builds a coherent edit from
  the frames you keep.
- **Learns your taste.** Star ratings feed a personal model that is only adopted
  if it beats the default grader on held-out shoots.
- **Private by default.** Grading runs fully offline. Optional cloud features are
  off unless you enable them and add your own key.
- **Keyboard-first.** Loupe (`E`), grid (`G`), rate (`1-5`), command palette (`Ctrl+K`).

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

See [architecture.md](architecture.md), [MODELS.md](MODELS.md) and
[SECURITY.md](SECURITY.md).

## Getting started

Windows (Python 3.12, Node.js LTS and Git required):

```powershell
git clone https://github.com/nickytuason1125/FirstCut.git
cd FirstCut
.\Setup.bat
```

For a manual install, development workflow and build steps, see
[INSTALL.md](INSTALL.md) and [BUILD.md](BUILD.md).

## Tests

```powershell
python -m pytest tests -q
```

## License

See [LICENSE](LICENSE). Third-party components are listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
