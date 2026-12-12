#!/usr/bin/env node
// Edition 01 — Assembly. The whole site, built from content/ by Node alone (no packages).
//
//   node editions/01/build.mjs                    content/ → dist/
//   node editions/01/build.mjs --out <dir>        build somewhere else
//   node editions/01/build.mjs --content <dir>    build from other content (og.png is then not cached)
//   node editions/01/build.mjs --og               re-render og.png from the live hero even if the cache is current
//   node editions/01/build.mjs --no-minify        readable CSS and JS
//
// Works and notes are read from content/ on every run; nothing about them is written down here.

import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { brotliCompressSync, constants as zlib } from 'node:zlib';

import { esc, frontMatter, render as renderMarkdown, stripTags } from './lib/markdown.mjs';
import { minifyCss, minifyJs } from './lib/minify.mjs';
import { woff2CodePoints, woff2Measure } from './lib/woff2.mjs';
import { packPlan, planAssembly } from './src/js/assembly-plan.js';
import { assemblySvg, partSvg } from './src/js/assembly-svg.js';
import { findChrome, launchChrome } from './tools/chrome.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const flag = (name) => argv.includes('--' + name);
const option = (name) => { const i = argv.indexOf('--' + name); return i >= 0 ? argv[i + 1] : null; };

const CONTENT = resolve(option('content') || join(HERE, '..', '..', 'content'));
const OUT = resolve(option('out') || join(HERE, '..', '..', 'dist'));
const CANONICAL = !option('content');
const SRC = join(HERE, 'src');
const OG_CACHE = join(SRC, 'og', 'og.png');
const OG_KEY = join(SRC, 'og', 'og.key');

const warnings = [];
const warn = (msg) => { warnings.push(msg); };
const fail = (msg) => { console.error(`build.mjs: ${msg}`); process.exit(1); };

/* ───────── content ───────── */

const site = JSON.parse(await readFile(join(CONTENT, 'site.json'), 'utf8'));
const edition = JSON.parse(await readFile(join(HERE, 'edition.json'), 'utf8'));
for (const key of ['domain', 'person', 'studio', 'works', 'colophon']) if (!site[key]) fail(`content/site.json has no "${key}"`);
const { person, studio, works } = site;
if (!Array.isArray(works) || !works.length) fail('content/site.json lists no works');
for (const w of works) for (const key of ['id', 'name', 'url', 'medium', 'summary']) {
  if (!w[key]) fail(`work "${w.id || w.name || '?'}" has no "${key}"`);
}
if (new Set(works.map((w) => w.id)).size !== works.length) fail('two works share an id');

const ORIGIN = site.domain.replace(/\/+$/, '');
const abs = (path) => ORIGIN + path;
const N = works.length;
const no = (i) => works[i].catalogueNo || String(i + 1).padStart(2, '0');
// what a link is called: its host, or the plain name of a storefront
const STOREFRONTS = { 'apps.apple.com': 'App Store', 'play.google.com': 'Google Play' };
const host = (url) => { const h = new URL(url).hostname.replace(/^www\./, ''); return STOREFRONTS[h] || h; };
// "Network: …" is printed only for works whose entry says what they need the network for
const anyNetwork = works.some((w) => w.needsNetworkFor);
const bare = (url) => url.replace(/^https?:\/\//, '').replace(/\/$/, '');
const dot = (s) => String(s || '').replace(/\.+$/, '') + '.';
const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const count = (n, one, many) => `${n} ${n === 1 ? one : many || one + 's'}`;
const spell = (n) => WORDS[n] || String(n);

const notes = [];
const notesDir = join(CONTENT, 'notes');
for (const file of existsSync(notesDir) ? (await readdir(notesDir)).filter((f) => f.endsWith('.md')).sort() : []) {
  const { meta, body } = frontMatter(await readFile(join(notesDir, file), 'utf8'));
  const slug = meta.slug || file.replace(/\.md$/, '');
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) fail(`note ${file}: slug "${slug}" is not url-safe`);
  if (!meta.title || !/^\d{4}-\d{2}-\d{2}$/.test(meta.date || '')) fail(`note ${file} needs a title and a date (YYYY-MM-DD)`);
  const html = renderMarkdown(body);
  const wordCount = stripTags(html).split(/\s+/).filter(Boolean).length;
  notes.push({
    slug, title: meta.title, date: meta.date, number: meta.number || '', summary: meta.summary || '',
    html, words: wordCount, minutes: Math.max(1, Math.ceil(wordCount / 230)), path: '/notes/' + slug,
  });
}
if (new Set(notes.map((n) => n.slug)).size !== notes.length) fail('two notes share a slug');
// read in the order they are numbered; the feed is newest first
const byNumber = (a, b) => a.number.localeCompare(b.number, 'en', { numeric: true }) || a.date.localeCompare(b.date) || a.slug.localeCompare(b.slug);
notes.sort(byNumber);
const newestFirst = notes.slice().sort((a, b) => b.date.localeCompare(a.date) || byNumber(b, a));
const latestNoteDate = newestFirst.length ? newestFirst[0].date : site.dateModified;
const modified = site.dateModified || (site.updatedAt || '').slice(0, 10) || latestNoteDate;

/* ───────── the assembly ───────── */

const plan = planAssembly(N);
const cube = plan.dims.every((d) => d === plan.dims[0]);
const blockName = cube ? 'cube' : 'block';
const dimsText = plan.dims.join(' \u00d7 ');
const drawingLabel = `Exploded axonometric drawing: ${count(spell(N), 'numbered part')}, one for each work, that ${N === 1 ? 'makes' : 'fit together into'} a single ${blockName}.`;

/* ───────── styles and script ───────── */

/* The hero switches layout by window height. Each switch is the height below which a layout stops
   fitting, so it depends on what the sheet holds: how many parts, how long the note is, how long the
   longest entry runs. The constants were measured in Chrome (tools/verify.mjs --only sweep) against seven
   parts, a two-line note and three-line summaries; the estimates below err toward more lines. */
