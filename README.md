# komalgill.com

Canonical personal site for **Komal Gill** — founder of [Revhance Inc.](https://revhance.com) in Toronto, Canada.

**Live Edition:** Edition 01 — **Meridian Glass** (December 2026). Real-time WebGL2 raymarched fluted Starphire glass and coupled spectral caustics over honed travertine, built from one immutable `content/` kernel with zero frameworks and zero trackers.

## Build & Local Preview

Requires Node 20+ (zero `npm install` needed):

```bash
# Build production static output -> dist/
node tools/build.mjs

# Preview on Mac (http://localhost:4402)
node tools/serve.mjs dist 4402

# Preview on Mac + real iPhone Safari on same Wi-Fi / Tailscale
node tools/serve.mjs dist 4402 --lan
```

## Updating Content

- Edit `content/site.json` to add a new app, update descriptions, or change links — then run `node tools/build.mjs`. Every surface (hero count, slide-over Works drawer, full catalogue, JSON-LD `@graph`, `/llms.txt`) updates automatically.
- Add a new Markdown file with frontmatter to `content/notes/` — `node tools/build.mjs` automatically publishes `/notes/<slug>`, updates `/notes`, `/sitemap.xml`, `/feed.xml`, and `/llms.txt`.

## Deploying to Cloudflare Pages

1. Connect this repository to **Cloudflare Pages** (project name `komalgill`).
2. Set **Build command:** `node tools/build.mjs`
3. Set **Build output directory:** `dist`
4. Attach custom domain `komalgill.com` (and add a 301 Redirect Rule `www.komalgill.com/*` → `https://komalgill.com/$1`).
5. Under **Pages → Settings → Environment variables**, set:
   - `RESEND_API_KEY` — Resend API key for `POST /api/contact` (`functions/api/contact.js`)
   - `CONTACT_TO` — `komal@revhance.com` (default)
   - `CONTACT_FROM` — verified sender on `komalgill.com` (e.g. `komalgill.com <contact@komalgill.com>`)
6. Under **Caching → Configuration**, set **Browser Cache TTL** to **Respect Existing Headers**, and confirm Cloudflare Bot Fight / AI Scrapers settings do not block `OAI-SearchBot`, `PerplexityBot`, or `Claude-SearchBot`.
7. Submit `https://komalgill.com/sitemap.xml` to Google Search Console and Bing Webmaster Tools.

## Archives & Future Editions

- `EDITION_BRIEF.md` — Standing clean-room benchmark brief for Edition 02+.
- `concepts/` and `concepts-r2/` — Archived Round 1 and Round 2 concept studies (not deployed).
