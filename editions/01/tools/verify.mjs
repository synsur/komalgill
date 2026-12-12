#!/usr/bin/env node
// Edition 01 — Assembly. Drives headless Chrome against a served build and checks what the edition promises.
// Node built-ins only.
//
//   node editions/01/tools/verify.mjs --base http://127.0.0.1:4404 [--dist <built folder>] [--shots <folder>]
//                                     [--only pages,reduce,nojs,keyboard,pointer,touch,contact,function,safearea,meta,sweep]
//
// --base   the build as served by tools/serve.mjs (the strict-CSP preview server)
// --dist   the same build on disk; needed for the "function" scenario, which serves it beside the real
//          functions/api/contact.js (with delivery stubbed) to follow a form post end to end
// --shots  where to write screenshots

import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launchChrome } from './chrome.mjs';
import { createScene, fitScene, unpackSpec, YAW0, PITCH0 } from '../src/js/assembly-core.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const option = (name, fallback = null) => { const i = argv.indexOf('--' + name); return i >= 0 ? argv[i + 1] : fallback; };
const BASE = option('base', 'http://127.0.0.1:4404').replace(/\/$/, '');
const DIST = resolve(option('dist', join(HERE, '..', '..', '..', 'dist')));
const SHOTS = option('shots') ? resolve(option('shots')) : null;
const FUNCTION = resolve(option('function', join(HERE, '..', '..', '..', 'functions', 'api', 'contact.js')));
const ONLY = option('only') ? option('only').split(',') : null;
const wants = (name) => (ONLY ? ONLY.includes(name) : name !== 'sweep');
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const VIEWPORTS = {
  desktop: { width: 1440, height: 900, dsf: 1 },
  tablet: { width: 768, height: 1024, dsf: 2, mobile: true, touch: true },
  phone: { width: 390, height: 844, dsf: 3, mobile: true, touch: true },
  zoom: { width: 320, height: 256, dsf: 4 },          // a 1280 × 1024 window at 400 %
};

const results = [];
const facts = [];
function check(scn, name, ok, detail = '') {
  results.push({ scn, name, ok: !!ok, detail: String(detail || '') });
  if (!ok) console.log(`  FAIL  ${scn}: ${name}${detail ? ` — ${detail}` : ''}`);
}
const fact = (scn, text) => { facts.push(`${scn}: ${text}`); };

/* ───────── what runs inside the page ───────── */

const COUNTERS = `(() => {
  window.__draws = 0;
  const clear = CanvasRenderingContext2D.prototype.clearRect;
  CanvasRenderingContext2D.prototype.clearRect = function (...a) { window.__draws++; return clear.apply(this, a); };
  window.__csp = [];
  document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI));
})();`;

function audit() {
  const de = document.documentElement;
  const vw = de.clientWidth, vh = window.innerHeight;
  const vis = (el) => {
    if (el.closest('[hidden]')) return false;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility !== 'visible') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0.5 && r.height > 0.5;
  };
  const exempt = (el) => !!el.closest('.sr, .hp, .skip');
  const name = (el) => {
    let s = el.tagName.toLowerCase();
    if (el.id) s += '#' + el.id;
    else if (typeof el.className === 'string' && el.className.trim()) s += '.' + el.className.trim().split(/\s+/).join('.');
    const t = (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 30);
    return s + (t ? ` "${t}"` : '');
  };
  const r1 = (v) => Math.round(v * 10) / 10;
  const all = [...document.body.querySelectorAll('*')].filter((el) => !el.closest('svg') || el.tagName.toLowerCase() === 'svg');
  const shown = all.filter((el) => vis(el) && !exempt(el));
  const out = { vw, vh, scrollY: Math.round(window.scrollY), overflowX: de.scrollWidth - vw, docH: de.scrollHeight };

  // targets
  const targets = shown.filter((el) => el.matches('a[href], button, input:not([type=hidden]), textarea, select, summary, [tabindex]:not([tabindex="-1"])'));
  out.targets = targets.length;
  out.minTarget = 1e9;
  out.small = [];
  for (const el of targets) {
    const r = el.getBoundingClientRect();
    out.minTarget = Math.min(out.minTarget, r.width, r.height);
    if (r.width < 43.95 || r.height < 43.95) out.small.push(`${name(el)} ${r1(r.width)}×${r1(r.height)}`);
  }
  out.minTarget = r1(out.minTarget);

  // outside the viewport, sideways
  const outside = shown.filter((el) => { const r = el.getBoundingClientRect(); return r.left < -0.5 || r.right > vw + 0.5; });
  out.offscreen = outside.filter((el) => !outside.includes(el.parentElement)).map((el) => { const r = el.getBoundingClientRect(); return `${name(el)} ${r1(r.left)}…${r1(r.right)}`; });

  // clipped content
  out.clipped = shown.filter((el) => {
    const tag = el.tagName.toLowerCase();
    if (tag === 'canvas' || tag === 'svg' || tag === 'textarea' || tag === 'input') return false;
    const cs = getComputedStyle(el);
    if (cs.overflowX === 'visible' && cs.overflowY === 'visible') return false;
    return el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1;
  }).map((el) => `${name(el)} ${el.scrollWidth}>${el.clientWidth} or ${el.scrollHeight}>${el.clientHeight}`);

  // contrast (WCAG 2 relative luminance)
  const parse = (c) => {
    const m = /rgba?\(([^)]+)\)/.exec(c);
    if (!m) return null;
    const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  };
  const over = (top, under) => ({ r: top.r * top.a + under.r * (1 - top.a), g: top.g * top.a + under.g * (1 - top.a), b: top.b * top.a + under.b * (1 - top.a), a: 1 });
  const paper = parse(getComputedStyle(de).backgroundColor) || { r: 255, g: 255, b: 255, a: 1 };
  const bgOf = (el) => {
    const stack = [];
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      const c = parse(getComputedStyle(n).backgroundColor);
      if (c && c.a > 0) { stack.push(c); if (c.a >= 1) break; }
    }
    let bg = paper;
    for (let i = stack.length - 1; i >= 0; i--) bg = over(stack[i], bg);
    return bg;
  };
  const lum = (c) => {
    const f = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
  };
  const ratio = (a, b) => { const la = lum(a), lb = lum(b); return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05); };
  const runs = [];
  const faded = [];
  for (const el of shown) {
    if (el.closest('svg')) continue;
    const cs = getComputedStyle(el);
    if (Number(cs.opacity) < 1) faded.push(name(el));
    const measure = (color, what) => {
      const fg = parse(color);
      if (!fg) return;
      const bg = bgOf(el);
      runs.push({ s: name(el) + what, ratio: Math.round(ratio(over(fg, bg), bg) * 100) / 100 });
    };
    if ([...el.childNodes].some((n) => n.nodeType === 3 && n.nodeValue.trim()) || el.matches('input, textarea')) measure(cs.color, '');
    for (const pseudo of ['::before', '::after']) {
      const ps = getComputedStyle(el, pseudo);
      const content = ps.content || '';
      if (content !== 'none' && content !== 'normal' && /[^\s"']/.test(content.replace(/^["']|["']$/g, '')) && ps.display !== 'none') measure(ps.color, pseudo);
    }
  }
  out.texts = runs.length;
  out.lowContrast = runs.filter((t) => t.ratio < 4.5).map((t) => `${t.s} ${t.ratio}:1`);
  out.minContrast = runs.reduce((m, t) => (t.ratio < m.ratio ? t : m), { ratio: 99, s: '' });
  out.faded = faded;

  // controls with a drawn boundary: the boundary, or the fill, must stand out from what is around it
  out.lowControls = [];
  out.minControl = 99;
  for (const el of shown.filter((e) => e.matches('input:not([type=hidden]), textarea, button, a.go, a.cell'))) {
    const cs = getComputedStyle(el);
    const around = bgOf(el.parentElement);
    const sides = ['Top', 'Right', 'Bottom', 'Left'];
    const boxed = sides.every((s) => parseFloat(cs[`border${s}Width`]) > 0 && cs[`border${s}Style`] !== 'none');
    const fill = parse(cs.backgroundColor);
    const filled = fill && fill.a > 0;
    if (!boxed && !filled) continue;
    let best = 0;
    if (boxed) best = Math.min(...sides.map((s) => { const c = parse(cs[`border${s}Color`]); return c ? ratio(over(c, around), around) : 0; }));
    if (filled) best = Math.max(best, ratio(over(fill, around), around));
    best = Math.round(best * 100) / 100;
    out.minControl = Math.min(out.minControl, best);
    if (best < 3) out.lowControls.push(`${name(el)} ${best}:1`);
  }

  // the hero, when there is one
  const rect = (el) => {
    if (!el || !vis(el)) return null;
    const r = el.getBoundingClientRect();
    return { l: r1(r.left), t: r1(r.top + window.scrollY), r: r1(r.right), b: r1(r.bottom + window.scrollY), w: r1(r.width), h: r1(r.height) };
  };
  const union = (els) => {
    const rs = els.filter(vis).map((el) => el.getBoundingClientRect());
    if (!rs.length) return null;
    const l = Math.min(...rs.map((r) => r.left)), t = Math.min(...rs.map((r) => r.top)) + window.scrollY;
    const r = Math.max(...rs.map((x) => x.right)), b = Math.max(...rs.map((x) => x.bottom)) + window.scrollY;
    return { l: r1(l), t: r1(t), r: r1(r), b: r1(b), w: r1(r - l), h: r1(b - t) };
  };
  const q = (s) => document.querySelector(s);
  const sheet = q('#sheet');
  if (sheet) {
    const rows = [...document.querySelectorAll('#rows > li:not(.ctl) > .row')];
    out.hero = {
      sheet: rect(sheet), stage: rect(q('#stage')), frame: rect(q('#sheet > .frame')),
      name: union([...document.querySelectorAll('.name .w')]),
      nameBox: rect(q('.name')),
      lettering: [...document.querySelectorAll('#sheet .role, #sheet .notes')].map(rect).filter(Boolean),
      title: union([...document.querySelectorAll('.title > *')].filter((el) => !el.matches('.sr'))),
      parts: union([...document.querySelectorAll('#parts > *')]),
      idx: rect(q('#sheet > .idx')), tb: rect(q('.tb')), detail: rect(q('#detail')),
      rowMinH: rows.length ? r1(Math.min(...rows.filter(vis).map((el) => el.getBoundingClientRect().height))) : null,
      // names in the parts list that the layout has broken inside a word (a word set on two lines has two boxes)
      brokenNames: rows.filter(vis).flatMap((row) => {
        const nm = row.querySelector('.nm');
        const node = nm && nm.firstChild;
        if (!node || node.nodeType !== 3 || !vis(nm)) return [];
        const out = [];
        let at = 0;
        for (const word of node.data.split(' ')) {
          const range = document.createRange();
          range.setStart(node, at); range.setEnd(node, at + word.length);
          if (word && range.getClientRects().length > 1) out.push(word);
          at += word.length + 1;
        }
        return out;
      }),
      rowMinW: rows.length ? r1(Math.min(...rows.filter(vis).map((el) => el.getBoundingClientRect().width))) : null,
      rows: rows.length,
      selected: rows.findIndex((el) => el.getAttribute('aria-expanded') === 'true'),
      specShown: [...document.querySelectorAll('.spec')].some(vis),
      detailShown: !!q('#detail') && vis(q('#detail')),
      canvas: !!q('#dwg') && vis(q('#dwg')),
      still: [...document.querySelectorAll('#stage svg')].filter(vis).length,
      hint: q('#hint') ? q('#hint').textContent : '',
      edge: parseFloat(getComputedStyle(sheet).getPropertyValue('--edge')) || 0,
      plan: q('#dwg') ? q('#dwg').getAttribute('data-plan') : null,
      draws: window.__draws || 0,
      // an independent look at the canvas itself: inked pixels under the title's lettering
      inkUnderTitle: (() => {
        const c = q('#dwg');
        if (!c || !vis(c) || !c.width) return null;
        const ctx = c.getContext('2d');
        const sr = sheet.getBoundingClientRect();
        const k = c.width / sr.width;
        const rects = [];
        const words = [...document.querySelectorAll('.name .w')].map((e) => e.getBoundingClientRect());
        const nb = q('.name').getBoundingClientRect();
        if (words.length) rects.push([Math.min(...words.map((w) => w.left)), nb.top, Math.max(...words.map((w) => w.right)), nb.bottom]);
        for (const el of document.querySelectorAll('#sheet .role, #sheet .notes')) { const b = el.getBoundingClientRect(); if (b.width) rects.push([b.left, b.top, b.right, b.bottom]); }
        let n = 0;
        for (const [x0, y0, x1, y1] of rects) {
          const X = Math.max(0, Math.floor((x0 - sr.left) * k)), Y = Math.max(0, Math.floor((y0 - sr.top) * k));
          const w = Math.min(c.width - X, Math.ceil((x1 - x0) * k)), h = Math.min(c.height - Y, Math.ceil((y1 - y0) * k));
          if (w <= 0 || h <= 0) continue;
          const d = ctx.getImageData(X, Y, w, h).data;
          for (let i = 3; i < d.length; i += 4) if (d[i] > 8) n++;
        }
        return n;
      })(),
    };
  }
  out.csp = window.__csp || [];
  return out;
}