const linesOf = (text, perLine) => Math.max(1, Math.ceil(String(text || '').length / perLine));
const craftLines = (person.craftLine || '').split(/(?<=[.!?])\s+/).filter(Boolean);
const noteLines = craftLines.reduce((n, line) => n + linesOf(line, 30), 0);
const networkLines = Math.max(0, ...works.map((w) => (w.needsNetworkFor ? linesOf(w.needsNetworkFor, 44) : 0)));
const networkH = networkLines ? 30 + networkLines * 19 : 0;
const extraNote = Math.max(0, noteLines - 2) * 26;
const extraSpec = (Math.max(...works.map((w) => linesOf(w.summary, 42))) - 3) * 22 + networkH;       // a row opened in place
const chipGap = Math.max(0, Math.min(8, Math.floor((440 - 44 * N) / Math.max(1, N - 1))));
const chipRows = Math.ceil(N / Math.max(1, Math.floor((440 + chipGap) / (44 + chipGap))));
const extraOpen = (chipRows - 1) * 46 + (Math.max(...works.map((w) => linesOf(w.summary, 46))) - 3) * 22 + networkH;   // chips and the detail panel
const half = Math.ceil(N / 2);
const T = {
  spec: 44 * N + 617 + extraSpec, specM: 44 * N + 708 + extraSpec,                    // a row can open in place
  compact: Math.max(44 * N + 492, 678 + extraOpen), compactM: Math.max(44 * N + 585, 769 + extraOpen),     // the full-size title fits above the list
  grid: Math.max(44 * N + 414, 602 + extraOpen), gridM: Math.max(44 * N + 519, 707 + extraOpen),           // the list fits as single rows
  stack: Math.max(602 + extraOpen, 590 + (half - 4) * 44), stackM: Math.max(707 + extraOpen, 695 + (half - 4) * 44),   // the sheet fits at all
};
for (const key of Object.keys(T)) T[key] = Math.round(T[key] + extraNote);
// each layout's range must end where the next begins
T.grid = Math.max(T.grid, T.stack); T.compact = Math.max(T.compact, T.grid); T.spec = Math.max(T.spec, T.compact);
T.gridM = Math.max(T.gridM, T.stackM); T.compactM = Math.max(T.compactM, T.gridM); T.specM = Math.max(T.specM, T.compactM);

/* On a phone the parts list runs three across. Left to itself the browser shares a tight width out evenly,
   and breaks a long name mid-word while its neighbours have room to spare. So each column is given a
   minimum: its widest number, plus its longest word, measured from the font's own advance widths. The
   minimums are fixed lengths, so a different font cannot make them overflow, and they are only used
   where they are known to fit the narrowest window they apply to (otherwise: the even shares). */
const font = await readFile(join(SRC, 'fonts', 'assembly-draft.woff2'));
const widthEm = woff2Measure(font);
const NM = { min: 12.5, max: 14.5, from: 350, rate: 0.05 };                           // the name's size, fluid between 350 and 390 px wide
const nmSize = (w) => Math.min(NM.max, Math.max(NM.min, NM.min + (w - NM.from) * NM.rate));
function columns3({ spacing, inner, gap, windows }) {
  const cols = [0, 1, 2].map((c) => {
    const mine = works.map((w, i) => ({ name: String(w.name), label: no(i) })).filter((_, i) => i % 3 === c);
    if (!mine.length) return null;
    return {
      fixed: Math.max(...mine.map((r) => (widthEm(r.label) + [...r.label].length * 0.08) * 11)) + inner + 1,      // the number, the gap, and 1 px in hand
      perEm: Math.max(...mine.map((r) => Math.max(...r.name.split(/\s+/).map((word) => widthEm(word) + [...word].length * spacing)))),
    };
  });
  const fits = windows.every((w) => cols.reduce((sum, c) => sum + (c ? c.fixed + c.perEm * nmSize(w) : 0), 0) + gap * 2 <= w - 40 - 1);
  if (!fits) return null;
  return cols.map((c) => (c ? `minmax(calc(${c.fixed.toFixed(1)}px + ${c.perEm.toFixed(3)} * var(--nm)), auto)` : 'minmax(0, auto)')).join(' ');
}
const EVEN3 = 'repeat(3, minmax(0, auto))';
const cols3 = columns3({ spacing: 0.03, inner: 7, gap: 10, windows: [351, 390] });
const cols3Small = columns3({ spacing: 0.01, inner: 5, gap: 6, windows: [320] });
if (!cols3 || !cols3Small) warn(`a name in the parts list is too long for three columns on ${cols3 ? 'the narrowest phones (under 351 px wide)' : 'a phone'}: it will wrap inside a word there`);

const heroTokens = {
  __COLS3_SMALL__: cols3Small || EVEN3, __COLS3__: cols3 || EVEN3, __COLS3_EVEN__: EVEN3,
  __NM_SIZE__: `clamp(${NM.min}px, calc(${NM.min}px + (100vw - ${NM.from}px) * ${NM.rate}), ${NM.max}px)`,
  __T_SPEC__: T.spec, __TM_SPEC__: T.specM,
  __T_COMPACT__: T.compact, __TM_COMPACT__: T.compactM,
  __T_GRID__: T.grid, __TM_GRID__: T.gridM,
  __T_STACK__: T.stack, __TM_STACK__: T.stackM, __TM_STACK_UP__: T.stackM + 1,
  __CHIP_GAP__: chipGap,
  __CTL_COL__: N % 3 === 1 ? 'span 2' : '1 / -1',      // the controls take what is left of the last row of three
};
let css = await readFile(join(SRC, 'css', 'site.css'), 'utf8');
for (const [token, value] of Object.entries(heroTokens)) css = css.split(token).join(String(value));
if (/__[A-Z_]+__/.test(css)) fail('site.css still has an unfilled token');
if (!flag('no-minify')) css = minifyCss(css);

// one script: the modules in dependency order, their import and export words removed
let js = '';
for (const name of ['assembly-core.js', 'hero.js', 'contact.js', 'main.js']) {
  const source = await readFile(join(SRC, 'js', name), 'utf8');
  js += source.replace(/^import [^;]+ from '[^']+';\n/gm, '').replace(/^export (?=(const|let|function|async function|class) )/gm, '') + '\n';
}
if (/^\s*(import|export)\s/m.test(js)) fail('the bundle still has an import or export statement');
js = `(() => {\n'use strict';\n${js}})();\n`;
if (!flag('no-minify')) js = minifyJs(js);
try { new vm.Script(js, { filename: 'app.js' }); } catch (err) { fail(`the bundled script does not parse: ${err.message}`); }

const fingerprint = (data) => createHash('sha256').update(data).digest('hex').slice(0, 10);
const CSS_URL = `/assets/site.${fingerprint(css)}.css`;
const JS_URL = `/assets/app.${fingerprint(js)}.js`;
const FONT_URL = '/assets/fonts/assembly-draft.woff2';

const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; "
  + "connect-src 'self'; worker-src 'self'; form-action 'self'; base-uri 'self'; frame-ancestors 'none'; object-src 'none'";

/* ───────── shared markup ───────── */

const files = new Map();          // path → string | Buffer
const pages = [];                 // { path, file, lastmod }

const jsonLd = (data) => `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`;

