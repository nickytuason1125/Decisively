# Decisively review: the cull, done before the kettle boils

**An AI culling app that grades every frame on its own merit, then helps you build the
story. Rented-GPU speed, a laptop that barely notices, and a grader that learns your taste
only when it can prove it.**

![Decisively welcome screen](docs/images/welcome.png)

> **At a glance**
>
> - **What it is:** AI photo culling and sequencing for any genre
> - **Platform:** Windows (Python 3.12 and Node.js to install from source)
> - **Where the grading runs:** a cloud GPU you deploy, or your own machine
> - **Speed:** 895 photos, 616 of them RAW, in 100 seconds (1.9 min per 1,000)
> - **Laptop memory while grading:** 0.1–0.3 GB
> - **Price:** free to use under a source-available licence; you pay your own cloud costs
> - **Best for:** photographers who shoot hundreds of frames and keep a handful

---

## In use

Point Decisively at a folder and press Grade. Behind the scenes, the app makes small
previews, sends them to the grading engine and gets a verdict back for every frame:
**Strong**, **Mid** or **Weak**. What matters is how those labels are decided. Each one
reflects the photo itself, against fixed thresholds. Many tools grade on a curve,
promoting the best of a bad bunch; this one doesn't. A weak shoot comes back mostly
Weak, and a great one can come back mostly Strong.

Near-duplicates, those five frames of the same tram passing, are grouped, and the best of
each group rises to the top. The breakdown panel says *why* a frame scored as it did
(composition, light, narrative, technical quality), so you can disagree on specifics, not
just on stars.

Navigation is keyboard-first, the way a culling tool should be: `E` for the loupe, `G` for
the grid, `1`–`5` to rate, and `Ctrl+K` for everything else. If the engine stops
answering, a banner tells you so and clears itself when the connection comes back.
There's no silent failure.

## Story, Contest and Creative

Culling is half the job; the other half is choosing what goes together. Decisively has
three modes for that. They work across your whole graded library, not just the open
folder.

- **Story** builds a 4–10 picture sequence, with an opener, a closer and contrast in
  between, and orders it so the tones flow. In our test it delivered six pictures in
  **31 seconds**.
- **Contest** hunts for the strongest single images rather than a narrative. Six picks
  took **16 seconds**.
- **Creative** takes a brief in your own words, such as "lonely figures in big spaces",
  and turns it into a search. A one-line brief can be expanded into a proper shooting
  brief in about **2 seconds**.

The writing parts use a hosted language model, and a typical run costs well under a tenth
of a cent. A monthly spending cap (default $5) stops requests before they surprise you.

## Speed

With the cloud engine on, the heavy lifting happens on a rented GPU. Your computer only
makes previews and uploads them, so no AI model loads on it. We measured from a Windows
laptop with 16 GB of RAM on a home internet connection:

| Job | Time | Laptop memory |
|---|---|---|
| 895 photos (616 RAW), worker running | 100 s (1.9 min per 1,000) | 0.3 GB |
| 100 photos, worker running | 18–29 s | 0.1 GB |
| 100 photos, worker asleep (cold start) | 63 s | 0.1 GB |

The worker sleeps after five idle minutes. Opening a folder wakes it in the background,
so the cold start is usually over before you reach for the Grade button.

How does that compare with the rest of the field? The other figures below are their
makers' or rivals' published numbers, on different photos and machines, so treat them as
a rough guide rather than a lab test:

| App | Time per 1,000 photos | Where the grading runs | Source |
|---|---|---|---|
| **Decisively** | **1.9 min** (measured) | cloud | this repository |
| Imagen | 2.5 min (claimed) | cloud | [Imagen blog](https://imagen-ai.com/valuable-tips/best-ai-photo-culling-tools-photographers/) |
| FilterPixel | 3–8 min (claimed) | cloud | [FilterPixel](https://filterpixel.com/best-ai-photo-culling-software) |
| Aftershoot | ~9–10 min on a MacBook Pro M3 | your computer | [FilterPixel's test](https://filterpixel.com/filterpixel-vs-aftershoot) |
| Narrative Select | ~18 min on a MacBook Pro M3 | your computer | [FilterPixel's test](https://filterpixel.com/filterpixel-vs-narrative-select) |

## It learns, but only if it earns it

Rate a photo and that rating sets its grade straight away. Every 25 ratings, Decisively
quietly trains a new judge on your taste. The judge is put to work on other photos only if
it beats the current grader on shoots it has never seen. If it loses, nothing changes. A
small badge in the header shows how often the grader now agrees with you.

We like this restraint. Too many "it learns your style" features simply drift; this one
has to pass an exam first.

## Reliability

Tested with the repository's own scripts on the real pipeline, with no stand-ins:

| Check | Result |
|---|---|
| Automated test suite | 1198 passed, 13 skipped |
| Reliability check (real pipeline) | 11 / 11 passed |
| Same photos graded twice | identical scores, zero drift |
| A corrupt file among good ones | skipped; the rest grade normally |
| An empty folder | finishes cleanly |

## For and against

**For**
- Fast: 1,000 photos in under two minutes on the cloud engine
- Grades are absolute, so a Strong means strong rather than "best of this batch"
- It explains its scores aspect by aspect
- Story, Contest and Creative go beyond culling into editing
- Taste learning is gated by a fair test on unseen shoots
- Featherweight on the laptop while grading

**Against**
- Windows only for now, and installing from source needs Python and Node.js
- The cloud engine is one you deploy yourself (on Modal), and you pay for its GPU time
- The cloud engine needs an internet connection; grading offline means running the models
  on your own machine, which is much slower
- The more detailed cloud "Deep Grade" is opt-in, because in our tests it hasn't yet beaten
  the standard grader at matching a photographer's ratings
- Story and Contest need graded photos first; an ungraded library gives them nothing to
  work with

## Verdict

**Get it if** you come home with hundreds of frames, want an honest first pass in minutes,
and like a tool that shows its working. The Story mode alone is worth the setup for anyone
who sequences for zines, panels or competitions.

**Skip it if** you want a one-click Mac app today, or would rather not touch a command
line. A packaged installer for more platforms is in the works, but it isn't here yet.

---

## For developers

### Under the hood

- **Backend:** Python 3.12, FastAPI, LanceDB vector store
- **Models:** SigLIP-2 embeddings, TOPIQ image quality, NIMA aesthetics (ONNX)
- **Sequencing:** multi-objective ordering (NSGA-III)
- **Frontend:** React, TypeScript, Vite, Tailwind
- **Desktop shell:** pywebview, with an optional Tauri build
- **Cloud engine:** [`cloud/modal_grader.py`](cloud/modal_grader.py); setup in [LITE_MODE.md](LITE_MODE.md)

See [architecture.md](architecture.md), [MODELS.md](MODELS.md) and [SECURITY.md](SECURITY.md).

### Getting started

Windows (Python 3.12, Node.js LTS and Git required):

```powershell
git clone https://github.com/nickytuason1125/Decisively.git
cd Decisively
.\Setup.bat
```

For a manual install, development workflow and build steps, see
[INSTALL.md](INSTALL.md) and [BUILD.md](BUILD.md).

### Tests

```powershell
python -m pytest tests -q
```

### Naming note

Decisively was previously called FirstCut and FrameGrade. Some internal identifiers
(the `FIRSTCUT_*` environment variables, the `com.firstcut.app` bundle id and the API
header) keep the old prefix so existing installs and scripts keep working.

### Licence

Source-available under the [Business Source License 1.1](LICENSE). You may read,
change and use it, including to cull your own photos for paid work. You may not
offer it as a hosted service or sell a competing product. Each version becomes
Apache 2.0 four years after release (2030-12-15 for this one).
Third-party components are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

*All Decisively figures were measured on 2026-12-15. This is the project's own review of
itself, not an independent one.*