/* ───────── driving the page ───────── */

let browser;
const ORIGIN = new URL(BASE).origin;

async function open(path, v, o = {}) {
  const page = await browser.page();
  const base = o.base || BASE;
  const origin = new URL(base).origin;
  const log = { errors: [], http: [], external: [], requests: [], console: [] };
  page.on((msg) => {
    const p = msg.params;
    if (msg.method === 'Runtime.consoleAPICalled') {
      const text = p.args.map((a) => a.value ?? a.description ?? '').join(' ');
      (['error', 'warning', 'assert'].includes(p.type) ? log.errors : log.console).push(`console.${p.type}: ${text}`);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      log.errors.push('exception: ' + (p.exceptionDetails.exception?.description || p.exceptionDetails.text));
    } else if (msg.method === 'Log.entryAdded') {
      // the one warning this tool causes itself, by reading the canvas back to look for ink under the title
      if (/willReadFrequently/.test(p.entry.text)) return;
      if (p.entry.level === 'error' || p.entry.level === 'warning') log.errors.push(`${p.entry.source}.${p.entry.level}: ${p.entry.text}${p.entry.url ? ` (${p.entry.url})` : ''}`);
    } else if (msg.method === 'Network.requestWillBeSent') {
      log.requests.push({ url: p.request.url, method: p.request.method, postData: p.request.postData, headers: p.request.headers });
      if (!/^(data:|about:|blob:)/.test(p.request.url) && !p.request.url.startsWith(origin)) log.external.push(p.request.url);
    } else if (msg.method === 'Network.responseReceived') {
      if (p.response.status >= 400) log.http.push(`${p.response.status} ${p.response.url}`);
    } else if (msg.method === 'Network.loadingFailed') {
      if (!p.canceled) log.errors.push(`loading failed: ${p.errorText}`);
    } else if (msg.method === 'Audits.issueAdded') {
      log.errors.push(`issue: ${p.issue.code} ${JSON.stringify(p.issue.details).slice(0, 260)}`);
    }
  });
  for (const domain of ['Page', 'Runtime', 'Log', 'Network', 'Audits']) await page.send(domain + '.enable');
  await page.send('Emulation.setDeviceMetricsOverride', { width: v.width, height: v.height, deviceScaleFactor: v.dsf || 1, mobile: !!v.mobile });
  if (v.touch) await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  if (o.reduce) await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  if (o.nojs) await page.send('Emulation.setScriptExecutionDisabled', { value: true });
  else await page.send('Page.addScriptToEvaluateOnNewDocument', { source: COUNTERS });
  if (o.insets) await page.send('Emulation.setSafeAreaInsetsOverride', { insets: o.insets });
  if (o.before) await o.before(page);
  const loaded = page.wait('Page.loadEventFired', 20000);
  await page.send('Page.navigate', { url: base + path });
  await loaded;
  await settle(page, o);
  return { page, log, v };
}

// the page is at rest once fonts are in and nothing has been drawn for 400 ms
async function settle(page, o = {}) {
  await page.eval('document.fonts.ready.then(() => true)');
  if (o.nojs) { await sleep(200); return; }
  let last = -1, still = 0;
  for (let i = 0; i < 90 && still < 4; i++) {
    const n = await page.eval('window.__draws || 0');
    if (n === last) still++; else { still = 0; last = n; }
    await sleep(100);
  }
}

async function shot(page, name, o = {}) {
  if (!SHOTS) return;
  const params = { format: 'png' };
  if (o.clip) { params.clip = { ...o.clip, scale: 1 }; params.captureBeyondViewport = true; }
  const { data } = await page.send('Page.captureScreenshot', params);
  await writeFile(join(SHOTS, name + '.png'), Buffer.from(data, 'base64'));
}
// the whole page as a run of screenshots, each `rows` CSS pixels tall
async function pageShots(page, name, rows) {
  if (!SHOTS) return;
  const { cssContentSize: size } = await page.send('Page.getLayoutMetrics');
  for (let y = 0, i = 1; y < size.height - 1; y += rows, i++) {
    await shot(page, `${name}-${String(i).padStart(2, '0')}`, { clip: { x: 0, y, width: size.width, height: Math.min(rows, size.height - y) } });
  }
}

const KEYS = {
  Tab: [9, 'Tab'], Enter: [13, 'Enter', '\r'], Escape: [27, 'Escape'], ' ': [32, 'Space', ' '], Home: [36, 'Home'],
  ArrowLeft: [37, 'ArrowLeft'], ArrowUp: [38, 'ArrowUp'], ArrowRight: [39, 'ArrowRight'], ArrowDown: [40, 'ArrowDown'],
};
async function key(page, k, o = {}) {
  let vk, code, text;
  if (KEYS[k]) [vk, code, text] = KEYS[k];
  else { vk = k.toUpperCase().charCodeAt(0); code = /\d/.test(k) ? 'Digit' + k : 'Key' + k.toUpperCase(); text = k; }
  const base = { key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: o.shift ? 8 : 0 };
  await page.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...base, ...(text ? { text } : {}) });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
}
async function mouse(page, type, x, y, o = {}) {
  await page.send('Input.dispatchMouseEvent', { type, x, y, button: o.button || (type === 'mouseMoved' && !o.down ? 'none' : 'left'), buttons: o.down || type === 'mousePressed' ? 1 : 0, clickCount: o.clicks || (type === 'mouseMoved' ? 0 : 1), pointerType: 'mouse' });
}
async function click(page, x, y) {
  await mouse(page, 'mouseMoved', x, y);
  await mouse(page, 'mousePressed', x, y);
  await mouse(page, 'mouseReleased', x, y);
}
const centre = (page, selector) => page.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.scrollIntoView({ block: 'center', behavior: 'instant' }); const r = el.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
async function clickOn(page, selector) { const [x, y] = await centre(page, selector); await click(page, x, y); }
const frames = (page, n = 2) => page.eval(`new Promise((done) => { let k = ${n}; const tick = () => (--k <= 0 ? done(true) : requestAnimationFrame(tick)); requestAnimationFrame(tick); })`);

// where the drawing's balloons are at rest: the same fit hero.js makes, from the same rectangles
function balloonsAtRest(hero) {
  const spec = unpackSpec(JSON.parse(hero.plan));
  const scene = createScene(spec);
  const s = hero.stage, sheet = hero.sheet, f = hero.frame;
  const m = hero.edge + 4;
  let top = f.t - sheet.t + m;
  if (hero.idx && hero.idx.b <= s.t + 1) top = Math.max(top, hero.idx.b - sheet.t + 5);
  const pad = 10;
  const local = (r) => [r.l - sheet.l - pad, r.t - sheet.t - pad, r.r - sheet.l + pad, r.b - sheet.t + pad];
  const keepOut = [];
  if (hero.name && hero.nameBox) keepOut.push(local({ l: hero.name.l, r: hero.name.r, t: hero.nameBox.t, b: hero.nameBox.b }));
  for (const r of hero.lettering) keepOut.push(local(r));
  const fit = fitScene(scene, spec, {
    stage: [s.l - sheet.l, s.t - sheet.t, s.r - sheet.l, s.b - sheet.t],
    box: [f.l - sheet.l + m, top, f.r - sheet.l - m, f.b - sheet.t - m],
    small: hero.edge < 20,
    keepOut,
  });
  scene.place(fit.place);
  for (let p = 0; p < scene.n; p++) scene.off[p] = fit.travel[p];
  scene.build(YAW0, PITCH0);
  scene.settle(1);
  return { n: scene.n, S: fit.place.S, br: scene.br, at: Array.from({ length: scene.n }, (_, p) => [scene.bx[p] + sheet.l, scene.by[p] + sheet.t]) };
}