function head({ title, description, path, type = 'website', home = false, ld = null, published = null }) {
  const url = path === null ? null : abs(path);
  return `<!doctype html>
<html lang="en-CA">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<meta name="robots" content="${url ? 'index, follow, max-snippet:-1, max-image-preview:large, max-video-preview:-1' : 'noindex'}">
${url ? `<link rel="canonical" href="${url}">\n` : ''}<meta name="author" content="${esc(person.name)}">
<meta name="generator" content="${esc(edition.generator)}">
<meta name="theme-color" content="#ebe6d9">
<meta name="color-scheme" content="light">
<meta property="og:site_name" content="${esc(person.name)}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:type" content="${type}">
${url ? `<meta property="og:url" content="${url}">\n` : ''}<meta property="og:locale" content="en_CA">
<meta property="og:image" content="${abs('/og.png')}">
<meta property="og:image:type" content="image/png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${esc(`${person.name}, ${dot(person.role)} ${drawingLabel}`)}">
${published ? `<meta property="article:published_time" content="${published}">\n<meta property="article:author" content="${esc(person.name)}">\n` : ''}<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(description)}">
<meta name="twitter:image" content="${abs('/og.png')}">
<link rel="icon" href="/favicon.ico" sizes="16x16 32x32 48x48">
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="alternate" type="application/rss+xml" title="${esc(person.name)} \u2014 Notes" href="/feed.xml">
<link rel="preload" href="${FONT_URL}" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="${CSS_URL}">
${home ? `<script src="${JS_URL}" defer></script>\n` : ''}${ld ? jsonLd(ld) + '\n' : ''}</head>`;
}

const sections = (current) => [
  ['01', 'Works', current === 'home' ? '#works' : '/#works', false],
  ['02', 'Notes', current === 'home' ? '#notes' : '/notes', current === 'notes' ? 'page' : current === 'note' ? 'true' : false],
  ['03', 'Contact', current === 'home' ? '#contact' : '/#contact', false],
].map(([n, label, href, here]) => `<a href="${href}"${here ? ` aria-current="${here}"` : ''}><b>${n}</b>${label}</a>`).join('');

const foot = () => `<footer class="foot">
<p>${esc(person.name)} \u00b7 ${edition.edition === '01' ? esc(person.location.city) : `Edition ${esc(edition.edition)}`}</p>
<nav aria-label="Site">
<a href="/notes">Notes</a>
<a href="/colophon">${esc(site.colophon.footerLabel || 'Colophon')}</a>
<a href="/llms.txt">llms.txt</a>
<a href="/feed.xml">RSS</a>
<a href="${esc(person.github.url)}">GitHub</a>
<a href="mailto:${esc(person.email)}">${esc(person.email)}</a>
</nav>
</footer>`;

const noteRow = (n, tag) => `<li class="n-row">
<span class="n-no">${esc(n.number)}</span>
<${tag} class="n-t"><a href="${n.path}"><span>${esc(n.title)}</span></a></${tag}>
<p class="n-sum">${esc(n.summary)}</p>
<p class="n-meta"><time datetime="${n.date}">${n.date}</time> \u00b7 ${n.minutes} min</p>
</li>`;

function subpage({ head: headHtml, current, body }) {
  return `${headHtml}
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="top">
<a class="top-name" href="/">${esc(person.name)}</a>
<nav class="idx" aria-label="Sections">${sections(current)}</nav>
</header>
<main class="page" id="main">
${body}
</main>
${foot()}
</body>
</html>
`;
}

function addPage(path, html, lastmod) {
  const file = path === '/' ? 'index.html' : path.slice(1) + '.html';
  files.set(file, html);
  if (lastmod) pages.push({ path, lastmod });
}

/* ───────── home ───────── */

function hero() {
  const words = person.name.trim().split(/\s+/);
  const says = ((person.pronunciation && person.pronunciation.respelling) || '').trim().split(/\s+/).filter(Boolean);
  const dimensioned = says.length === words.length;
  const name = words.map((w, i) => `<span class="w">${esc(w)}${dimensioned ? `<i class="dim" aria-hidden="true"><b>${esc(says[i])}</b></i>` : ''}</span>`).join(' ');
  const headline = person.headline || person.role;
  const role = headline.includes(studio.name)
    ? esc(headline).replace(esc(studio.name), `<a href="${esc(studio.url)}"><span>${esc(studio.name)}</span></a>`)
    : `${esc(headline)} \u00b7 <a href="${esc(studio.url)}"><span>${esc(studio.name)}</span></a>`;
  const craft = craftLines;
  const rows = works.map((w, i) => `<li>
<a class="row" href="#work-${esc(w.id)}"><span class="no">${no(i)}</span><span class="nm">${esc(w.name)}</span><span class="md">${esc(w.medium)}</span></a>
<template><div class="spec"><div class="spec-in"><p class="sum">${esc(w.summary)}</p>${w.needsNetworkFor ? `<dl><div><dt>Network</dt><dd>${esc(w.needsNetworkFor)}</dd></div></dl>` : ''}<p class="act"><a class="go" href="${esc(w.url)}"><span class="sr">${esc(w.name)} \u2014 </span><span class="gl">${esc(host(w.url))}</span></a><span class="st">${esc(status(w))}</span></p></div></div></template>
</li>`).join('\n');
  const still = (cls, width, height, travel) => assemblySvg(plan, { cls: `still ${cls}`, width, height, travel, label: drawingLabel });
  return `<div class="sheet" id="sheet">
<div class="frame" aria-hidden="true">
<div class="zones zt"><i>6</i><i>5</i><i>4</i><i>3</i><i>2</i><i>1</i></div>
<div class="zones zb"><i>6</i><i>5</i><i>4</i><i>3</i><i>2</i><i>1</i></div>
<div class="zones zl"><i>D</i><i>C</i><i>B</i><i>A</i></div>
<div class="zones zr"><i>D</i><i>C</i><i>B</i><i>A</i></div>
</div>
<header class="title">
<h1 class="name${dimensioned ? '' : ' plain'}">${name}</h1>
${says.length ? `<p class="sr">Pronounced ${esc(says.join(' '))}.</p>\n` : ''}<p class="role">${role}</p>
${craft.length > 1 ? `<div class="notes">
<p class="k" id="gn-h">General notes</p>
<ol aria-labelledby="gn-h">${craft.map((line) => `<li>${esc(line)}</li>`).join('')}</ol>
</div>\n` : craft.length ? `<div class="notes one">
<p class="k">Note</p>
<p class="note">${esc(craft[0])}</p>
</div>\n` : ''}</header>
<nav class="idx" aria-label="Sections">${sections('home')}</nav>
<div class="stage" id="stage"><noscript>${still('still-wide', 660, 455, plan.wide)}${still('still-tall', 350, 455, plan.tall)}</noscript></div>
<section class="parts" id="parts" aria-labelledby="parts-h">
<div class="parts-h"><h2 class="k" id="parts-h">Parts list <span>${count(N, 'work')} \u00b7 1 assembly</span></h2><button type="button" class="x" id="d-x" aria-label="Close this part and show the full parts list"><span>Close</span></button></div>
<ol class="rows" id="rows">
${rows}
<li class="ctl" hidden><button type="button" class="toggle" id="toggle" data-state="exploded"><span class="t-a">Assemble</span><span class="t-b">Explode</span></button><button type="button" class="turn" id="turn" aria-label="Turn the drawing">Turn</button></li>
</ol>
<div class="detail" id="detail" aria-live="polite" hidden></div>
</section>
<canvas id="dwg" class="dwg" hidden tabindex="0" role="application" aria-roledescription="drawing" aria-label="${esc(drawingLabel)}" aria-describedby="dwg-help" data-plan="${esc(JSON.stringify(packPlan(plan)))}"></canvas>
<p class="sr" id="dwg-help">Drag, or use the arrow keys, to turn the drawing. ${N > 1 ? `Keys 1 to ${Math.min(9, N)} select a part` : 'Key 1 selects the part'}, Escape clears the selection, E explodes or assembles, Home resets the view. The parts list gives the same parts as text.</p>
<div class="tb">
<div class="cell"><span class="k">Title</span><span class="v">${esc(person.name)} \u2014 ${esc(person.role)}</span></div>
<a class="cell" href="${esc(studio.url)}"><span class="k">Studio</span><span class="v">${esc(bare(studio.url))}</span></a>
<a class="cell" href="${esc(person.github.url)}"><span class="k">Source</span><span class="v">${esc(bare(person.github.url))}</span></a>
<a class="cell" href="mailto:${esc(person.email)}"><span class="k">Contact</span><span class="v">${esc(person.email)}</span></a>
<div class="cell"><span class="k">Drawn in</span><span class="v">${esc(person.location.city)}${person.location.coordinates ? ` \u00b7 ${esc(person.location.coordinates)}` : ''}</span></div>
<div class="cell"><span class="k" id="hint-k" data-live="View \u00b7 drag to turn">View</span><span class="v" id="hint">Axonometric</span></div>
</div>
</div>`;
}

