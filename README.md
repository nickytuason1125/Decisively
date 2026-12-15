# Decisively review: the cull, done before the kettle boils

**An AI culling app that grades every frame on its own merit, then helps you build the
story. Rented-GPU speed, a laptop that barely notices, and a grader that learns your taste
only when it can prove it.**

![Decisively welcome screen](docs/images/welcome.png)

> **At a glance**
>
> - **What it is:** AI photo culling and sequencing for any genre
> - **Platform:** Windows today (Python 3.12 and Node.js to install from source)
> - **Where the grading runs:** a cloud GPU you deploy, or your own machine
> - **Speed:** 895 photos, 616 of them RAW, in 100 seconds (1.9 min per 1,000)
> - **Laptop memory while grading:** 0.1–0.3 GB
> - **Price:** free to use under a source-available licence; you pay your own cloud costs
> - **Also:** a command line and an MCP server, so an AI agent can run a cull for you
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
the grid, arrow keys to move, `1`–`5` to star, and `Ctrl+K` for everything else. If the
engine stops answering, a banner tells you so and clears itself when the connection comes
back. There's no silent failure.

## Stars are yours; the grade buttons teach

Photographers use stars for their own workflow: picks for a client, a second look
tomorrow. So **stars never change a grade**. They only sort and filter. To tell
Decisively it got a photo wrong, press **Strong**, **Mid** or **Weak** on it. That is
what it learns from, and pressing the same button again clears it.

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

## Contest entries, with you in charge

Pick a contest, and Decisively shortlists the frames in your archive that fit its brief,
then checks each against the entry rules: long edge, aspect and whether the jury can see a
watermark, signature or border. It lists what's wrong with each frame and why.

It **never submits anything**. Nothing is written until you approve the shortlist; then it
copies the chosen JPEGs and a `submission.json` (your title, your caption, which rules
each frame passed) into a folder, and you upload them on the organiser's site yourself.
Watermark spotting is the grading model's judgement, not a pixel test, so check it with
your own eyes.

## For agents: a command line and an MCP server

The desktop app ships a console tool, `firstcut-cli` (installed as `firstcut`), for people
who would rather type, and for AI agents:

```powershell
firstcut quote --dir D:\Shoots\Tram --byok gemini      # what a cull would cost; free
firstcut run   --dir D:\Shoots\Tram --max-spend 0.50   # grade it; --max-spend is required
firstcut contest-pack --brief brief.json --out entry --max-spend 0.60
firstcut wallet
firstcut mcp                                           # MCP server on stdin/stdout
```

Every command that can spend money needs an explicit ceiling, and a run that would exceed
it stops *before* anything is charged. The MCP server exposes the same actions to an
agent. Its contest tool writes nothing unless the call says the photographer approved, and
its instructions tell the agent never to say so on their behalf.
Exit codes, flags and the agent-facing notes are in [web/public/SKILL.md](web/public/SKILL.md).

## Pay per shoot (hosted option, in development)

Alongside the do-it-yourself cloud engine, the repository holds the client side of a
hosted service: a prepaid wallet that doesn't expire (so there is no monthly
subscription), top-ups through Stripe, access tokens for the command line, and a phone
page for grading from a browser. Bring your own AI key and you pay only a small
orchestration fee; use the included AI and the wallet covers the inference too. Runs are
authorised and charged before they start, an interrupted run is refunded, and each wallet
is checked against abuse (one starter credit per verified person and device).

**Status, plainly:** the website and desktop client are built and tested, but the hosted
API behind them is private and has not been deployed yet, so there is nothing to sign up
for today. Its prices are set by a rate card the API serves, and none are final. The
website's comparison with Aftershoot's subscription uses a price taken from a spec that
has not been checked against Aftershoot's site.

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

If a machine has no usable GPU, the engine says so (`206_CPU_FALLBACK_ACTIVE`) and carries
on slowly on the CPU rather than failing.

## It learns, but only if it earns it

Every grade you teach with the Strong / Mid / Weak buttons is a vote on what you
consider good. Every 25 of them, Decisively quietly trains a new judge on your taste. The
judge is put to work on other photos only if it beats the current grader on whole shoots it
has never seen, by a margin that survives a statistical check. If it loses, nothing
changes. "Agrees with your grades" in the header's **…** menu shows how often the grader
now matches you.

We like this restraint. Too many "it learns your style" features simply drift; this one
has to pass an exam first.

## Reliability

Tested with the repository's own scripts on the real pipeline, with no stand-ins:

| Check | Result |
|---|---|
| Automated tests collected | 1,234 |
| Last full Python run (2026-12-15) | 1,198 passed, 13 skipped |
| Reliability check (real pipeline) | 11 / 11 passed |
| Same photos graded twice | identical scores, zero drift |
| A corrupt file among good ones | skipped; the rest grade normally |
| An empty folder | finishes cleanly |

The desktop client, website and wallet code have their own suites, run after that full
Python run and all passing: Rust 27, website 16, shared billing 10, hosted-API 49 (these
run the wallet's real SQL against an in-memory Postgres and drive the real command-line
binary).

## For and against

**For**
- Fast: 1,000 photos in under two minutes on the cloud engine
- Grades are absolute, so a Strong means strong rather than "best of this batch"
- It explains its scores aspect by aspect
- Stars stay yours; only the grade buttons teach, and learning is gated by a fair test
- Story, Contest and Creative go beyond culling into editing
- A command line and MCP server with hard spending caps, for agents
- Featherweight on the laptop while grading

**Against**
- Windows only for now, and installing from source needs Python and Node.js. A macOS
  build is configured but has never been built or tested
- The cloud engine is one you deploy yourself (on Modal), and you pay for its GPU time
- The cloud engine needs an internet connection; grading offline means running the models
  on your own machine, which is much slower
- The pay-per-shoot service isn't live yet (see above)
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
- **Desktop shell:** Tauri (Rust) with a Python engine sidecar; a pywebview shell for
  development. The Rust side also holds the command line, MCP server, sign-in (keychain
  storage), uploader and contest packaging
- **Website:** [`web/`](web/), React and Vite, prerendered at build time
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
python -m pytest tests -q                       # engine and API
cd frontend\src-tauri; cargo test --lib         # desktop client, CLI, MCP
cd web; npm test                                # website
```

### Naming note

Decisively was previously called FirstCut and FrameGrade. Some internal identifiers keep
the old prefix so existing installs and scripts keep working: the `FIRSTCUT_*`
environment variables, the `firstcut` command and `firstcut://` links, `fc_live_` access
tokens, the `com.firstcut.app` bundle id, the data folder name and the API header.

### Licence

Source-available under the [Business Source License 1.1](LICENSE). You may read,
change and use it, including to cull your own photos for paid work. You may not
offer it as a hosted service or sell a competing product. Each version becomes
Apache 2.0 four years after release (2030-12-15 for this one).
Third-party components are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

*Decisively's speed and reliability figures were measured on 2026-12-15 on the project's
own machine. This is the project's own review of itself, not an independent one.*