/* ───────── checks shared by every page ───────── */

function pageChecks(scn, a, log, o = {}) {
  const errors = log.errors.filter((e) => !(o.allow && o.allow.test(e)));
  check(scn, 'no console, CSP or script errors', errors.length === 0 && a.csp.length === 0, [...errors, ...a.csp].slice(0, 3).join(' | '));
  check(scn, 'no HTTP errors', log.http.length === (o.http || 0), log.http.join(' | '));
  check(scn, 'no requests to another origin', log.external.length === 0, log.external.join(' '));
  check(scn, 'overflowX = 0', a.overflowX === 0, `scrollWidth − clientWidth = ${a.overflowX}`);
  check(scn, 'every target ≥ 44 px', a.small.length === 0, a.small.slice(0, 6).join('; '));
  check(scn, 'nothing reaches outside the viewport', a.offscreen.length === 0, a.offscreen.slice(0, 4).join('; '));
  check(scn, 'nothing is clipped', a.clipped.length === 0, a.clipped.slice(0, 4).join('; '));
  check(scn, 'text contrast ≥ 4.5:1', a.lowContrast.length === 0, a.lowContrast.slice(0, 5).join('; '));
  check(scn, 'control boundaries ≥ 3:1', a.lowControls.length === 0, a.lowControls.slice(0, 5).join('; '));
  check(scn, 'no faded text', a.faded.length === 0, a.faded.slice(0, 3).join('; '));
  fact(scn, `overflowX ${a.overflowX} · ${a.targets} targets, smallest side ${a.minTarget}px · ${a.texts} text runs, lowest contrast ${a.minContrast.ratio}:1 · lowest control boundary ${a.minControl === 99 ? 'n/a' : a.minControl + ':1'} · page ${a.vw}×${a.docH}`);
}

const hits = (a, b, pad = 0.5) => !!a && !!b && a.l < b.r - pad && b.l < a.r - pad && a.t < b.b - pad && b.t < a.b - pad;
function heroChecks(scn, a, o = {}) {
  const h = a.hero;
  const taller = h.sheet.h - a.vh;
  if (!o.mayGrow) check(scn, 'the hero is exactly one viewport tall', Math.abs(taller) <= 0.6, `sheet ${h.sheet.h}px in a ${a.vh}px window`);
  check(scn, 'the drawing has room', h.stage.w >= 200 && h.stage.h >= 200, `stage ${h.stage.w}×${h.stage.h}`);
  check(scn, 'name clear of the section index', !hits(h.name, h.idx), JSON.stringify([h.name, h.idx]));
  check(scn, 'title clear of the parts list', !hits(h.title, h.parts), JSON.stringify([h.title, h.parts]));
  check(scn, 'parts list clear of the title block', !hits(h.parts, h.tb), JSON.stringify([h.parts, h.tb]));
  check(scn, 'title clear of the section index', !hits(h.title, h.idx), JSON.stringify([h.title, h.idx]));
  check(scn, 'everything inside the sheet border', [h.title, h.parts, h.idx, h.tb].every((r) => !r || (r.l >= h.frame.l + h.edge - 0.5 && r.r <= h.frame.r - h.edge + 0.5 && r.t >= h.frame.t + h.edge - 0.5 && r.b <= h.frame.b - h.edge + 0.5)), JSON.stringify({ frame: h.frame, title: h.title, parts: h.parts, idx: h.idx, tb: h.tb }));
  if (h.rowMinH !== null) check(scn, 'parts-list rows ≥ 44 px', h.rowMinH >= 43.95 && h.rowMinW >= 43.95, `smallest ${h.rowMinW}×${h.rowMinH}`);
  if (h.rowMinH !== null) check(scn, 'no parts-list name is broken inside a word', h.brokenNames.length === 0, h.brokenNames.length ? `broken: ${h.brokenNames.join(', ')}` : '');
  if (h.inkUnderTitle !== null) check(scn, 'the drawing puts no ink under the title lettering', h.inkUnderTitle === 0, `${h.inkUnderTitle} inked canvas pixels under the name, role or notes`);
}

/* ───────── scenarios ───────── */

async function sitePaths() {
  const xml = await (await fetch(BASE + '/sitemap.xml')).text();
  return [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1]).pathname);
}

async function scenarioPages(paths) {
  for (const [vname, v] of Object.entries(VIEWPORTS)) {
    for (const path of [...paths, '/no-such-sheet']) {
      const missing = path === '/no-such-sheet';
      const scn = `${vname} ${v.width}×${v.height} ${path}`;
      const { page, log } = await open(path, v);
      const a = await page.eval(`(${audit})()`);
      pageChecks(scn, a, log, missing ? { http: 1, allow: /status of 404/ } : {});
      const slug = path === '/' ? 'home' : path.slice(1).replace(/\//g, '-');
      if (path === '/') {
        const h = a.hero;
        heroChecks(scn, a, { mayGrow: vname === 'zoom' });
        check(scn, 'the live drawing is running', h.canvas && h.draws > 0 && h.still === 0, `canvas ${h.canvas}, draws ${h.draws}, stills ${h.still}`);
        check(scn, 'the drawing rests at the home view', h.hint === 'Az 038\u00b0 \u00b7 El 29\u00b0', h.hint);
        const ta = await page.eval("getComputedStyle(document.getElementById('dwg')).touchAction");
        check(scn, 'canvas allows vertical scroll and pinch zoom', ta.includes('pan-y') && ta.includes('pinch-zoom'), ta);
        if (vname === 'phone') {
          const sizes = await page.eval("(() => { const r = document.querySelector('.role'), n = document.querySelector('.note'); return [r ? parseFloat(getComputedStyle(r).fontSize) : 0, n ? parseFloat(getComputedStyle(n).fontSize) : 0]; })()");
          if (sizes[1]) check(scn, 'mobile note text does not exceed role text size', sizes[1] <= sizes[0], `note ${sizes[1]}px vs role ${sizes[0]}px`);
        }
        fact(scn, `hero ${h.sheet.w}×${h.sheet.h} in a ${a.vw}×${a.vh} window · stage ${h.stage.w}×${h.stage.h} · rows ${h.rowMinW}×${h.rowMinH} min · ${h.draws} frames drawn to rest`);
        await shot(page, `${vname}-home-hero`);
        // every part, opened in turn
        let worst = 0, least = 1e9, smallest = 1e9;
        for (let i = 0; i < h.rows; i++) {
          await page.eval(`document.querySelectorAll('#rows > li:not(.ctl) > .row')[${i}].click()`);
          await settle(page);
          const b = await page.eval(`(${audit})()`);
          const sc = `${scn} part ${i + 1}`;
          check(sc, 'opens', b.hero.selected === i && (b.hero.specShown || b.hero.detailShown), `selected ${b.hero.selected}, spec ${b.hero.specShown}, detail ${b.hero.detailShown}`);
          check(sc, 'overflowX = 0', b.overflowX === 0, String(b.overflowX));
          check(sc, 'every target ≥ 44 px', b.small.length === 0, b.small.slice(0, 5).join('; '));
          check(sc, 'nothing reaches outside the viewport', b.offscreen.length === 0, b.offscreen.slice(0, 3).join('; '));
          check(sc, 'nothing is clipped', b.clipped.length === 0, b.clipped.slice(0, 3).join('; '));
          check(sc, 'text contrast ≥ 4.5:1', b.lowContrast.length === 0, b.lowContrast.slice(0, 4).join('; '));
          heroChecks(sc, b, { mayGrow: vname === 'zoom' });
          worst = Math.max(worst, b.hero.sheet.h - b.vh);
          least = Math.min(least, b.hero.stage.h);
          smallest = Math.min(smallest, b.minTarget);
          if (i === 2) await shot(page, `${vname}-home-part3`);
          await page.eval(`document.querySelectorAll('#rows > li:not(.ctl) > .row')[${i}].click()`);
          await settle(page);
        }
        fact(scn, `with a part open: hero at most ${Math.round(worst * 10) / 10}px taller than the window, stage at least ${least}px tall, smallest target ${smallest}px`);
        await pageShots(page, `${vname}-home-page`, vname === 'desktop' ? 1500 : vname === 'tablet' ? 1400 : vname === 'phone' ? 1300 : 640);
      } else {
        await pageShots(page, `${vname}-${missing ? '404' : slug}`, vname === 'desktop' ? 1500 : vname === 'tablet' ? 1400 : vname === 'phone' ? 1300 : 640);
      }
      // Chrome's own contrast pass, as a second opinion
      const before = log.errors.length;
      await page.send('Audits.checkContrast', { reportAAA: false }).catch(() => {});
      await sleep(250);
      const low = log.errors.slice(before).filter((e) => /LowTextContrast/.test(e));
      check(scn, "Chrome's contrast audit finds nothing", low.length === 0, low.slice(0, 2).join(' | '));
      await page.close();
    }
  }
}

async function scenarioReduce() {
  for (const vname of ['desktop', 'phone']) {
    const v = VIEWPORTS[vname];
    const scn = `reduce-motion ${v.width}×${v.height}`;
    const { page, log } = await open('/', v, { reduce: true });
    const a = await page.eval(`(${audit})()`);
    pageChecks(scn, a, log);
    heroChecks(scn, a);
    check(scn, 'the assembly is drawn, exploded, at the home view', a.hero.canvas && a.hero.draws >= 1 && a.hero.hint === 'Az 038\u00b0 \u00b7 El 29\u00b0', `draws ${a.hero.draws}, ${a.hero.hint}`);
    check(scn, 'no opening animation', a.hero.draws <= 4, `${a.hero.draws} frames drawn before rest`);
    await shot(page, `${vname}-reduce-hero`);
    const before = a.hero.draws;
    // down the whole page and back, by wheel and by script
    const steps = Math.ceil(a.docH / 300);
    for (let i = 0; i < steps; i++) { await page.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: v.width / 2, y: v.height / 2, deltaX: 0, deltaY: 300 }); await sleep(30); }
    const bottom = await page.eval('Math.round(window.scrollY)');
    await page.eval('window.scrollTo({ top: 0, behavior: "instant" })');
    await frames(page, 3);
    await page.eval('window.scrollTo({ top: 400, behavior: "instant" })');
    await frames(page, 3);
    await page.eval('window.scrollTo({ top: 0, behavior: "instant" })');
    await sleep(400);
    const after = await page.eval('window.__draws');
    check(scn, 'scrolling the page redraws nothing', after === before && bottom > 200, `${after - before} redraws while scrolling to ${bottom}px and back`);
    fact(scn, `${before} frame(s) drawn to rest; ${after - before} redraws across a scroll to ${bottom}px and back`);
    // a state change is instant: one or two frames, no easing
    await page.eval("document.querySelector('#rows .row').click()");
    await sleep(500);
    const picked = await page.eval('window.__draws');
    check(scn, 'selecting a part settles at once', picked - after <= 3, `${picked - after} frames`);
    await page.close();
  }
  // and with motion allowed, scrolling still redraws nothing once the opening has played
  const scn = 'motion 1440×900 scroll';
  const { page } = await open('/', VIEWPORTS.desktop);
  const before = await page.eval('window.__draws');
  for (let i = 0; i < 12; i++) { await page.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 720, y: 450, deltaX: 0, deltaY: 300 }); await sleep(40); }
  await sleep(600);
  const moved = await page.eval('Math.round(window.scrollY)');
  const after = await page.eval('window.__draws');
  check(scn, 'scrolling the page redraws nothing', after === before && moved > 200, `${after - before} redraws while scrolling ${moved}px`);
  fact(scn, `${before} frames for the opening; ${after - before} redraws while scrolling ${moved}px`);
  await page.close();
}