const status = (w) => [w.status, w.year].filter(Boolean).join(' \u00b7 ');

function worksBand() {
  const rows = works.map((w, i) => `<li class="work${w.needsNetworkFor ? ' has-net' : ''}" id="work-${esc(w.id)}">
<span class="w-no" aria-hidden="true">${no(i)}</span>
<span class="w-fig">${partSvg(plan, i, { unit: 26, weight: 0.9 })}</span>
<div class="w-id"><h3 class="w-nm"><span class="sr">${no(i)}. </span>${esc(w.name)}</h3><p class="w-md">${esc(w.medium)}</p>${status(w) ? `<p class="w-st">${esc(status(w))}</p>` : ''}</div>
<p class="w-sum">${esc(w.summary)}</p>
${w.needsNetworkFor ? `<p class="w-net"><span class="k">Network:</span> ${esc(w.needsNetworkFor)}</p>\n` : ''}<p class="w-act"><a class="go" href="${esc(w.url)}"><span class="sr">${esc(w.name)} \u2014 </span><span class="gl">${esc(host(w.url))}</span></a></p>
</li>`).join('\n');
  return `<section class="band" id="works" aria-labelledby="works-h">
<header class="band-h"><h2 id="works-h">01<i aria-hidden="true"> \u00b7 </i><span class="sr"> </span>Works</h2><p class="k">Parts list in full <span>${count(N, 'work')}</span></p></header>
<ol class="ledger${anyNetwork ? ' nets' : ''}">
${rows}
</ol>
<div class="co">
<div><p class="k">Company</p><h3 class="co-nm">${esc(studio.name)}</h3></div>
<div><p class="co-sum">${esc(studio.summary)}</p><dl class="co-dl"><div><dt>Founder</dt><dd>${esc(person.name)}</dd></div>${studio.location ? `<div><dt>Based in</dt><dd>${esc(studio.location)}</dd></div>` : ''}</dl></div>
<div class="co-act"><a class="go" href="${esc(studio.url)}"><span class="sr">${esc(studio.name)} \u2014 </span><span class="gl">${esc(host(studio.url))}</span></a></div>
</div>
</section>`;
}

function notesBand() {
  return `<section class="band" id="notes" aria-labelledby="notes-h">
<header class="band-h"><h2 id="notes-h">02<i aria-hidden="true"> \u00b7 </i><span class="sr"> </span>Notes</h2><p class="k">Index <span>${count(notes.length, 'note')}</span></p></header>
${notes.length ? `<ol class="n-list">\n${notes.map((n) => noteRow(n, 'h3')).join('\n')}\n</ol>` : '<p class="body">No notes yet.</p>'}
<p class="more"><a class="tl" href="/notes"><span>All notes</span></a><a class="tl" href="/feed.xml"><span>RSS feed</span></a></p>
</section>`;
}

function contactBand() {
  const place = [person.location.city, person.location.region, person.location.country].filter(Boolean).join(', ');
  return `<section class="band" id="contact" aria-labelledby="contact-h">
<header class="band-h"><h2 id="contact-h">03<i aria-hidden="true"> \u00b7 </i><span class="sr"> </span>Contact</h2><p class="k">${esc(place)}</p></header>
<div class="contact">
<div class="c-lead">
<h3 class="c-h">Get in touch</h3>
<p class="c-p">${esc(person.contactPrompt || 'Email is the fastest way to reach me.')} I\u2019ll reply soon.</p>
<p class="c-mail"><a href="mailto:${esc(person.email)}" id="email" data-address="${esc(person.email)}"><span>${esc(person.email)}</span></a><button type="button" class="copy" id="copy" data-done="Copied" hidden>Copy</button><span class="sr" id="copy-said" role="status"></span></p>
<ul class="c-links">
<li><a href="${esc(person.github.url)}"><span class="k">GitHub</span><span class="v">${esc(bare(person.github.url))}</span></a></li>
<li><a href="${esc(studio.url)}"><span class="k">Studio</span><span class="v">${esc(bare(studio.url))}</span></a></li>
</ul>
</div>
<div class="c-form">
<p class="msg msg-ok" id="contact-sent" role="status" tabindex="-1">Sent. Thank you \u2014 I\u2019ll reply soon.</p>
<p class="msg msg-err" id="contact-error" role="alert" tabindex="-1"><span class="m-t">That did not send.</span> <span class="m-d">Please email <a href="mailto:${esc(person.email)}"><span>${esc(person.email)}</span></a> directly.</span></p>
<form id="contact-form" method="post" action="/api/contact" accept-charset="utf-8">
<div class="f"><label for="f-name">Name</label><input id="f-name" name="name" type="text" autocomplete="name" required maxlength="120"></div>
<div class="f"><label for="f-contact">Email</label><input id="f-contact" name="contact" type="email" autocomplete="email" inputmode="email" autocapitalize="off" spellcheck="false" required maxlength="254"></div>
<div class="f"><label for="f-message">Message</label><textarea id="f-message" name="message" rows="5" required minlength="4" maxlength="7000"></textarea></div>
<div class="hp"><label for="f-hp">Leave this field empty</label><input id="f-hp" name="kg_hp" type="text" tabindex="-1" autocomplete="off"></div>
<input type="hidden" name="form_elapsed_s" value="-1">
<div class="f-foot"><button type="submit" class="go send" data-busy="Sending"><span class="gl">Send</span></button><p class="f-note">One email to my inbox. Nothing is stored on this site.</p></div>
</form>
</div>
</div>
</section>`;
}

