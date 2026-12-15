---
name: firstcut
description: Cull photo shoots and package contest entries with the Decisively command line. Use when asked to sort, grade or pick the best photos in a folder, estimate what a cull would cost, or prepare entries for a photo contest (HIPA, World Press Photo, Sony World Photography Awards and others).
---

# Decisively

Decisively grades every photo in a folder as Strong, Mid or Weak and ranks the
keepers. It runs on the photographer's own machine; only small previews (768px)
leave it. Each run is paid from a prepaid wallet, so **always quote first and
always set a spending cap**.

## Setup

1. Install the Decisively desktop app (macOS on Apple Silicon, or Windows x64).
   It puts `firstcut` on the PATH.
2. Create an access token at https://decisively.studio/dashboard/ and set it:

   ```sh
   export FIRSTCUT_TOKEN=fc_live_...
   ```

3. Optional, to pay the AI provider directly instead of Decisively's included AI.
   Set one of these, and pass `--byok` on runs:

   | Variable | Provider |
   |---|---|
   | `GEMINI_API_KEY` | Google Gemini |
   | `ANTHROPIC_API_KEY` | Anthropic |
   | `OPENROUTER_API_KEY` | OpenRouter |

   Keys are read from the environment for that run only. Decisively never stores
   or logs them.

## Commands

Every command accepts `--json`. With it, stdout is exactly one JSON object and
progress goes to stderr.

### Quote (free)

```sh
firstcut quote --dir ~/Shoots/2027-03-12-wedding --mode cull --json
```

`--mode` is `cull` (grade and rank every frame) or `narrative` (also choose a
sequence that tells the story). Add `--slot flagship` for the stronger, dearer
model; the default is `workhorse`. Prints the frame count, the cost in cents and
the wallet balance. Nothing is charged.

### Run

```sh
firstcut run --dir ~/Shoots/2027-03-12-wedding --mode cull --max-spend 5 --json
```

`--max-spend` is in dollars and is required. The run is refused before anything
is charged if it would cost more. The result lists every frame with its grade,
score and a one-line note, keepers first, and writes `firstcut-results.json` into
the folder. With `--byok`, a provider rate limit stops the run unless you also
pass `--auto-fallback`, which finishes it on Decisively's AI and charges the
difference to the wallet.

### Contest pack

```sh
# Download the brief from https://decisively.studio/contests/ first.
firstcut contest-pack --brief world-press-photo.brief.json --archive ~/Pictures/Archive --out ~/Desktop/wpp-entry --max-spend 2 --json
```

Searches the archive for frames that suit the contest's jury and checks each one
against the contest's rules (pixel size, file size, camera data). **It never
submits anything.** Without `--approved` it stops after writing
`shortlist.json` to `--out` and reports `"status": "awaiting_approval"`: show the
shortlist to the photographer and rerun with `--approved` only after they say
which frames to enter. With `--approved` it writes the JPEGs and
`submission.json` to `--out`.

### Wallet

```sh
firstcut wallet --json
```

The balance in cents. Top-ups happen at https://decisively.studio/dashboard/, never
from the command line.

### MCP server

```sh
firstcut mcp
```

A Model Context Protocol server over stdio with five tools: `scan_shoot`,
`run_cull_sequence`, `match_contest_brief`, `package_contest_entry` and
`check_wallet_balance`. They take the same options as the commands above, and
`package_contest_entry` likewise needs `approved: true` to write the entry.

## Exit codes

| Exit | Error code in the JSON | Meaning | What to do |
|---|---|---|---|
| 0 | | Done | Read the result. The command line grades in the cloud, so it never reports `206_CPU_FALLBACK_ACTIVE`; that code comes from the desktop app when it grades on this computer without a GPU (slower, same grades). |
| 2 | `422_INVALID_REQUEST` | A flag or the brief is wrong | Fix the command; the message says which part. |
| 3 | `402_INSUFFICIENT_WALLET` | Not enough credit | Tell the photographer; the error carries `topup_url` and `need_cents`. |
| 4 | `429_BYOK_RATE_LIMITED` | The provider rate-limited the user's own key | Retry later, or rerun with `--auto-fallback` if the photographer agrees to the extra cost. |
| 5 | `422_MAX_SPEND_EXCEEDED` | The run costs more than `--max-spend` | Quote again and ask before raising the cap. |
| 6 | `422_CONTEST_RULE_VIOLATION` | Chosen frames break the contest's rules | The error lists each frame and rule. |
| 7 | `401_UNAUTHORIZED` | Token missing, wrong or revoked | Ask the photographer for a new token. |
| 1 | | Anything else | Report the message. |

Failed runs are refunded automatically when most frames could not be graded.

## Rules for agents

- Quote before every run, and say the cost to the photographer before spending it.
- Never raise `--max-spend` or pass `--auto-fallback` without asking.
- Never pass `--approved` to `contest-pack` on your own judgment.
- Don't move, rename or delete photos. Decisively reads them; the photographer decides.