async function scenarioNoJs(paths) {
  const site = JSON.parse(await readFile(option('content-json', join(HERE, '..', '..', '..', 'content', 'site.json')), 'utf8'));
  for (const vname of ['desktop', 'phone', 'zoom']) {
    const v = VIEWPORTS[vname];
    for (const hash of ['', '#contact-sent', '#contact-error']) {
      const scn = `no-js ${v.width}×${v.height} /${hash}`;
      const { page, log } = await open('/' + hash, v, { nojs: true });
      const a = await page.eval(`(${audit})()`);
      pageChecks(scn, a, log);
      const s = await page.eval(`(() => {
        const shown = (el) => !!el && !el.closest('[hidden]') && getComputedStyle(el).display !== 'none' && getComputedStyle(el).visibility === 'visible' && el.getBoundingClientRect().height > 0;
        const text = document.body.innerText;
        const form = document.getElementById('contact-form');
        return {
          text,
          stills: [...document.querySelectorAll('#stage svg')].filter(shown).length,
          canvas: shown(document.getElementById('dwg')),
          rowLinks: [...document.querySelectorAll('#rows a.row')].map((el) => el.getAttribute('href')),
          rowTargets: [...document.querySelectorAll('#rows a.row')].every((el) => !!document.getElementById(el.getAttribute('href').slice(1))),
          ctl: shown(document.querySelector('.ctl')), copy: shown(document.getElementById('copy')), close: shown(document.getElementById('d-x')),
          sent: shown(document.getElementById('contact-sent')), error: shown(document.getElementById('contact-error')),
          form: form ? { method: form.method, action: form.getAttribute('action'), enctype: form.enctype, fields: [...form.elements].map((el) => [el.name, el.type, el.value, el.required]).filter((f) => f[0]) } : null,
          hpLabel: document.querySelector('label[for="f-hp"]') ? document.querySelector('label[for="f-hp"]').textContent : '',
          scripts: document.scripts.length,
        };
      })()`);
      if (!hash) {
        const flat = s.text.replace(/\s+/g, ' ').toLowerCase();
        const has = (t) => flat.includes(String(t).replace(/\s+/g, ' ').toLowerCase());
        const missing = [];
        for (const w of site.works) for (const t of [w.name, w.medium, w.summary, w.needsNetworkFor].filter(Boolean)) if (!has(t)) missing.push(`${w.id}: ${String(t).slice(0, 40)}`);
        for (const t of [site.person.name, site.person.email, site.studio.name, site.studio.summary, site.person.craftLine.replace(/\.$/, ''), 'Get in touch', 'I\u2019ll reply soon', 'github.com/' + site.person.github.handle, 'revhance.com']) if (!has(t)) missing.push(String(t).slice(0, 40));
        check(scn, 'every work and fact is on the page', missing.length === 0, missing.join('; '));
        const noteTitles = await Promise.all(paths.filter((p) => p.startsWith('/notes/')).map(async (p) => /<h1[^>]*>([^<]+)<\/h1>/.exec(await (await fetch(BASE + p)).text())[1]));
        check(scn, 'every note is indexed', noteTitles.length > 0 && noteTitles.every((t) => has(t.replace(/&amp;/g, '&').replace(/&quot;/g, '"'))), noteTitles.filter((t) => !has(t)).join('; '));
        check(scn, 'the drawing is served as a still', s.stills === 1 && !s.canvas, `stills shown ${s.stills}, canvas shown ${s.canvas}`);
        check(scn, 'parts-list rows are links to their ledger entries', s.rowLinks.length === site.works.length && s.rowTargets && s.rowLinks.every((h, i) => h === '#work-' + site.works[i].id), s.rowLinks.join(' '));
        check(scn, 'script-only controls stay hidden', !s.ctl && !s.copy && !s.close, `controls ${s.ctl}, copy ${s.copy}, close ${s.close}`);
        const f = s.form;
        const fields = f ? Object.fromEntries(f.fields.map((x) => [x[0], x])) : {};
        check(scn, 'the form posts by itself', !!f && f.method === 'post' && f.action === '/api/contact' && f.enctype === 'application/x-www-form-urlencoded'
          && ['name', 'contact', 'message', 'kg_hp', 'form_elapsed_s'].every((n) => fields[n]) && fields.form_elapsed_s[1] === 'hidden' && fields.form_elapsed_s[2] === '-1'
          && fields.name[3] && fields.contact[3] && fields.message[3] && !fields.kg_hp[3] && s.hpLabel === 'Leave this field empty', JSON.stringify(f));
        check(scn, 'neither form message shows before a post', !s.sent && !s.error, `sent ${s.sent}, error ${s.error}`);
        if (a.hero) heroChecks(scn, a, { mayGrow: vname === 'zoom' });
        await shot(page, `${vname}-nojs-hero`);
      } else {
        check(scn, hash === '#contact-sent' ? 'the sent message shows, the error does not' : 'the error message shows, the sent one does not', hash === '#contact-sent' ? s.sent && !s.error : s.error && !s.sent, `sent ${s.sent}, error ${s.error}`);
        await sleep(300);
        const at = await page.eval(`(() => { const el = document.querySelector(${JSON.stringify(hash)}); const r = el.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.bottom), innerHeight]; })()`);
        check(scn, 'the message is in view', at[0] >= 0 && at[1] <= at[2], at.join(' '));
        await shot(page, `${vname}-nojs-${hash.slice(1)}`);
      }
      await page.close();
    }
  }
  // the other pages never had a script
  const { page, log } = await open('/notes', VIEWPORTS.desktop, { nojs: true });
  const a = await page.eval(`(${audit})()`);
  pageChecks('no-js 1440×900 /notes', a, log);
  await page.close();
}