function homeGraph(title, description) {
  const personId = abs('/#person');
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Person',
        '@id': personId,
        name: person.name,
        url: abs('/'),
        jobTitle: 'Founder',
        description: person.bio || description,
        email: 'mailto:' + person.email,
        address: {
          '@type': 'PostalAddress',
          addressLocality: person.location.city,
          addressRegion: person.location.region,
          addressCountry: person.location.countryCode || person.location.country,
        },
        sameAs: [person.github.url],
        knowsAbout: [
          'iOS app development',
          'macOS software',
          'Local-first web applications',
          'Consumer software publishing',
        ],
        mainEntityOfPage: { '@id': abs('/#webpage') },
      },
      {
        '@type': 'Organization',
        '@id': studio.organizationId,
        name: studio.name,
        url: studio.url.replace(/\/+$/, '') + '/',
        description: studio.summary,
        founder: { '@id': personId },
      },
      {
        '@type': 'WebSite',
        '@id': abs('/#website'),
        url: abs('/'),
        name: person.name,
        description,
        inLanguage: 'en-CA',
        publisher: { '@id': personId },
      },
      {
        '@type': 'WebPage',
        '@id': abs('/#webpage'),
        url: abs('/'),
        name: title,
        description,
        inLanguage: 'en-CA',
        isPartOf: { '@id': abs('/#website') },
        about: { '@id': personId },
        mainEntity: { '@id': personId },
        hasPart: { '@id': abs('/#works') },
        primaryImageOfPage: { '@type': 'ImageObject', url: abs('/og.png'), width: 1200, height: 630 },
        dateModified: modified,
      },
      {
        '@type': 'ItemList',
        '@id': abs('/#works'),
        name: 'Works',
        numberOfItems: N,
        itemListElement: works.map((w, i) => ({
          '@type': 'ListItem',
          position: i + 1,
          item: {
            '@type': w.schemaType || 'SoftwareApplication',
            name: w.name,
            url: w.url,
            description: w.summary,
            ...(w.applicationCategory ? { applicationCategory: w.applicationCategory } : {}),
            ...(w.operatingSystem ? { operatingSystem: w.operatingSystem } : {}),
            creator: { '@id': personId },
          },
        })),
      },
    ],
  };
}

{
  const headline = person.headline || person.role;
  const title = `${person.name} \u2014 ${headline}`;
  const lower = headline[0].toLowerCase() + headline.slice(1);
  const description = `${person.name}, ${lower}${/[.!?]$/.test(lower) ? '' : '.'} ${person.craftLine || ''}`.trim();
  addPage('/', `${head({ title, description, path: '/', type: 'profile', home: true, ld: homeGraph(title, description) })}
<body>
<a class="skip" href="#works">Skip to works</a>
<main>
${hero()}
<div class="sheet2">
<div class="frame" aria-hidden="true"></div>
${worksBand()}
${notesBand()}
${contactBand()}
</div>
</main>
${foot()}
</body>
</html>
`, modified);
}

/* ───────── notes ───────── */

{
  const title = `Notes \u2014 ${person.name}`;
  const description = notes.length
    ? `Notes by ${person.name}: ${notes.map((n) => n.title).join('; ')}.`
    : `Notes by ${person.name}.`;
  const ld = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'CollectionPage',
        '@id': abs('/notes#webpage'),
        url: abs('/notes'),
        name: title,
        description,
        inLanguage: 'en-CA',
        isPartOf: { '@id': abs('/#website') },
        about: { '@id': abs('/#person') },
        breadcrumb: { '@id': abs('/notes#breadcrumb') },
        dateModified: latestNoteDate,
        mainEntity: {
          '@type': 'ItemList',
          numberOfItems: notes.length,
          itemListElement: notes.map((n, i) => ({
            '@type': 'ListItem',
            position: i + 1,
            url: abs(n.path),
            name: n.title,
          })),
        },
      },
      {
        '@type': 'BreadcrumbList',
        '@id': abs('/notes#breadcrumb'),
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: person.name, item: abs('/') },
          { '@type': 'ListItem', position: 2, name: 'Notes', item: abs('/notes') },
        ],
      },
    ],
  };
  addPage('/notes', subpage({
    head: head({ title, description, path: '/notes', ld }),
    current: 'notes',
    body: `<header class="page-h">
<p class="k">Index <span>${count(notes.length, 'note')}</span></p>
<h1>Notes</h1>
</header>
${notes.length ? `<ol class="n-list">\n${notes.map((n) => noteRow(n, 'h2')).join('\n')}\n</ol>` : '<p class="lede">No notes yet.</p>'}
<p class="more"><a class="tl" href="/feed.xml"><span>RSS feed</span></a></p>`,
  }), latestNoteDate);
}

notes.forEach((n, i) => {
  const prev = notes[i - 1], next = notes[i + 1];
  const url = abs(n.path);
  const ld = {
    '@context': 'https://schema.org',
    '@type': 'BlogPosting',
    '@id': url + '#post',
    url,
    mainEntityOfPage: { '@type': 'WebPage', '@id': url },
    headline: n.title,
    description: n.summary,
    datePublished: n.date,
    dateModified: n.date,
    inLanguage: 'en-CA',
    wordCount: n.words,
    timeRequired: `PT${n.minutes}M`,
    image: abs('/og.png'),
    author: { '@type': 'Person', '@id': abs('/#person'), name: person.name, url: abs('/') },
    publisher: { '@type': 'Person', '@id': abs('/#person'), name: person.name, url: abs('/') },
    isPartOf: { '@type': 'WebSite', '@id': abs('/#website'), url: abs('/'), name: person.name },
  };
  const link = (other, label) => `<a class="tl" href="${other.path}"><span class="k">${label}${other.number ? ` \u00b7 ${esc(other.number)}` : ''}</span><span>${esc(other.title)}</span></a>`;
  addPage(n.path, subpage({
    head: head({ title: `${n.title} \u2014 ${person.name}`, description: n.summary || n.title, path: n.path, type: 'article', ld, published: n.date }),
    current: 'note',
    body: `<article>
<header class="page-h">
<p class="k">Note${n.number ? ` <span>${esc(n.number)}</span>` : ''}</p>
<h1>${esc(n.title)}</h1>
${n.summary ? `<p class="lede">${esc(n.summary)}</p>\n` : ''}<dl class="facts">
<div><dt>Date</dt><dd><time datetime="${n.date}">${n.date}</time></dd></div>
<div><dt>Reading time</dt><dd>${n.minutes} min</dd></div>
<div><dt>Length</dt><dd>${count(n.words, 'word')}</dd></div>
<div><dt>By</dt><dd>${esc(person.name)}</dd></div>
</dl>
</header>
<div class="prose">
${n.html}
</div>
</article>
<nav class="page-f" aria-label="More notes">
${prev ? link(prev, 'Previous') : ''}${next ? link(next, 'Next') : ''}<a class="tl" href="/notes"><span>All notes</span></a>
</nav>`,
  }), n.date);
});

