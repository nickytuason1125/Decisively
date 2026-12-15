# decisively.studio

The public site and the browser parts of Decisively: landing and pricing, `/switch`,
`/contests`, the `/sprint` phone app (PWA) and the `/dashboard` wallet. Static,
prerendered at build time, deployed to Cloudflare Pages. All money and grading
goes through the Worker in `../worker`.

```sh
npm install
npm run dev        # http://localhost:5180
npm test           # pure logic: prices, contests, SSE parsing, key storage
npm run build      # type-check, build, prerender every page into dist/
npm run icons      # redraw public/icons (output is committed)
```

## Settings (Cloudflare Pages → environment variables)

| Variable | Purpose |
|---|---|
| `VITE_API_URL` | The Worker; defaults to `https://api.decisively.studio` |
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | Sign-in. Without them, sign-in pages say it isn't set up. |
| `VITE_DOWNLOAD_MAC_URL`, `VITE_DOWNLOAD_WINDOWS_URL` | Installer links |
| `VITE_COMPETITION_URL` | Shows our own competition in `/contests` when set |

## Before launch

- **Aftershoot's price** (`src/lib/config.ts`) came from the build spec and has not
  been checked. Confirm it on their site; the page compares against it publicly.
- **Contest deadlines and prizes** (`src/data/contests.ts`) are empty on purpose.
  Fill them from each organiser's site; a countdown appears once a deadline is set.
- **R2 CORS**: `/sprint` uploads straight to R2 with presigned PUTs, so the bucket
  needs a CORS rule allowing `PUT` from `https://decisively.studio`.
- **Supabase redirect URLs**: add `https://decisively.studio/dashboard/`, `/switch/` and
  `/sprint/` to the allowed redirect list, and enable the Google and Apple providers.
- `public/SKILL.md` documents the `firstcut` command line. Keep it in step with the
  desktop app's CLI.