async function scenarioKeyboard() {
  const v = VIEWPORTS.desktop;
  const scn = 'keyboard 1440×900';
  const { page, log } = await open('/', v);
  const order = [];
  for (let i = 0; i < 120; i++) {
    await key(page, 'Tab');
    const d = await page.eval(`(() => {
      const el = document.activeElement;
      if (!el || el === document.body || el === document.documentElement) return null;
      const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
      return {
        s: el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (typeof el.className === 'string' && el.className ? '.' + el.className.split(/\\s+/)[0] : ''),
        t: (el.getAttribute('aria-label') || el.textContent || el.name || '').trim().replace(/\\s+/g, ' ').slice(0, 24),
        ring: cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) >= 2,
        inView: r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth,
        hp: !!el.closest('.hp'),
      };
    })()`);
    if (!d) break;
    order.push(d);
  }
  const names = order.map((d) => d.s);
  const count = (re) => names.filter((n) => re.test(n)).length;
  const n = await page.eval("document.querySelectorAll('#rows > li:not(.ctl)').length");
  check(scn, 'Tab reaches everything, in reading order', names[0] === 'a.skip' && count(/^button\.row$/) === n && names.includes('button#toggle.toggle') && names.includes('button#turn.turn')
    && names.includes('canvas#dwg.dwg') && names.includes('input#f-name') && names.includes('input#f-contact') && names.includes('textarea#f-message') && names.includes('button.go')
    && names.indexOf('button.row') < names.indexOf('button#toggle.toggle') && names.indexOf('button#turn.turn') < names.indexOf('canvas#dwg.dwg') && names.indexOf('canvas#dwg.dwg') < names.indexOf('input#f-name'),
  names.join(' '));
  check(scn, 'the hidden field is never focused', !order.some((d) => d.hp));
  check(scn, 'every stop shows a focus ring and is on screen', order.every((d) => d.ring && d.inView), order.filter((d) => !d.ring || !d.inView).map((d) => `${d.s} ring ${d.ring} inView ${d.inView}`).join('; '));
  check(scn, 'Tab leaves the page at the end (no trap)', order.length < 119, `${order.length} stops`);
  fact(scn, `${order.length} tab stops: ${names.join(' → ')}`);

  // a part, by keyboard
  await page.eval('window.scrollTo({ top: 0, behavior: "instant" })');
  await page.eval("document.querySelectorAll('#rows > li:not(.ctl) > .row')[2].focus()");
  await key(page, 'Enter');
  await settle(page);
  let s = await page.eval(`(() => { const r = document.querySelectorAll('#rows > li:not(.ctl) > .row')[2]; const d = document.getElementById('detail'); const sp = r.parentNode.querySelector('.spec'); const shown = (el) => !!el && getComputedStyle(el).display !== 'none' && getComputedStyle(el).visibility === 'visible' && !el.hidden; return { exp: r.getAttribute('aria-expanded'), open: shown(d) || shown(sp), text: (shown(d) ? d : sp).innerText, focus: document.activeElement === r, link: !!(shown(d) ? d : sp).querySelector('a.go[href^="http"]') }; })()`);
  check(scn, 'Enter opens a part and says what it is', s.exp === 'true' && s.open && s.link && s.focus && s.text.length > 40, JSON.stringify(s).slice(0, 200));
  await shot(page, 'desktop-keyboard-part3');
  await key(page, ' ');
  await settle(page);
  s = await page.eval("document.querySelectorAll('#rows > li:not(.ctl) > .row')[2].getAttribute('aria-expanded')");
  check(scn, 'Space closes it again', s === 'false', s);
  await key(page, 'Enter');
  await settle(page);
  await key(page, 'Escape');
  await settle(page);
  s = await page.eval("(() => { const r = document.querySelectorAll('#rows > li:not(.ctl) > .row')[2]; return [r.getAttribute('aria-expanded'), document.activeElement === r, document.getElementById('detail').hidden]; })()");
  check(scn, 'Escape closes the part and keeps focus on its row', s[0] === 'false' && s[1] && s[2], s.join(' '));

  // assemble / explode / turn, by keyboard
  await page.eval("document.getElementById('toggle').focus()");
  await key(page, 'Enter');
  await settle(page);
  s = await page.eval("[document.getElementById('toggle').getAttribute('data-state'), document.getElementById('toggle').innerText.trim()]");
  check(scn, 'Enter on the toggle assembles', s[0] === 'assembled' && /explode/i.test(s[1]), s.join(' '));
  await shot(page, 'desktop-assembled');
  await key(page, 'Enter');
  await settle(page);
  s = await page.eval("[document.getElementById('toggle').getAttribute('data-state'), document.getElementById('toggle').innerText.trim()]");
  check(scn, 'and explodes again', s[0] === 'exploded' && /assemble/i.test(s[1]), s.join(' '));
  await page.eval("document.getElementById('turn').focus()");
  await key(page, 'Enter');
  await settle(page);
  s = await page.eval("document.getElementById('hint').textContent");
  check(scn, 'Enter on Turn turns the drawing an eighth', s === 'Az 353\u00b0 \u00b7 El 29\u00b0', s);

  // the drawing's own keys, only while it has focus
  await page.eval("document.getElementById('dwg').focus()");
  await key(page, 'Home');
  await settle(page);
  await key(page, '2');
  await settle(page);
  s = await page.eval("document.querySelectorAll('#rows > li:not(.ctl) > .row')[1].getAttribute('aria-expanded')");
  check(scn, 'on the drawing, a digit selects that part', s === 'true', s);
  await key(page, 'Escape');
  await settle(page);
  s = await page.eval("document.querySelectorAll('#rows .row[aria-expanded=\"true\"]').length");
  check(scn, 'Escape clears the selection', s === 0, s);
  await key(page, 'e');
  await settle(page);
  s = await page.eval("document.getElementById('toggle').getAttribute('data-state')");
  check(scn, 'E assembles', s === 'assembled', s);
  await key(page, 'e');
  await settle(page);
  const y0 = await page.eval('window.scrollY');
  await key(page, 'ArrowLeft');
  await settle(page);
  const turned = await page.eval("document.getElementById('hint').textContent");
  await key(page, 'ArrowDown');
  await settle(page);
  const tipped = await page.eval("document.getElementById('hint').textContent");
  const y1 = await page.eval('window.scrollY');
  check(scn, 'arrow keys turn the drawing without scrolling the page', turned !== 'Az 038\u00b0 \u00b7 El 29\u00b0' && tipped !== turned && y0 === y1, `${turned} → ${tipped}, scroll ${y0} → ${y1}`);
  await key(page, 'Home');
  await settle(page);
  s = await page.eval("document.getElementById('hint').textContent");
  check(scn, 'Home returns to the home view', s === 'Az 038\u00b0 \u00b7 El 29\u00b0', s);
  await key(page, 'Tab');
  s = await page.eval("document.activeElement.id !== 'dwg'");
  check(scn, 'Tab leaves the drawing', s);

  // off the drawing, the same keys are the page's
  await page.eval('document.activeElement.blur(); window.scrollTo({ top: 0, behavior: "instant" })');
  await key(page, '3');
  await key(page, 'e');
  await key(page, 'ArrowDown');
  await sleep(500);
  s = await page.eval("[document.querySelectorAll('#rows .row[aria-expanded=\"true\"]').length, document.getElementById('toggle').getAttribute('data-state'), Math.round(window.scrollY)]");
  check(scn, 'off the drawing, digits and letters do nothing and arrows scroll the page', s[0] === 0 && s[1] === 'exploded' && s[2] > 0, s.join(' '));
  check(scn, 'no errors along the way', log.errors.length === 0, log.errors.slice(0, 3).join(' | '));
  await page.close();
}

async function scenarioPointer() {
  const v = VIEWPORTS.desktop;
  const scn = 'pointer 1440×900';
  const { page, log } = await open('/', v);
  const a = await page.eval(`(${audit})()`);
  const b = balloonsAtRest(a.hero);
  const part = 4;
  const [bx, by] = b.at[part];
  await mouse(page, 'mouseMoved', bx, by);
  await settle(page);
  let s = await page.eval(`[document.querySelectorAll('#rows > li:not(.ctl) > .row')[${part}].classList.contains('is-hot'), getComputedStyle(document.getElementById('dwg')).cursor]`);
  check(scn, 'pointing at a balloon marks its row', s[0] && s[1] === 'pointer', s.join(' '));
  await shot(page, 'desktop-hover-part5');
  await click(page, bx, by);
  await settle(page);
  s = await page.eval("[...document.querySelectorAll('#rows > li:not(.ctl) > .row')].findIndex((r) => r.getAttribute('aria-expanded') === 'true')");
  check(scn, 'clicking a balloon selects that part', s === part, `selected ${s}`);
  // empty paper: well clear of the drawing, inside the stage
  await click(page, a.hero.stage.r - 8, a.hero.stage.t + a.hero.stage.h / 2);
  await settle(page);
  s = await page.eval("document.querySelectorAll('#rows .row[aria-expanded=\"true\"]').length");
  check(scn, 'clicking empty paper clears the selection', s === 0, s);
  // drag
  const cx = a.hero.stage.l + a.hero.stage.w / 2, cy = a.hero.stage.t + a.hero.stage.h / 2;
  await mouse(page, 'mouseMoved', cx, cy);
  await mouse(page, 'mousePressed', cx, cy);
  for (let i = 1; i <= 10; i++) { await mouse(page, 'mouseMoved', cx + i * 18, cy + i * 4, { down: true }); await sleep(16); }
  await sleep(200);
  await mouse(page, 'mouseReleased', cx + 180, cy + 40);
  await settle(page);
  s = await page.eval("document.getElementById('hint').textContent");
  check(scn, 'dragging turns the drawing', s !== 'Az 038\u00b0 \u00b7 El 29\u00b0', s);
  fact(scn, `after a 180 × 40 px drag: ${s}`);
  await shot(page, 'desktop-turned');
  await mouse(page, 'mousePressed', cx, cy, { clicks: 1 });
  await mouse(page, 'mouseReleased', cx, cy, { clicks: 1 });
  await mouse(page, 'mousePressed', cx, cy, { clicks: 2 });
  await mouse(page, 'mouseReleased', cx, cy, { clicks: 2 });
  await settle(page);
  s = await page.eval("document.getElementById('hint').textContent");
  check(scn, 'a double click returns to the home view', s === 'Az 038\u00b0 \u00b7 El 29\u00b0', s);
  // the wheel is the page's
  await page.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: cx, y: cy, deltaX: 0, deltaY: 240 });
  await sleep(500);
  s = await page.eval('Math.round(window.scrollY)');
  check(scn, 'the wheel over the drawing scrolls the page', s > 100, `scrollY ${s}`);
  check(scn, 'no errors along the way', log.errors.length === 0, log.errors.slice(0, 3).join(' | '));
  await page.close();
}

async function touch(page, type, points) {
  await page.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y]) => ({ x, y, radiusX: 8, radiusY: 8, force: 1, id: 1 })) });
}
async function scenarioTouch() {
  for (const vname of ['phone', 'tablet']) {
    const v = VIEWPORTS[vname];
    const scn = `touch ${v.width}×${v.height}`;
    const { page, log } = await open('/', v);
    const a = await page.eval(`(${audit})()`);
    const b = balloonsAtRest(a.hero);
    const cx = a.hero.stage.l + a.hero.stage.w / 2, cy = a.hero.stage.t + a.hero.stage.h / 2;
    // up and down is the page's
    await page.send('Input.synthesizeScrollGesture', { x: cx, y: cy, yDistance: -260, speed: 900, gestureSourceType: 'touch' });
    await sleep(500);
    let s = await page.eval("[Math.round(window.scrollY), document.getElementById('hint').textContent]");
    check(scn, 'a vertical swipe on the drawing scrolls the page and leaves the drawing alone', s[0] > 150 && s[1] === 'Az 038\u00b0 \u00b7 El 29\u00b0', s.join(' '));
    fact(scn, `vertical swipe of 260px on the drawing: page scrolled ${s[0]}px, view ${s[1]}`);
    await page.eval('window.scrollTo({ top: 0, behavior: "instant" })');
    await settle(page);
    // sideways turns the drawing
    await touch(page, 'touchStart', [[cx + 70, cy]]);
    for (let i = 1; i <= 10; i++) { await touch(page, 'touchMove', [[cx + 70 - i * 14, cy + (i % 2)]]); await sleep(16); }
    await sleep(150);
    await touch(page, 'touchEnd', []);
    await settle(page);
    s = await page.eval("[Math.round(window.scrollY), document.getElementById('hint').textContent]");
    check(scn, 'a sideways swipe turns the drawing and does not scroll', s[0] === 0 && s[1] !== 'Az 038\u00b0 \u00b7 El 29\u00b0', s.join(' '));
    // Turn, then back home with the button a full circle on
    await page.eval("document.getElementById('dwg').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))");
    await settle(page);
    // a tap on a balloon
    const part = 1;
    const [bx, by] = b.at[part];
    await touch(page, 'touchStart', [[bx, by]]);
    await sleep(40);
    await touch(page, 'touchEnd', []);
    await settle(page);
    s = await page.eval("[...document.querySelectorAll('#rows > li:not(.ctl) > .row')].findIndex((r) => r.getAttribute('aria-expanded') === 'true')");
    check(scn, 'tapping a balloon selects that part', s === part, `selected ${s}`);
    const c = await page.eval(`(${audit})()`);
    check(scn, 'every target ≥ 44 px with a part open', c.small.length === 0, c.small.slice(0, 5).join('; '));
    await shot(page, `${vname}-touch-part2`);
    // close with the close button, by touch
    const [qx, qy] = await centre(page, '#d-x');
    await touch(page, 'touchStart', [[qx, qy]]);
    await sleep(40);
    await touch(page, 'touchEnd', []);
    await settle(page);
    s = await page.eval("document.querySelectorAll('#rows .row[aria-expanded=\"true\"]').length");
    check(scn, 'the close button closes the part', s === 0, s);
    check(scn, 'no errors along the way', log.errors.length === 0, log.errors.slice(0, 3).join(' | '));
    await page.close();
  }
}