/* ───────── colophon ───────── */

{
  const c = site.colophon;
  const here = `Edition ${edition.edition} (${edition.name})`;
  // content/site.json describes the edition that is live when it was written; the sentence is the same for this one
  let labor = c.divisionOfLabor || '';
  if (c.edition && c.edition !== edition.edition && c.editionName) {
    const there = `Edition ${c.edition} (${c.editionName})`;
    if (labor.includes(there)) labor = labor.split(there).join(here);
    else warn(`colophon.divisionOfLabor does not name "${there}", so it is printed as written`);
  }
  const earlier = c.edition && c.edition !== edition.edition && c.editionName ? `Edition ${c.edition} \u2014 ${c.editionName}` : '';
  const description = `How ${bare(ORIGIN)} is made: Edition ${edition.edition} \u2014 ${edition.name}, who did what, the typeface and its licence, and what the site does not collect.`;
  const para = (text) => (text ? `<p>${esc(text)}</p>` : '');
  const ld = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'WebPage',
        '@id': abs('/colophon#webpage'),
        url: abs('/colophon'),
        name: `Colophon \u2014 ${person.name}`,
        description,
        inLanguage: 'en-CA',
        isPartOf: { '@id': abs('/#website') },
        about: { '@id': abs('/#person') },
        breadcrumb: { '@id': abs('/colophon#breadcrumb') },
        dateModified: modified,
      },
      {
        '@type': 'BreadcrumbList',
        '@id': abs('/colophon#breadcrumb'),
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: person.name, item: abs('/') },
          { '@type': 'ListItem', position: 2, name: 'Colophon', item: abs('/colophon') },
        ],
      },
    ],
  };
  addPage('/colophon', subpage({
    head: head({ title: `Colophon \u2014 ${person.name}`, description, path: '/colophon', ld }),
    current: 'colophon',
    body: `<header class="page-h">
<p class="k">Edition ${esc(edition.edition)} <span>${esc(edition.name)}</span></p>
<h1>Colophon</h1>
<dl class="facts">
<div><dt>Edition</dt><dd>${esc(edition.edition)} \u2014 ${esc(edition.name)}</dd></div>
<div><dt>Issued</dt><dd>${esc(edition.date)}</dd></div>
<div><dt>Content updated</dt><dd><time datetime="${modified}">${modified}</time></dd></div>
${earlier ? `<div><dt>Preceded by</dt><dd>${esc(earlier)}</dd></div>\n` : ''}</dl>
</header>
<div class="prose legal">
<h2 id="division-of-labor">Division of labor</h2>
${para(labor)}
<h2 id="editions">How an edition earns the homepage</h2>
${para(c.promotionRule)}
${para(c.archiveSeoRule)}
${para(c.methodDisclosure)}
<h2 id="drawing">The drawing</h2>
<p>The first sheet is a live axonometric drawing. Every work is one part of a single block, and every edge is clipped against every facing plane, so the hidden lines stay true at any angle. Today there ${N === 1 ? 'is one work' : `are ${spell(N)} works`}, cut from a ${dimsText} ${blockName}.</p>
<p>Seven works get a hand-cut dissection of the cube. Any other number gets a cut made by the build to the same rule: each part owns every cell in front of it along its own axis, so the parts can always come apart without touching. With scripts off, the same drawing is served as a still.</p>
<h2 id="typography">Typography</h2>
<p>Set in one typeface, Assembly Draft: a Latin subset of <a href="https://webonastick.com/fonts/routed-gothic/">Routed Gothic</a> by Darren Embry, used under the <a href="https://openfontlicense.org/open-font-license-official-text/">SIL Open Font License 1.1</a>. The licence reserves the name Routed Gothic for unmodified copies, so the subset carries its own name. The <a href="/assets/fonts/OFL.txt">licence and copyright notice</a> ship beside the font file.</p>
<h2 id="privacy">Privacy and security</h2>
<ul>
<li>No analytics, no cookies, no trackers.</li>
<li>Nothing loads from another domain: one stylesheet, one font file, and one script on the home page.</li>
<li>The contact form posts to a function on this domain, which emails the note to me. Nothing is stored on this site.</li>
<li>A strict Content-Security-Policy allows only this site\u2019s own files, with no inline scripts or styles:</li>
</ul>
<pre><code>${esc(CSP.replace(/; /g, ';\n'))}</code></pre>
<h2 id="build">Build</h2>
<p>Static files, written by one Node script with no dependencies. Works and notes are read from the same content file that every edition shares, so the facts on this page are the facts on the home page.</p>
</div>
<nav class="page-f" aria-label="More">
<a class="tl" href="/"><span>Home</span></a><a class="tl" href="/notes"><span>Notes</span></a><a class="tl" href="/llms.txt"><span>llms.txt</span></a>
</nav>`,
  }), modified);
}

/* ───────── not found ───────── */

files.set('404.html', subpage({
  head: head({ title: `Sheet not found \u2014 ${person.name}`, description: 'That address is not part of this set of drawings.', path: null }),
  current: '404',
  body: `<div class="nf">
<header class="page-h">
<p class="k">Error <span>404</span></p>
<h1>Sheet not found</h1>
<p class="lede">That address is not part of this set of drawings.</p>
<p class="more"><a class="tl" href="/"><span>Home</span></a><a class="tl" href="/#works"><span>Works</span></a><a class="tl" href="/notes"><span>Notes</span></a></p>
</header>
<div class="nf-fig">${assemblySvg(plan, { width: 420, height: 400, travel: plan.pieces.map(() => 0), label: `The assembled ${blockName}, drawn in axonometric.` })}</div>
</div>`,
}));

/* ───────── feeds and machine-readable files ───────── */

const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

// the instant a calendar date begins in the site's time zone
function startOfDay(date) {
  const [y, m, d] = date.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, d);
  const zone = person.location.timezone;
  if (!zone) return new Date(guess);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(new Date(guess)).map((p) => [p.type, p.value]));
  const local = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return new Date(guess - (local - guess));
}

