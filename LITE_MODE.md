# Running Decisively light — low-RAM machines, no GPU, any OS

Decisively adapts to the machine it is on. On a laptop with no graphics card
and little free memory, use **Lite mode** — it trades some analysis depth for
a much smaller memory footprint and faster culls.

## What Lite mode changes

| Setting | Normal | Lite |
|---|---|---|
| Vision encoder | Best that fits in RAM (up to Pro) | Fast tier, pinned (~1 GB) |
| Grade depth | Full pipeline | Scan pass by default (~2–3× faster) |
| Deep Grade toggle | Available | Available, but off by default |
| Thumbnail workers | Scaled to RAM | Minimum (2) |
| Writing engine (critiques/story text) | Loaded on demand | Unchanged — only loads when you open those features |

Measured on a no-GPU machine (100 photos): Lite culls at roughly
**2–3 s/image with ~2–3 GB peak RAM**, versus up to 11–14 s/image if a large
encoder were forced onto the CPU.

## How to start it

- **Windows:** double-click `Start-Lite.bat`
- **macOS:** run `./Start.command --lite` or `bash start-lite.sh`
- **Linux:** run `bash start-lite.sh`

They simply set environment variables before launching the same server —
nothing else differs.

## Manual equivalent (any OS)

```bash
# macOS / Linux
export SIGLIP_TIER=low          # pin the small encoder
export FIRSTCUT_LITE=1        # lite defaults (scan-first, min workers)
python server.py

# Windows (cmd)
set SIGLIP_TIER=low
set FIRSTCUT_LITE=1
python server.py
```

An explicit `SIGLIP_TIER` always wins over auto-selection, so Lite machines
never try to load an encoder that does not fit.

## If it still feels heavy

1. Close browser tabs — Chrome alone commonly holds 2–4 GB.
2. Use **Scan** mode for the first pass; re-grade only the keepers.
3. Leave Deep Grade off unless a specific photo deserves the detailed read.
4. Check the RAM chip in the header: if it reads amber/red, grading is being
   refused or degraded on purpose to protect the machine.
## Cloud grading engine (lightest option)

Instead of running the vision models on your laptop, Decisively can grade on a
serverless GPU worker you pay for per use (scales to zero, $0 when idle).

- Laptop RAM needed: about **0.3 GB** instead of 3.8 GB, and no GPU required.
- Only small EXIF-stripped 640 px previews are uploaded; originals and RAW files never leave.
- Turn it on under **Cloud → Cloud grading engine**: paste the worker URL and key, set a monthly photo limit, press Test connection.
- At the monthly limit, or if the worker is unreachable, grading stops with a clear message. No AI model loads on this computer unless you turn on **Also allow grading on this computer** in Settings (or set `FIRSTCUT_LOCAL_MODELS=1`).
- Deploy your own worker with `cloud/modal_grader.py` (see the header of that file).
- Speed, measured through the app's own client on an L4 GPU with 640 px previews: 100 photos in about 80 s from a cold start, and 300 photos in about 78 s once warm (three requests of 100 at a time), roughly 0.26 s per photo. RAW files are previewed here from the camera's embedded JPEG, so only the small preview is uploaded.
- Accuracy, measured on 795 of your rated photos (`reports/cloud_accuracy_report.md`): at the default 640 px the cloud grader lands in the same bucket as your ratings about as often as the local grader (65% vs 66%) but ranks your photos less sharply (rank correlation 0.63 vs 0.75). Bigger previews do not close the gap (1024 px and 1600 px both 0.66). Part of it is that the local grader reads portrait shots as stored while the cloud turns them upright; matching that would lift it to about 0.69 (not changed yet). Usable, not equivalent.
- Not just grading: with the cloud engine on, Creative Director text search, the Director's brief ranking and the Close-Ups face panel also run on the worker (`embed_text`, `detect_faces`), and each cloud grade brings its image embedding home to LanceDB so search and Story can see cloud-graded photos. No AI model loads on this computer. A worker idle for 5 minutes shuts down; starting it again takes about 70 s. So the app wakes it in the background as soon as you open a folder (or upload a reference photo), at most once per 4 minutes. Measured: a 3-photo grade right after a wake took 27 s instead of 57 s cold, a text search 1.5 s instead of 33 s. A warm worker keeps its models loaded between requests, so 100 photos take about 18 s from this computer: ~2 s making previews, ~5 s uploading, ~12 s grading in the cloud. If you press Grade within the first minute, the wake is still running and the grade may start a second container. Large folders send three requests at once, and only one of them lands on the woken container.
- After you change anything the worker runs (`cloud/modal_grader.py` or `src/`), run `modal deploy cloud/modal_grader.py`. The app talks to the deployed copy, not your working folder; `modal run` tests the working folder but does not update the live endpoint.
