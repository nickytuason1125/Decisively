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

## Speed

With the cloud engine on, grading happens on a rented GPU in the cloud. Your computer only
makes small previews and uploads them, so no AI model loads on it. Measured 2026-12-15 from a
Windows laptop (16 GB RAM) on a home internet connection:

| Job | Time | Laptop memory |
|---|---|---|
| 895 photos (616 RAW), cloud worker running | 100 s (1.9 min per 1,000) | 0.3 GB |
| 100 photos, cloud worker running | 18–29 s | 0.1 GB |
| 100 photos, cloud worker asleep (cold start) | 63 s | 0.1 GB |

The worker sleeps after 5 idle minutes. Opening a folder wakes it in the background, so the cold
start is usually over before you press Grade.

### Compared with other culling apps

Time per 1,000 photos. The other apps' figures are their makers' or rivals' published numbers,
on different photos and machines, not measured by us. Treat them as a rough guide.

| App | Time per 1,000 photos | Where the grading runs | Source |
|---|---|---|---|
| **Decisively** | **1.9 min** (measured, 895 photos) | cloud | this repository |
| Imagen | 2.5 min (claimed) | cloud | [Imagen blog](https://imagen-ai.com/valuable-tips/best-ai-photo-culling-tools-photographers/) |
| FilterPixel | 3–8 min (claimed) | cloud | [FilterPixel](https://filterpixel.com/best-ai-photo-culling-software) |
| Aftershoot | ~9–10 min on a MacBook Pro M3 | your computer | [FilterPixel's test](https://filterpixel.com/filterpixel-vs-aftershoot) |
| Narrative Select | ~18 min on a MacBook Pro M3 | your computer | [FilterPixel's test](https://filterpixel.com/filterpixel-vs-narrative-select) |

## Reliability

Measured with the repository's own scripts (`scripts/reliability_check.py`) on the local
pipeline:

| Check | Result |
|---|---|
| Automated test suite | 1188 passed, 13 skipped |
| Reliability check (real pipeline, no mocks) | 11 / 11 passed |
| Repeat-run score drift | 0 |
| Corrupt file among good ones | skipped, run completes |
| Empty folder | finishes cleanly |
| Faster cloud worker vs. the previous one, same 100 photos | identical grades (all 100 scores) |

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