files.set('feed.xml', `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/">
<channel>
<title>${xml(person.name)} \u2014 Notes</title>
<link>${abs('/notes')}</link>
<description>${xml(`Notes by ${person.name}, ${dot(person.role)}`)}</description>
<language>en-ca</language>
<lastBuildDate>${(newestFirst.length ? startOfDay(latestNoteDate) : new Date(site.updatedAt || modified)).toUTCString()}</lastBuildDate>
<atom:link href="${abs('/feed.xml')}" rel="self" type="application/rss+xml"/>
${newestFirst.map((n) => `<item>
<title>${xml(n.title)}</title>
<link>${abs(n.path)}</link>
<guid isPermaLink="true">${abs(n.path)}</guid>
<pubDate>${startOfDay(n.date).toUTCString()}</pubDate>
<description>${xml(n.summary)}</description>
<content:encoded><![CDATA[${n.html.replace(/\]\]>/g, ']]]]><![CDATA[>').replace(/ id="[^"]*"/g, '').replace(/href="\//g, `href="${ORIGIN}/`)}]]></content:encoded>
</item>`).join('\n')}
</channel>
</rss>
`);

files.set('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${pages.map((p) => `<url><loc>${abs(p.path)}</loc><lastmod>${p.lastmod}</lastmod></url>`).join('\n')}
</urlset>
`);

files.set('robots.txt', `User-agent: *\nAllow: /\n\nSitemap: ${abs('/sitemap.xml')}\n`);

files.set('llms.txt', `# ${person.name}

> ${person.bio || `${person.headline} ${person.craftLine}`}

${person.name}${person.pronunciation && person.pronunciation.respelling ? ` (pronounced ${person.pronunciation.respelling})` : ''} is the founder of ${studio.name}: ${studio.summary} Based in ${[person.location.city, person.location.country].filter(Boolean).join(', ')}. Contact: ${person.email}.

## Works

${works.map((w) => `- [${w.name}](${w.url}): ${w.medium}. ${w.summary}${w.needsNetworkFor ? ` Network: ${w.needsNetworkFor}` : ''}`).join('\n')}

## Notes

${notes.length ? notes.map((n) => `- [${n.title}](${abs(n.path)}): ${n.summary}`).join('\n') : '- None yet.'}

## Key Pages

- [Home](${abs('/')}): Who ${person.name} is, every work${anyNetwork ? ' with what it needs the network for' : ''}, and how to get in touch.
- [Notes](${abs('/notes')}): Index of all notes.
- [Colophon](${abs('/colophon')}): How the site is made, who did what, typography and privacy.
- [RSS feed](${abs('/feed.xml')}): Notes as RSS 2.0.
- [${studio.name}](${studio.url}): The company.
- [GitHub](${person.github.url}): ${person.github.handle} on GitHub.
`);

const pagesHost = bare(ORIGIN).replace(/\..*$/, '') + '.pages.dev';
files.set('_headers', `/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  X-Frame-Options: DENY
  Permissions-Policy: accelerometer=(), camera=(), geolocation=(), gyroscope=(), microphone=(), payment=(), usb=(), browsing-topics=()
  Content-Security-Policy: ${CSP}

/assets/*
  ! Cache-Control
  Cache-Control: public, max-age=31536000, immutable

/assets/fonts/*
  ! Cache-Control
  Cache-Control: public, max-age=604800

https://${pagesHost}/*
  X-Robots-Tag: noindex, nofollow

https://:branch.${pagesHost}/*
  X-Robots-Tag: noindex, nofollow
`);

files.set('_redirects', '/editions /colophon 302\n');

/* ───────── assets ───────── */

files.set(CSS_URL.slice(1), css);
files.set(JS_URL.slice(1), js);
files.set(FONT_URL.slice(1), font);
files.set('assets/fonts/OFL.txt', await readFile(join(SRC, 'fonts', 'OFL.txt')));
files.set('icon.svg', await readFile(join(SRC, 'static', 'icon.svg')));
files.set('favicon.ico', await readFile(join(SRC, 'static', 'favicon.ico')));
files.set('apple-touch-icon.png', await readFile(join(SRC, 'static', 'apple-touch-icon.png')));

/* ───────── checks: the rules this site keeps, enforced where they cannot be forgotten ───────── */

const htmlFiles = [...files.keys()].filter((f) => f.endsWith('.html'));
const idsOf = new Map();
for (const file of htmlFiles) {
  const html = String(files.get(file));
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  const twice = ids.filter((id, i) => ids.indexOf(id) !== i);
  if (twice.length) fail(`${file}: id used twice: ${[...new Set(twice)].join(', ')}`);
  idsOf.set(file, new Set(ids));
  // strict CSP: no inline script, style element, style attribute or event handler
  if (/<style[\s>]/i.test(html)) fail(`${file}: has a <style> element`);
  if (/<[^>]+\sstyle\s*=/i.test(html)) fail(`${file}: has a style attribute`);
  if (/<[^>]+\son[a-z]+\s*=/i.test(html)) fail(`${file}: has an inline event handler`);
  for (const m of html.matchAll(/<script\b([^>]*)>/gi)) {
    if (!/\ssrc=/.test(m[1]) && !/type="application\/ld\+json"/.test(m[1])) fail(`${file}: has an inline script`);
  }
  for (const m of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    try { JSON.parse(m[1]); } catch (err) { fail(`${file}: JSON-LD does not parse (${err.message})`); }
  }
}
const fileFor = (path) => (path === '/' ? 'index.html' : files.has(path.slice(1)) ? path.slice(1) : files.has(path.slice(1) + '.html') ? path.slice(1) + '.html' : null);
for (const file of htmlFiles) {
  const html = String(files.get(file)).replace(/<template>[\s\S]*?<\/template>/g, (t) => t);
  for (const m of html.matchAll(/\s(?:href|src|action)="([^"]+)"/g)) {
    const ref = m[1].replace(/&amp;/g, '&');
    if (/^(https?:|mailto:)/.test(ref)) continue;
    if (ref === '/api/contact') continue;
    const [path, hash] = ref.split('#');
    const target = path === '' ? file : path.startsWith('/') ? fileFor(path) : null;
    if (!target) fail(`${file}: link to ${ref} goes nowhere`);
    if (hash && target.endsWith('.html') && !idsOf.get(target).has(hash)) fail(`${file}: link to ${ref} has no such anchor`);
  }
}
// every character the pages set in the site's typeface must be in the subset font
{
  const have = woff2CodePoints(font);
  const missing = new Map();
  for (const file of htmlFiles) {
    const text = stripTags(String(files.get(file))
      .replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<(pre|code)\b[\s\S]*?<\/\1>/g, ' ').replace(/<head>[\s\S]*?<\/head>/, ' '));
    for (const ch of text) {
      const cp = ch.codePointAt(0);
      if (cp < 0x20 || have.has(cp)) continue;
      if (!missing.has(ch)) missing.set(ch, file);
    }
  }
  for (const m of (css + js).matchAll(/\\([0-9a-fA-F]{4})\b|\\u([0-9a-fA-F]{4})/g)) {
    const cp = parseInt(m[1] || m[2], 16);
    if (cp >= 0x20 && !have.has(cp)) missing.set(String.fromCodePoint(cp), 'the stylesheet or script');
  }
  if (missing.size) {
    warn(`not in the subset font (the browser will fall back): ${[...missing].map(([ch, where]) => `U+${ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')} "${ch}" in ${where}`).join(', ')}. Add them in tools/subset-font.py.`);
  }
}
// the entity graph, as promised
{
  const graph = JSON.parse(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(String(files.get('index.html')))[1])['@graph'];
  const one = (type) => graph.find((node) => node['@type'] === type);
  const me = one('Person');
  if (me['@id'] !== abs('/#person') || 'worksFor' in me || 'founder' in me || me.jobTitle !== 'Founder') fail('JSON-LD: the Person node is not as specified');
  if (one('Organization')['@id'] !== studio.organizationId || one('Organization').founder['@id'] !== me['@id']) fail('JSON-LD: the Organization node is not as specified');
  if (!one('WebSite') || !one('WebPage') || one('ItemList').itemListElement.length !== N) fail('JSON-LD: the graph is incomplete');
}

/* ───────── write ───────── */

if (existsSync(OUT)) {
  const there = await readdir(OUT);
  const ours = existsSync(join(OUT, 'index.html')) && (await readFile(join(OUT, 'index.html'), 'utf8')).includes(`content="${esc(edition.generator)}"`);
  if (there.length && !ours && !flag('force')) fail(`${OUT} is not empty and was not written by this build; pass --force to replace it`);
  await rm(OUT, { recursive: true, force: true });
}
for (const [file, data] of files) {
  const full = join(OUT, file);
  if (full !== OUT && !full.startsWith(OUT + sep)) fail(`refusing to write outside the output folder: ${file}`);
  await mkdir(dirname(full), { recursive: true });
  await writeFile(full, data);
}

/* ───────── og.png: the live hero, photographed ───────── */

const ogKey = fingerprint([hero(), css, js, font.toString('base64'), 'og-1'].join('\n'));
const ogCached = existsSync(OG_CACHE) && existsSync(OG_KEY) && (await readFile(OG_KEY, 'utf8')).trim() === ogKey;
let ogNote = '';
if (ogCached && CANONICAL && !flag('og')) {
  await writeFile(join(OUT, 'og.png'), await readFile(OG_CACHE));
  ogNote = 'from cache (the hero has not changed)';
} else if (findChrome() && !flag('no-og')) {
  const png = await renderOg();
  await writeFile(join(OUT, 'og.png'), png);
  if (CANONICAL) {
    await mkdir(dirname(OG_CACHE), { recursive: true });
    await writeFile(OG_CACHE, png);
    await writeFile(OG_KEY, ogKey + '\n');
  }
  ogNote = 'rendered from the live hero in headless Chrome';
} else if (existsSync(OG_CACHE)) {
  await writeFile(join(OUT, 'og.png'), await readFile(OG_CACHE));
  ogNote = 'from cache, and the hero has changed since it was rendered';
  warn('og.png is the cached render and the hero has changed since: build once with Chrome available (and without --no-og) to refresh it');
} else if (flag('no-og')) {
  ogNote = 'NOT WRITTEN (--no-og, and there is no cached render)';
  warn('og.png was not written: this output is not ready to publish');
} else fail('og.png has never been rendered and Chrome was not found (set CHROME_PATH)');
if (existsSync(join(OUT, 'og.png'))) files.set('og.png', await readFile(join(OUT, 'og.png')));

async function renderOg() {
  const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.png': 'image/png' };
  const server = createServer(async (req, res) => {
    const path = decodeURIComponent(req.url.split('?')[0]);
    const file = path === '/' ? 'index.html' : path.slice(1);
    const full = resolve(OUT, file);
    if (!full.startsWith(OUT + sep) || !existsSync(full)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': TYPES[extname(full)] || 'application/octet-stream', 'Content-Security-Policy': CSP });
    res.end(await readFile(full));
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const browser = await launchChrome();
  try {
    const page = await browser.page();
    // the desktop sheet at 1800 × 945, photographed at two-thirds scale: 1200 × 630 exactly
    await page.send('Emulation.setDeviceMetricsOverride', { width: 1800, height: 945, deviceScaleFactor: 2 / 3, mobile: false });
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await page.send('Page.enable');
    const loaded = page.wait('Page.loadEventFired');
    await page.send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` });
    await loaded;
    await page.eval('document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 120)))))');
    const drawn = await page.eval('(() => { const c = document.getElementById("dwg"); return !!c && !c.hidden && c.width > 0; })()');
    if (!drawn) throw new Error('the hero did not draw');
    const shot = await page.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 1800, height: 945, scale: 1 } });
    const png = Buffer.from(shot.data, 'base64');
    const w = png.readUInt32BE(16), h = png.readUInt32BE(20);
    if (w !== 1200 || h !== 630) throw new Error(`og.png came out ${w} × ${h}, not 1200 × 630`);
    return png;
  } finally {
    await browser.close();
    await new Promise((done) => server.close(done));
  }
}

/* ───────── report ───────── */

const br = (data) => brotliCompressSync(Buffer.from(data), { params: { [zlib.BROTLI_PARAM_QUALITY]: 11 } }).length;
const textual = /\.(html|css|js|svg|txt|xml)$|^_/;
let total = 0;
console.log(`Edition ${edition.edition} \u2014 ${edition.name}: ${count(N, 'work')} as a ${dimsText} ${blockName}${N === 7 ? ' (the hand-cut original)' : ' (cut by the build)'}, ${count(notes.length, 'note')}`);
console.log(`→ ${relative(process.cwd(), OUT) || '.'}`);
console.log(`  hero switches (window height, px): open in place > ${T.spec} (${T.specM} under 1330 wide) · full title > ${T.compact} (${T.compactM}) · single rows > ${T.grid} (${T.gridM}) · sheet layout > ${T.stack} (${T.stackM})`);
for (const file of [...files.keys()].sort()) {
  const data = files.get(file);
  const bytes = Buffer.byteLength(data);
  total += bytes;
  console.log(`  ${file.padEnd(44)} ${String(bytes).padStart(7)} B${textual.test(file) ? `  ${String(br(data)).padStart(6)} br` : ''}`);
}
console.log(`  ${`${files.size} files`.padEnd(44)} ${String(total).padStart(7)} B`);
console.log(`  og.png: ${ogNote}`);
for (const w of warnings) console.warn(`warning: ${w}`);
