# Edition 01 — Assembly

The komalgill.ca site as one set of drafting sheets. The first sheet is a live axonometric drawing in
which every work is one part of a single block; the rest of the site is set in the same hand.

Everything here builds with Node alone (v20+). There are no packages to install.

## Build

    node editions/01/build.mjs

Reads `content/site.json` and `content/notes/*.md` on every run and writes the static site to
`dist/`. Works and notes are never written down in the source: add a work or a note to
`content/` and build again.

| Flag | Effect |
| --- | --- |
| `--out <dir>` | Build somewhere else. A folder not written by this build is only replaced with `--force`. |
| `--content <dir>` | Build from other content (a folder holding `site.json` and `notes/`). |
| `--og` | Re-render `og.png` even when the cached one is current. |
| `--no-og` | Do not start Chrome. Uses the cached `og.png` (warning if the hero has changed since), or leaves it out if there is none. |
| `--no-minify` | Readable CSS and JS. |

The build stops with a message if anything it checks is wrong: an inline style, script or handler, a
duplicate id, a link or anchor that leads nowhere, a character the font cannot set, or a JSON-LD graph of
the wrong shape.

### The drawing and the number of works

Seven works get the hand-cut seven-piece dissection of the 3 × 3 × 3 cube. Any other number is cut by the
build (`src/js/assembly-plan.js`) to the same rule: each part owns every cell in front of it along its own
axis, so the parts always come apart without touching. The plan travels to the page in the canvas's
`data-plan` attribute; the same plan draws the no-script still and the part figures in the works list.

The hero changes layout by window height. Those heights are worked out by the build from the content (how
many parts, how long the note and the longest summary run) and printed on every run.

On a phone the parts list runs three across. The build measures each column's longest word from the font
file and gives the column that minimum width, so a long name is not broken mid-word while its neighbours
have room. If a name is too long for that to fit a 320 px or 351 px window, the build says so and the
columns fall back to even shares.

### og.png

`og.png` is a 1200 × 630 screenshot of the real hero, taken by the build in headless Chrome. It is cached
in `src/og/` under a key made from the hero's markup, CSS, JS and font, so it is redrawn only when the
hero changes. Without Chrome the cached image is used, with a warning if the hero has changed since it was
taken; with no cached image at all the build fails. Builds from other content (`--content`) never touch
the cache.

### The font

`src/fonts/assembly-draft.woff2` is a Latin subset of Routed Gothic (Darren Embry, SIL OFL 1.1), renamed
because the licence reserves the original name; `OFL.txt` ships beside it. It was made once with
`tools/subset-font.py` (needs `fonttools` and `brotli`) from `tools/font-src/`. The build only copies it,
and checks every character the site sets against it.

## Preview and check

    node tools/serve.mjs dist 4404
    node editions/01/tools/verify.mjs

`verify.mjs` drives headless Chrome against the preview and exits non-zero if any check fails.

| Flag | Effect |
| --- | --- |
| `--only a,b` | Run some scenarios: `meta`, `pages`, `reduce`, `nojs`, `keyboard`, `pointer`, `touch`, `contact`, `function`, `safearea`, `sweep`. |
| `--shots <dir>` | Save screenshots there. |
| `--base <url>` | Check another address (default `http://127.0.0.1:4404`). |
| `--dist <dir>`, `--content-json <file>` | Check a build made with `--out` / `--content`. |
| `--widths a,b --heights c,d` | Window sizes for `sweep`. |

`pages` opens every page at 1440 × 900, 768 × 1024, 390 × 844 and 320 × 256 and looks for console, CSP and
HTTP errors, sideways overflow, targets under 44 px, clipped or off-screen links, and contrast below AA.
`function` posts the form to the real `functions/api/contact.js` with delivery stubbed. `sweep` is a
report, not a check: it prints how the hero fits across window sizes, and is not run by default.

## Layout

    build.mjs            the whole build
    edition.json         this edition's number, name and date
    lib/                 Markdown, minifiers, WOFF2 reader (character map and advance widths)
    src/css/site.css     the one stylesheet
    src/js/              assembly-core (drawing), assembly-plan (cut), assembly-svg (stills), hero, contact, main
    src/fonts/           the subset font and its licence
    src/static/          icon.svg
    src/og/              og.png cache
    tools/               verify.mjs, chrome.mjs, subset-font.py, font-src/

## Known limits

- Checked in headless Chrome only. Safari and a real iPhone have not been tried.
- The `Network:` line in the works list prints only for works that carry `needsNetworkFor` in `site.json`.
- No `Strict-Transport-Security` header is written to `_headers`; that is a decision for the domain.
- The works list uses CSS subgrid. Browsers without it get the same rows with columns sized per row.
- On windows too short for the sheet (under about 600 px tall on a phone) the hero is taller than the window and scrolls.
