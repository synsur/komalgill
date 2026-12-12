# komalgill.ca — Standing Edition Brief

This file is the standing benchmark brief for `komalgill.ca`.
Every future Edition run reads ONLY `content/site.json` and this file. Do not inspect archived editions or sibling studio sites (`revhance.com`) before building first screens.

## 1. The Subject & Audience
- **Person:** Komal Gill (`/ˈkoʊ.məl ɡɪl/`), founder of Revhance Inc. (`revhance.com`) in Toronto, Canada.
- **Through-line:** Consumer apps and tools for iPhone, Mac, and the web.
- **Audience:** Anyone Googling Komal — people who know him, founders, sponsors, investors, and collaborators. Frame 1 must establish immediate composure, originality, and serious craft within 2 seconds. Never hinge the personal site on a single app.

## 2. Hard Engineering & SEO/AEO Contract
Every Edition MUST obey these non-negotiable rules:
1. **Self-contained static output:** Vanilla HTML, CSS, and ES modules only. Zero frameworks, zero external CDNs, zero third-party requests.
2. **Strict Content Security Policy:** No inline `<script>`, no inline `<style>`, no `style="..."` attributes. Must pass `tools/serve.mjs` unchanged (`default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'`).
3. **Zero-JS & Crawler Parity:** Every core fact (name, role, positioning, works with URLs, Field Notes, email, GitHub, Colophon) must exist in clean semantic HTML and JSON-LD without executing JavaScript.
4. **Real iPhone Safari (390px) first-class:** Never hover-only. Never hijack native scroll, zoom, pinch, find-in-page, or browser Back. Every touch target >= 44px.
5. **Respect `prefers-reduced-motion` and `prefers-color-scheme`:** Contrast >= 4.5:1 for body text everywhere.
6. **Honesty in DevTools:** Never fake a proof, metric, or product behavior. Every claim on the page must survive an engineer opening the Network tab.
7. **Scales automatically:** Adding work #8 or new Field Notes to `content/site.json` must not break the composition.

## 3. Explicit Exclusions (Banned)
- **Distinct from `revhance.com` and Edition 01:** No fluted glass over travertine, no lacquer beads, no violet palette, no DM Sans / Unbounded / Newsreader / Archivo, and do not repeat Edition 01's axonometric drafting sheet, polycube dissection, or Routed Gothic lettering.
- **Zero AI Slop:** No dark bento grids, neon/purple gradients, fake terminal boot animations, floating glass blobs, Liquid Glass loupes, pointer-as-torch reveals, vanity stat counters, buzzword bios, or scroll-jacking 2D cameras.

## 4. The Editions Protocol
- **Footer label:** Display `"Colophon"` (never `"Edition 01"` beside an empty archive) until Edition 02 exists.
- **Authorship honesty:** Credit the true division of labor — Komal authored the content, schema, constraints, selection, and hand edits; the model designed and built the Edition.
- **Blind incumbent gate:** A new model takes the live homepage only if it beats the incumbent blind across desktop and real iPhone Safari; otherwise archive as `not promoted`.
- **Archive SEO hygiene:** Archived Editions are frozen, dated, marked `<meta name="robots" content="noindex, follow">`, and carry `<link rel="canonical" href="https://komalgill.ca/">`.
- **Method disclosure:** Live Editions are public, so later models may have trained on them; note this plainly in `/editions`.

## 5. Standing Creative Process (For Edition 02+)
1. Start with pure `100svh` blank-page first screens across opposing artistic leans (physical materiality & real optics, tactile/living physics, unconventional spatial/kinetic form) — holding full-site plumbing for the build phase.
2. Judge blind against the live incumbent (**Edition 01 — Assembly**) on both desktop and real iPhone Safari before promoting.
