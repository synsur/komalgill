# komalgill.ca

Personal site for **Komal Gill** — founder of [Revhance Inc.](https://revhance.com) in Toronto, Canada.

**Live Edition:** Edition 01 — **Assembly** (December 2026). An engineering drafting sheet whose first screen is a live axonometric drawing with exact hidden-line removal where every work is one interlocking piece of a single block, backed by a matching static SVG zero-JS fallback, generated from `content/site.json` and plain Markdown notes with zero frameworks and no trackers.

## Build & Local Preview

Requires Node 20+ (zero `npm install` needed):

```bash
# Build production static output -> dist/
node tools/build.mjs

# Preview on Mac (http://localhost:4402)
node tools/serve.mjs dist 4402

# Preview on Mac + real iPhone Safari on same Wi-Fi / Tailscale
node tools/serve.mjs dist 4402 --lan

# Run full automated headless Chrome verification suite
node editions/01/tools/verify.mjs --base http://127.0.0.1:4402 --dist dist
```

## Updating Content

- Edit `content/site.json` to add an app, update descriptions, or change links — then run `node tools/build.mjs`. Every surface (live axonometric dissection, zero-JS static SVG, parts list, full catalogue, JSON-LD `@graph`, `/llms.txt`) updates automatically.
- Add a Markdown file with frontmatter to `content/notes/` — `node tools/build.mjs` publishes `/notes/<slug>` and updates `/notes`, `/sitemap.xml`, `/feed.xml`, and `/llms.txt`.
- `og.png` is cached under `editions/01/src/og/` so CI / Cloudflare Pages builds without Chrome succeed cleanly. Whenever the hero changes, run `node tools/build.mjs` once locally with Chrome available and commit the updated `editions/01/src/og/og.png` and `og.key`.

## Deploying to Cloudflare Pages

1. **Move DNS to Cloudflare nameservers:** Cloudflare Pages requires the zone on Cloudflare nameservers to attach an apex custom domain (`komalgill.ca`).
2. **Create Pages project named exactly `komalgill`:** The host-scoped `X-Robots-Tag: noindex, nofollow` rules in `_headers` match `komalgill.pages.dev` and `:branch.komalgill.pages.dev`.
   - **Build command:** `node tools/build.mjs`
   - **Build output directory:** `dist`
3. **Attach `komalgill.ca` and add a proxied `www` DNS record:** Add a proxied `CNAME` (or `AAAA 100::`) record for `www` so the Cloudflare 301 Redirect Rule `www.komalgill.ca/*` → `https://komalgill.ca/$1` fires.
4. **Configure Resend DNS + Pages environment variables:** Add Resend's DKIM/SPF records on `komalgill.ca` before testing `POST /api/contact`, then set under **Pages → Settings → Environment variables**:
   - `RESEND_API_KEY` — Resend API key
   - `CONTACT_TO` — `komal@revhance.com` (default)
   - `CONTACT_FROM` — verified sender on `komalgill.ca` (e.g. `komalgill.ca <contact@komalgill.ca>`)
5. **Turn off Cloudflare Email Address Obfuscation** (Scrape Shield): Otherwise Cloudflare rewrites the visible email address in HTML and breaks zero-JS/crawler parity.
6. **Add a Cloudflare rate-limiting rule on `/api/contact`:** e.g., 5 `POST` requests per 10 minutes per IP.
7. **Enable HSTS once HTTPS is live:** Turn on HSTS in Cloudflare SSL/TLS Edge Certificates (or add `Strict-Transport-Security` to `/*` in `editions/01/build.mjs`).
8. **Caching & AI crawlers:** Under **Caching → Configuration**, set **Browser Cache TTL** to **Respect Existing Headers**, verify Cloudflare Bot Fight / AI Scrapers settings do not block `OAI-SearchBot`, `PerplexityBot`, or `Claude-SearchBot`, and confirm no bot-challenge cookies are injected on normal page loads.
9. **Search engines:** Submit `https://komalgill.ca/sitemap.xml` to Google Search Console and Bing Webmaster Tools.

## Archives & Future Editions

- `EDITION_BRIEF.md` — Standing clean-room benchmark brief for Edition 02+.
- `editions/01/` — Active Edition 01 (Assembly) source and verification suite.
- `concepts/` and `concepts-r2/` — Archived local concept studies (gitignored, not deployed).