async function fillForm(page, values) {
  for (const [id, text] of Object.entries(values)) {
    await clickOn(page, '#' + id);
    await page.send('Input.insertText', { text });
  }
}

async function scenarioContact() {
  const v = VIEWPORTS.desktop;
  const scn = 'contact 1440×900 (stand-in endpoint)';
  await browser.send('Browser.grantPermissions', { origin: ORIGIN, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] }).catch(() => {});
  const { page, log } = await open('/', v);
  const email = await page.eval("document.getElementById('email').getAttribute('data-address')");
  await clickOn(page, '#copy');
  await sleep(250);
  let s = await page.eval("Promise.all([navigator.clipboard.readText().catch((e) => 'unreadable: ' + e.message), document.getElementById('copy').textContent, document.getElementById('copy-said').textContent])");
  check(scn, 'Copy puts the address on the clipboard in one click', s[0] === email && s[1] === 'Copied' && /copied/i.test(s[2]), s.join(' | '));
  await shot(page, 'desktop-contact-copied');
  await sleep(2400);
  s = await page.eval("document.getElementById('copy').textContent");
  check(scn, 'and the button goes back to Copy', s === 'Copy', s);

  await fillForm(page, { 'f-name': 'Test Person', 'f-contact': 'test@example.com', 'f-message': 'A short note from the verification run.' });
  await clickOn(page, '#contact-form .send');
  await sleep(700);
  const post = log.requests.filter((r) => r.method === 'POST').pop();
  const body = post && post.postData ? JSON.parse(post.postData) : null;
  check(scn, 'the form posts JSON to /api/contact with exactly the five fields', !!body && new URL(post.url).pathname === '/api/contact' && /application\/json/.test(post.headers['Content-Type'] || post.headers['content-type'] || '')
    && Object.keys(body).sort().join() === 'contact,form_elapsed_s,kg_hp,message,name' && body.name === 'Test Person' && body.contact === 'test@example.com' && body.kg_hp === ''
    && typeof body.form_elapsed_s === 'number' && body.form_elapsed_s >= 2.5, post ? post.postData : 'no POST seen');
  s = await page.eval("(() => { const ok = document.getElementById('contact-sent'), bad = document.getElementById('contact-error'); return [getComputedStyle(ok).display, getComputedStyle(bad).display, document.getElementById('f-name').value + document.getElementById('f-message').value, document.activeElement === ok, ok.innerText]; })()");
  check(scn, 'success shows the sent message, clears the form and moves focus to the message', s[0] !== 'none' && s[1] === 'none' && s[2] === '' && s[3], s.join(' | '));
  await shot(page, 'desktop-contact-sent');
  const a = await page.eval(`(${audit})()`);
  check(scn, 'the sent message has contrast ≥ 4.5:1 and no small targets', a.lowContrast.length === 0 && a.small.length === 0, [...a.lowContrast, ...a.small].slice(0, 4).join('; '));
  check(scn, 'no errors', log.errors.length === 0, log.errors.slice(0, 3).join(' | '));

  // a refusal from the server
  await page.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/contact', requestStage: 'Request' }] });
  let mode = 'refuse';
  page.on(async (msg) => {
    if (msg.method !== 'Fetch.requestPaused') return;
    if (mode === 'refuse') {
      await page.send('Fetch.fulfillRequest', {
        requestId: msg.params.requestId, responseCode: 502, responseHeaders: [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }],
        body: Buffer.from(JSON.stringify({ ok: false, error: 'Could not deliver note right now. Please email komal@revhance.com directly.' })).toString('base64'),
      });
    } else await page.send('Fetch.failRequest', { requestId: msg.params.requestId, errorReason: 'ConnectionFailed' });
  });
  const errorsBefore = log.errors.length;
  await fillForm(page, { 'f-name': 'Test Person', 'f-contact': 'test@example.com', 'f-message': 'A second note.' });
  await clickOn(page, '#contact-form .send');
  await sleep(700);
  s = await page.eval("(() => { const ok = document.getElementById('contact-sent'), bad = document.getElementById('contact-error'); return [getComputedStyle(ok).display, getComputedStyle(bad).display, bad.innerText.trim(), document.getElementById('f-message').value, document.activeElement === bad]; })()");
  check(scn, 'a refusal shows the server\u2019s reason, keeps what was typed, and hides the sent message', s[0] === 'none' && s[1] !== 'none' && s[2] === 'Could not deliver note right now. Please email komal@revhance.com directly.' && s[3] === 'A second note.' && s[4], s.join(' | '));
  await shot(page, 'desktop-contact-error');
  const e = await page.eval(`(${audit})()`);
  check(scn, 'the error message has contrast ≥ 4.5:1 and no small targets', e.lowContrast.length === 0 && e.small.length === 0, [...e.lowContrast, ...e.small].slice(0, 4).join('; '));
  // and no answer at all
  mode = 'drop';
  await clickOn(page, '#contact-form .send');
  await sleep(700);
  s = await page.eval("(() => { const bad = document.getElementById('contact-error'); return [getComputedStyle(bad).display, bad.innerText.trim().replace(/\\s+/g, ' '), !!bad.querySelector('a[href^=\"mailto:\"]')]; })()");
  check(scn, 'no answer at all shows the plain fallback with the address', s[0] !== 'none' && /did not send/i.test(s[1]) && s[1].includes(email) && s[2], s.join(' | '));
  const unexpected = log.errors.slice(errorsBefore).filter((x) => !/status of 502|ERR_CONNECTION_FAILED|Failed to load resource|loading failed/.test(x));
  check(scn, 'only the two forced failures are logged', unexpected.length === 0, unexpected.slice(0, 3).join(' | '));
  await page.close();
}

/* the real function, beside the built site, with delivery stubbed */
async function scenarioFunction() {
  const scn = 'contact function (functions/api/contact.js, delivery stubbed)';
  if (!existsSync(FUNCTION) || !existsSync(join(DIST, 'index.html'))) { check(scn, 'function and build found', false, `${FUNCTION} / ${DIST}`); return; }
  const { onRequest } = await import(pathToFileURL(FUNCTION).href);
  const delivered = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith('https://api.resend.com/')) { delivered.push(JSON.parse(init.body)); return new Response('{"id":"stub"}', { status: 200 }); }
    return realFetch(url, init);
  };
  const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.png': 'image/png', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml; charset=utf-8' };
  const CSP = (await readFile(join(DIST, '_headers'), 'utf8')).match(/Content-Security-Policy: (.+)/)[1];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (url.pathname === '/api/contact') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const headers = new Headers();
      for (const [k, val] of Object.entries(req.headers)) if (typeof val === 'string') headers.set(k, val);
      const request = new Request(url.href, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks) });
      const answer = await onRequest({ request, env: { RESEND_API_KEY: 'stub-key' } });
      res.writeHead(answer.status, Object.fromEntries(answer.headers));
      res.end(Buffer.from(await answer.arrayBuffer()));
      return;
    }
    let file = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
    let full = resolve(DIST, file);
    if (!full.startsWith(DIST + sep)) { res.writeHead(400); res.end(); return; }
    if (!existsSync(full) || !extname(full)) full += '.html';
    const found = existsSync(full);
    if (!found) full = join(DIST, '404.html');
    res.writeHead(found ? 200 : 404, { 'Content-Type': TYPES[extname(full)] || 'application/octet-stream', 'Content-Security-Policy': CSP, 'Cache-Control': 'no-store' });
    res.end(await readFile(full));
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    // without scripts: a plain form post, a 303, and the message by :target
    for (const [label, message, want] of [
      ['a good note', 'A note sent without scripts.\nSecond line, with an ampersand & a plus + sign.', '#contact-sent'],
      ['a note the function refuses (four links)', 'http://a.example http://b.example http://c.example http://d.example', '#contact-error'],
    ]) {
      const sc = `${scn} · no-js · ${label}`;
      const { page, log } = await open('/', VIEWPORTS.phone, { nojs: true, base });
      const before = delivered.length;
      await fillForm(page, { 'f-name': 'Zero Script', 'f-contact': 'zero@example.com' });
      await clickOn(page, '#f-message');
      await page.send('Input.insertText', { text: message });
      const landed = page.wait('Page.loadEventFired', 15000);
      await clickOn(page, '#contact-form .send');
      await landed;
      await sleep(300);
      const post = log.requests.find((r) => r.method === 'POST');
      const s = await page.eval(`(() => { const shown = (id) => getComputedStyle(document.getElementById(id)).display !== 'none'; const el = document.querySelector(${JSON.stringify(want)}); const r = el.getBoundingClientRect(); return { href: location.pathname + location.hash, sent: shown('contact-sent'), error: shown('contact-error'), inView: r.top >= 0 && r.bottom <= innerHeight, text: el.innerText.trim().replace(/\\s+/g, ' ') }; })()`);
      check(sc, 'posts urlencoded with the sentinel elapsed value', !!post && /x-www-form-urlencoded/.test(post.headers['Content-Type'] || post.headers['content-type'] || '') && /(^|&)form_elapsed_s=-1(&|$)/.test(post.postData || '') && /(^|&)kg_hp=(&|$)/.test(post.postData || ''), post ? post.postData : 'no POST seen');
      check(sc, `lands on /${want} with that message in view`, s.href === '/' + want && (want === '#contact-sent' ? s.sent && !s.error : s.error && !s.sent) && s.inView, JSON.stringify(s));
      if (want === '#contact-sent') {
        const mail = delivered[before];
        check(sc, 'the note is handed to delivery, whole', delivered.length === before + 1 && mail.to[0] === 'komal@revhance.com' && mail.reply_to === 'zero@example.com' && mail.subject === '[komalgill.ca] Note from Zero Script'
          && mail.text.includes('Second line, with an ampersand & a plus + sign.') && mail.text.includes('Sent via https://komalgill.ca/#contact'), JSON.stringify(mail || null));
        await shot(page, 'phone-nojs-posted-sent');
      } else {
        check(sc, 'nothing is delivered', delivered.length === before, `${delivered.length - before} delivered`);
        await shot(page, 'phone-nojs-posted-error');
      }
      check(sc, 'no console or CSP errors', log.errors.length === 0, log.errors.slice(0, 3).join(' | '));
      await page.close();
    }
    // with scripts: JSON in, JSON out
    {
      const sc = `${scn} · with scripts`;
      const { page, log } = await open('/', VIEWPORTS.desktop, { base });
      const before = delivered.length;
      await fillForm(page, { 'f-name': 'With Script', 'f-contact': 'script@example.com', 'f-message': 'A note sent by fetch.' });
      await clickOn(page, '#contact-form .send');
      await sleep(800);
      const s = await page.eval("[getComputedStyle(document.getElementById('contact-sent')).display, getComputedStyle(document.getElementById('contact-error')).display, location.hash]");
      check(sc, 'the note is delivered and the sent message shows in place', delivered.length === before + 1 && delivered[before].reply_to === 'script@example.com' && delivered[before].text.includes('A note sent by fetch.') && s[0] !== 'none' && s[1] === 'none' && s[2] === '', `${delivered.length - before} delivered, ${s.join(' ')}`);
      // too short a message: the function's own words
      await fillForm(page, { 'f-name': 'With Script', 'f-contact': 'script@example.com', 'f-message': 'four links http://a.example http://b.example http://c.example http://d.example' });
      await clickOn(page, '#contact-form .send');
      await sleep(800);
      const t = await page.eval("[getComputedStyle(document.getElementById('contact-error')).display, document.getElementById('contact-error').innerText.trim()]");
      check(sc, 'a refusal shows the function\u2019s own message', t[0] !== 'none' && t[1] === 'Please keep the note under 8,000 characters and three links, or email komal@revhance.com directly.', t.join(' | '));
      const unexpected = log.errors.filter((x) => !/status of 400/.test(x));
      check(sc, 'no console or CSP errors beyond the refused request', unexpected.length === 0, unexpected.slice(0, 3).join(' | '));
      await page.close();
    }
    // why the hidden field carries -1: the function reads an empty value as zero seconds, and drops the note
    const post = (form) => onRequest({ request: new Request(base + '/api/contact', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: base }, body: new URLSearchParams(form).toString() }), env: { RESEND_API_KEY: 'stub-key' } });
    const note = { name: 'N', contact: 'n@example.com', message: 'Hello there.', kg_hp: '' };
    let before = delivered.length;
    const empty = await post({ ...note, form_elapsed_s: '' });
    const droppedOnEmpty = delivered.length === before && empty.status === 303;
    before = delivered.length;
    const minus = await post({ ...note, form_elapsed_s: '-1' });
    check(scn, 'form_elapsed_s=-1 is delivered (an empty value is silently dropped as a bot)', droppedOnEmpty && delivered.length === before + 1 && minus.status === 303 && minus.headers.get('location').endsWith('/#contact-sent'), `empty dropped ${droppedOnEmpty}, -1 delivered ${delivered.length - before}`);
    before = delivered.length;
    const trap = await post({ ...note, kg_hp: 'x', form_elapsed_s: '-1' });
    check(scn, 'a filled honeypot is dropped without a word', delivered.length === before && trap.headers.get('location').endsWith('/#contact-sent'));
  } finally {
    globalThis.fetch = realFetch;
    await new Promise((done) => server.close(done));
  }
}

async function scenarioSafeArea() {
  for (const [label, v, insets] of [
    ['portrait', { width: 390, height: 844, dsf: 3, mobile: true, touch: true }, { top: 59, bottom: 34, left: 0, right: 0 }],
    ['landscape', { width: 844, height: 390, dsf: 3, mobile: true, touch: true }, { top: 0, bottom: 21, left: 59, right: 59 }],
  ]) {
    const scn = `safe-area ${label} ${v.width}×${v.height} (insets ${insets.top}/${insets.right}/${insets.bottom}/${insets.left})`;
    let ctx;
    try {
      ctx = await open('/', v, { insets: { top: insets.top, topMax: insets.top, bottom: insets.bottom, bottomMax: insets.bottom, left: insets.left, leftMax: insets.left, right: insets.right, rightMax: insets.right } });
    } catch (err) {
      fact(scn, `not testable here: ${err.message}`);
      continue;
    }
    const { page, log } = ctx;
    const applied = await page.eval("(() => { const d = document.createElement('div'); d.setAttribute('class', 'sr'); document.body.appendChild(d); const f = document.querySelector('#sheet > .frame').getBoundingClientRect(); const s = document.getElementById('sheet').getBoundingClientRect(); d.remove(); return [f.top - s.top, s.right - f.right, s.bottom - f.bottom, f.left - s.left]; })()");
    check(scn, 'the sheet border steps in by the insets', applied[0] === insets.top && applied[1] === insets.right && applied[2] === insets.bottom && applied[3] === insets.left, applied.join(' / '));
    const a = await page.eval(`(${audit})()`);
    pageChecks(scn, a, log);
    heroChecks(scn, a, { mayGrow: label === 'landscape' });
    const s = await page.eval(`(() => {
      const L = ${insets.left}, R = innerWidth - ${insets.right}, T = ${insets.top};
      const vis = (el) => !el.closest('[hidden], .sr, .hp, .skip') && getComputedStyle(el).display !== 'none' && getComputedStyle(el).visibility === 'visible' && el.getBoundingClientRect().width > 0;
      const bad = [];
      for (const el of document.body.querySelectorAll('a[href], button, input, textarea, h1, h2, h3, p, li, dt, dd, label')) {
        if (!vis(el) || el.closest('svg')) continue;
        const r = el.getBoundingClientRect();
        if (r.left < L - 0.5 || r.right > R + 0.5 || r.top + scrollY < T - 0.5) bad.push(el.tagName.toLowerCase() + '.' + el.className + ' ' + Math.round(r.left) + '…' + Math.round(r.right) + ' top ' + Math.round(r.top + scrollY));
      }
      const foot = document.querySelector('.foot'); const last = [...foot.querySelectorAll('a')].pop().getBoundingClientRect();
      return { bad, footClear: Math.round(document.documentElement.scrollHeight - (last.bottom + scrollY)) };
    })()`);
    check(scn, 'no text or control sits under an inset', s.bad.length === 0, s.bad.slice(0, 4).join('; '));
    check(scn, 'the last footer link clears the bottom inset', s.footClear >= insets.bottom, `${s.footClear}px below the last link`);
    await shot(page, `safearea-${label}-hero`);
    await page.eval('window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" })');
    await frames(page, 2);
    await shot(page, `safearea-${label}-foot`);
    await page.close();
  }
}

async function scenarioMeta(paths) {
  const scn = 'files';
  const get = async (p) => { const res = await fetch(BASE + p, { redirect: 'manual' }); return { status: res.status, type: res.headers.get('content-type') || '', csp: res.headers.get('content-security-policy') || '', text: p.endsWith('.png') || p.endsWith('.woff2') ? '' : await res.clone().text(), bytes: Buffer.from(await res.arrayBuffer()) }; };
  const robots = await get('/robots.txt');
  check(scn, 'robots.txt allows everything and names the sitemap', robots.status === 200 && /^User-agent: \*\nAllow: \/\n\nSitemap: https:\/\/komalgill\.ca\/sitemap\.xml\n$/.test(robots.text), robots.text);
  const sitemap = await get('/sitemap.xml');
  check(scn, 'sitemap.xml lists every page, with no priority or changefreq', sitemap.status === 200 && !/priority|changefreq/.test(sitemap.text) && paths.length >= 4 && paths.includes('/') && paths.includes('/notes') && paths.includes('/colophon') && !paths.some((p) => /404/.test(p)), paths.join(' '));
  for (const p of paths) { const r = await get(p); check(scn, `${p} answers 200 as HTML under the strict CSP`, r.status === 200 && /text\/html/.test(r.type) && /default-src 'self'/.test(r.csp), `${r.status} ${r.type}`); }
  const missing = await get('/no-such-sheet');
  check(scn, 'a missing address answers 404 with the not-found sheet, noindex, no canonical', missing.status === 404 && /<meta name="robots" content="noindex">/.test(missing.text) && !/rel="canonical"/.test(missing.text) && /Sheet not found/.test(missing.text), String(missing.status));
  const feed = await get('/feed.xml');
  const items = [...feed.text.matchAll(/<item>[\s\S]*?<\/item>/g)].map((m) => m[0]);
  const notePaths = paths.filter((p) => p.startsWith('/notes/'));
  check(scn, 'feed.xml is RSS 2.0 with one item per note', feed.status === 200 && /<rss version="2\.0"/.test(feed.text) && items.length === notePaths.length && notePaths.every((p) => feed.text.includes(`<link>https://komalgill.ca${p}</link>`)) && items.every((it) => /<pubDate>[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d\d:\d\d:\d\d GMT<\/pubDate>/.test(it) && /<guid isPermaLink="true">/.test(it)), `${items.length} items for ${notePaths.length} notes`);
  const llms = await get('/llms.txt');
  const heads = [...llms.text.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
  check(scn, 'llms.txt has Works, Notes and Key Pages as Markdown link lists', llms.status === 200 && /^# /.test(llms.text) && heads.join() === 'Works,Notes,Key Pages' && (llms.text.match(/^- \[[^\]]+\]\(https?:\/\/[^)]+\)/gm) || []).length >= notePaths.length + 6, heads.join());
  const page = await browser.page();
  for (const [name, text] of [['feed.xml', feed.text], ['sitemap.xml', sitemap.text]]) {
    const ok = await page.eval(`(() => { const d = new DOMParser().parseFromString(${JSON.stringify(text)}, 'application/xml'); return !d.querySelector('parsererror') && d.documentElement.nodeName; })()`);
    check(scn, `${name} is well-formed XML`, !!ok, String(ok));
  }
  await page.close();
  if (existsSync(join(DIST, '_headers'))) {
    const headers = await readFile(join(DIST, '_headers'), 'utf8');
    const served = (await get('/')).csp;
    check(scn, '_headers carries the same CSP the preview server sends', headers.includes('Content-Security-Policy: ' + served), served);
    check(scn, '_headers keeps Pages previews out of search and caches assets as specified', /https:\/\/komalgill\.pages\.dev\/\*\n {2}X-Robots-Tag: noindex, nofollow/.test(headers) && /https:\/\/:branch\.komalgill\.pages\.dev\/\*\n {2}X-Robots-Tag: noindex, nofollow/.test(headers)
      && /\/assets\/\*\n {2}! Cache-Control\n {2}Cache-Control: public, max-age=31536000, immutable/.test(headers) && /\/assets\/fonts\/\*\n {2}! Cache-Control\n {2}Cache-Control: public, max-age=604800/.test(headers));
    check(scn, '_redirects sends /editions to /colophon', (await readFile(join(DIST, '_redirects'), 'utf8')).trim() === '/editions /colophon 302');
    check(scn, 'no notes/index.html (it would redirect /notes)', !existsSync(join(DIST, 'notes', 'index.html')));
  }
  const icon = await get('/icon.svg');
  check(scn, 'icon.svg is served as SVG', icon.status === 200 && /image\/svg\+xml/.test(icon.type) && /^<svg/.test(icon.text.trim()), `${icon.status} ${icon.type}`);
  const ico = await get('/favicon.ico');
  check(scn, 'favicon.ico is served', ico.status === 200 && ico.bytes.length > 100, `${ico.status} ${ico.bytes.length} B`);
  const apple = await get('/apple-touch-icon.png');
  const applePng = apple.bytes;
  check(scn, 'apple-touch-icon.png is 180 × 180 PNG', apple.status === 200 && applePng.length > 24 && applePng.readUInt32BE(0) === 0x89504e47 && applePng.readUInt32BE(16) === 180 && applePng.readUInt32BE(20) === 180, `${apple.status}`);
  check(scn, 'no double-period Inc.. typo in feed.xml or home', !/Inc\.\./.test(feed.text) && !/Inc\.\./.test((await get('/')).text));
  const og = await get('/og.png');
  const png = og.bytes;
  const isPng = og.status === 200 && png.length > 24 && png.readUInt32BE(0) === 0x89504e47;
  check(scn, 'og.png is a 1200 × 630 PNG', isPng && png.readUInt32BE(16) === 1200 && png.readUInt32BE(20) === 630, isPng ? `${png.readUInt32BE(16)}×${png.readUInt32BE(20)}, ${png.length} bytes` : `status ${og.status}`);
  if (isPng) fact(scn, `og.png ${png.readUInt32BE(16)}×${png.readUInt32BE(20)}, ${png.length} bytes`);

  // the entity graph
  const home = (await get('/')).text;
  const blocks = [...home.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
  const graph = blocks.length === 1 ? blocks[0]['@graph'] : null;
  const one = (t) => (graph || []).filter((nd) => nd['@type'] === t);
  const me = one('Person')[0], org = one('Organization')[0], web = one('WebSite')[0], pg = one('WebPage')[0], list = one('ItemList')[0];
  check(scn, 'home JSON-LD: one connected @graph of Person, Organization, WebSite, WebPage, ItemList', !!graph && graph.length === 5 && !!me && !!org && !!web && !!pg && !!list, graph ? graph.map((nd) => nd['@type']).join() : 'no graph');
  if (me && org && web && pg && list) {
    check(scn, 'Person: @id, jobTitle Founder, sameAs GitHub, no founder or worksFor', me['@id'] === 'https://komalgill.ca/#person' && me.jobTitle === 'Founder' && JSON.stringify(me.sameAs) === '["https://github.com/synsur"]' && !('founder' in me) && !('worksFor' in me), JSON.stringify(me).slice(0, 200));
    check(scn, 'Organization reuses https://revhance.com/#organization and names the Person as founder', org['@id'] === 'https://revhance.com/#organization' && org.founder['@id'] === me['@id'] && Object.keys(org.founder).length === 1, JSON.stringify(org));
    check(scn, 'WebSite, WebPage and ItemList point at each other', pg.isPartOf['@id'] === web['@id'] && pg.about['@id'] === me['@id'] && pg.mainEntity['@id'] === me['@id'] && web.publisher['@id'] === me['@id'] && pg.hasPart['@id'] === list['@id'], '');
    const site = JSON.parse(await readFile(option('content-json', join(HERE, '..', '..', '..', 'content', 'site.json')), 'utf8'));
    check(scn, 'ItemList holds every work, in order, each credited to the Person', list.numberOfItems === site.works.length && list.itemListElement.every((it, i) => it.position === i + 1 && it.item.name === site.works[i].name && it.item.url === site.works[i].url && it.item.creator['@id'] === me['@id']), `${list.itemListElement.length} items`);
  }
  for (const p of notePaths) {
    const html = (await get(p)).text;
    const ld = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
    const post = ld[0] || {};
    check(scn, `${p}: BlogPosting with headline, dates, author and canonical URL`, ld.length === 1 && post['@type'] === 'BlogPosting' && !!post.headline && /^\d{4}-\d\d-\d\d$/.test(post.datePublished) && post.author['@id'] === 'https://komalgill.ca/#person' && post.mainEntityOfPage['@id'] === 'https://komalgill.ca' + p
      && html.includes(`<link rel="canonical" href="https://komalgill.ca${p}">`) && /Reading time<\/dt><dd>\d+ min/.test(html), JSON.stringify(post).slice(0, 160));
  }
  // every in-site link and file reference answers
  const refs = new Set();
  for (const p of [...paths, '/no-such-sheet']) {
    const html = (await get(p)).text;
    for (const m of html.matchAll(/\s(?:href|src)="(\/[^"#]*)(?:#[^"]*)?"/g)) refs.add(m[1]);
    check(scn, `${p}: no inline style or script`, !/<style[\s>]/.test(html) && !/\sstyle="/.test(html) && !/\son[a-z]+="/.test(html) && [...html.matchAll(/<script\b([^>]*)>/g)].every((m) => /\ssrc="/.test(m[1]) || /application\/ld\+json/.test(m[1])));
  }
  const dead = [];
  for (const r of refs) { const res = await fetch(BASE + r, { redirect: 'manual' }); if (res.status !== 200) dead.push(`${res.status} ${r}`); }
  check(scn, `all ${refs.size} in-site links and files answer 200`, dead.length === 0, dead.join(' '));
}

/* how the hero holds up across window sizes: prints a table, checks nothing */
async function scenarioSweep() {
  const widths = (option('widths') || '1920,1680,1440,1330,1329,1280,1180,1024,900,861,860,820,768,600,430,390,375,360,320').split(',').map(Number);
  const heights = (option('heights') || '1200,1100,1050,1000,960,920,900,860,820,800,768,740,720,700,680,664,640,620,600,580,561,560,520,480,400,360').split(',').map(Number);
  const { page } = await open('/', { width: 1440, height: 900, dsf: 1 }, { reduce: true });
  const n = await page.eval("document.querySelectorAll('#rows > li:not(.ctl)').length");
  console.log(`sweep: ${n} parts. Columns: window · hero height over window at rest / worst with a part open · stage at rest / smallest with a part open · mode · problems`);
  for (const w of widths) {
    for (const h of heights) {
      await page.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w <= 860 });
      await frames(page, 3);
      const rest = await page.eval(`(${audit})()`);
      const problems = [];
      const note = (a, tag) => {
        const hh = a.hero;
        if (a.overflowX) problems.push(`${tag}overflowX ${a.overflowX}`);
        if (hits(hh.name, hh.idx)) problems.push(`${tag}name×idx`);
        if (hits(hh.title, hh.parts)) problems.push(`${tag}title×parts`);
        if (hits(hh.parts, hh.tb)) problems.push(`${tag}parts×tb`);
        if (hits(hh.title, hh.idx)) problems.push(`${tag}title×idx`);
        if (a.small.length) problems.push(`${tag}small ${a.small[0]}`);
        if (a.offscreen.length) problems.push(`${tag}off ${a.offscreen[0]}`);
        if (a.clipped.length) problems.push(`${tag}clip ${a.clipped[0]}`);
        if (hh.inkUnderTitle) problems.push(`${tag}ink under title ${hh.inkUnderTitle}px`);
        if (hh.brokenNames && hh.brokenNames.length) problems.push(`${tag}broken name ${hh.brokenNames[0]}`);
      };
      note(rest, '');
      let worst = rest.hero.sheet.h - rest.vh, least = rest.hero.stage.h, leastW = rest.hero.stage.w, mode = '';
      const gap = (a) => Math.round((a.hero.parts.t - a.hero.title.b) * 10) / 10;      // free height between the title and the parts list
      let gapOpen = 1e9;
      for (let i = 0; i < n; i++) {
        await page.eval(`document.querySelectorAll('#rows > li:not(.ctl) > .row')[${i}].click()`);
        await frames(page, 2);
        const a = await page.eval(`(${audit})()`);
        note(a, `p${i + 1}:`);
        gapOpen = Math.min(gapOpen, gap(a));
        worst = Math.max(worst, a.hero.sheet.h - a.vh);
        least = Math.min(least, a.hero.stage.h);
        leastW = Math.min(leastW, a.hero.stage.w);
        mode = a.hero.specShown ? 'spec' : 'chips';
        await page.eval(`document.querySelectorAll('#rows > li:not(.ctl) > .row')[${i}].click()`);
      }
      await frames(page, 2);
      const over = Math.round((rest.hero.sheet.h - rest.vh) * 10) / 10;
      const flag = over > 0.6 || worst > 0.6 || least < 200 || problems.length ? '!' : ' ';
      console.log(`${flag} ${String(w).padStart(4)}×${String(h).padEnd(4)} +${String(over).padEnd(6)} / +${String(Math.round(worst * 10) / 10).padEnd(6)} stage ${String(rest.hero.stage.w).padStart(6)}×${String(rest.hero.stage.h).padEnd(6)} / ${String(leastW).padStart(6)}×${String(least).padEnd(6)} ${mode.padEnd(5)} gap ${String(gap(rest)).padStart(6)} / ${String(gapOpen).padStart(6)} ${[...new Set(problems)].slice(0, 4).join(' · ')}`);
    }
  }
  await page.close();
}

/* ───────── run ───────── */

if (SHOTS) await mkdir(SHOTS, { recursive: true });
browser = await launchChrome();
const started = Date.now();
try {
  const paths = await sitePaths();
  if (wants('meta')) await scenarioMeta(paths);
  if (wants('pages')) await scenarioPages(paths);
  if (wants('reduce')) await scenarioReduce();
  if (wants('nojs')) await scenarioNoJs(paths);
  if (wants('keyboard')) await scenarioKeyboard();
  if (wants('pointer')) await scenarioPointer();
  if (wants('touch')) await scenarioTouch();
  if (wants('contact')) await scenarioContact();
  if (wants('function')) await scenarioFunction();
  if (wants('safearea')) await scenarioSafeArea();
  if (wants('sweep')) await scenarioSweep();
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
console.log('');
for (const f of facts) console.log('  · ' + f);
console.log('');
console.log(`${results.length - failed.length} of ${results.length} checks passed in ${Math.round((Date.now() - started) / 1000)} s against ${BASE}${failed.length ? `; ${failed.length} FAILED` : ''}`);
process.exit(failed.length ? 1 : 0);
