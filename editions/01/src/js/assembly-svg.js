/* Assembly — static drawings for the build: the same scene the canvas draws, written out as SVG.
   Used for the hero when scripts are off, and for the small part drawings in the works ledger.
   Everything is set with presentation attributes, so the drawings need no stylesheet and no inline style. */

import { createScene, LAYERS, YAW0, PITCH0, partLabel } from './assembly-core.js';

const PENCIL = { ink: '#17181b', red: '#b9280f', blue: '#2f5a8a' };
const PAPER = '#ebe6d9';
const FONT = 'Assembly Draft, DIN Alternate, Avenir Next, Helvetica Neue, Arial, sans-serif';

const num = (v) => {
  const s = (Math.round(v * 10) / 10).toFixed(1);
  return s.endsWith('.0') ? s.slice(0, -2) : s.replace(/^(-?)0\./, '$1.');
};
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// one path for a whole bucket of segments, in relative moves to keep it short
function pathOf(buf, n) {
  let d = '';
  for (let i = 0; i < n; i += 4) {
    const x0 = Math.round(buf[i] * 10) / 10, y0 = Math.round(buf[i + 1] * 10) / 10;
    const x1 = Math.round(buf[i + 2] * 10) / 10, y1 = Math.round(buf[i + 3] * 10) / 10;
    if (x0 === x1 && y0 === y1) continue;
    const dx = num(x1 - x0), dy = num(y1 - y0);
    d += 'M' + num(x0) + (y0 < 0 ? '' : ' ') + num(y0) + 'l' + dx + (dy.startsWith('-') ? '' : ' ') + dy;
  }
  return d;
}

function layers(scene, lw, skip) {
  let out = '';
  for (const [bucket, pencil, alpha, width, dash] of LAYERS) {
    if (skip && skip.includes(bucket)) continue;
    const d = pathOf(scene.buf[bucket], scene.bn[bucket]);
    if (!d) continue;
    out += `<path d="${d}" stroke="${PENCIL[pencil]}" stroke-width="${num(width * lw)}"`
      + (alpha < 1 ? ` stroke-opacity="${alpha}"` : '')
      + (dash ? ` stroke-dasharray="${dash.map((v) => num(v * lw)).join(' ')}"` : '')
      + '/>';
  }
  return out;
}

/* the whole assembly at rest, exploded, in a width × height box */
export function assemblySvg(spec, o) {
  const W = o.width, H = o.height, travel = o.travel;
  const scene = createScene(spec);
  const ext = scene.extent(travel, 0.62);
  const pad = o.pad === undefined ? 12 : o.pad;
  const S = Math.min((W - pad * 2) / (ext.x1 - ext.x0), (H - pad * 2) / (ext.y1 - ext.y0), 96);
  const LW = clamp(S / 62, 0.7, 1.15), BR = clamp(S * 0.215, 10.5, 15.5);
  scene.place({
    S, LW, BR,
    CX: W / 2 - (S * (ext.x0 + ext.x1)) / 2,
    CY: H / 2 - (S * (ext.y0 + ext.y1)) / 2,
    box: [4, 4, W - 4, H - 4],
  });
  for (let p = 0; p < scene.n; p++) scene.off[p] = travel[p];
  scene.build(YAW0, PITCH0);
  scene.settle(1);
  scene.leaders();

  let lead = '', dots = '', rings = '', text = '';
  for (let p = 0; p < scene.n; p++) {
    const bx = scene.bx[p], by = scene.by[p], lx = scene.lx[p], ly = scene.ly[p];
    const dx = lx - bx, dy = ly - by, d = Math.hypot(dx, dy) || 1;
    lead += `M${num(bx + (dx / d) * BR)} ${num(by + (dy / d) * BR)}L${num(lx)} ${num(ly)}`;
    if (scene.lok[p]) dots += `<circle cx="${num(lx)}" cy="${num(ly)}" r="${num(2.1 * LW)}"/>`;
    rings += `<circle cx="${num(bx)}" cy="${num(by)}" r="${num(BR)}"/>`;
    text += `<text x="${num(bx)}" y="${num(by + BR * 0.06)}">${partLabel(p)}</text>`;
  }
  const escAttr = (s) => String(s || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<svg${o.cls ? ` class="${o.cls}"` : ''} viewBox="0 0 ${W} ${H}" role="img" aria-label="${escAttr(o.label)}">`
    + '<g fill="none" stroke-linecap="round" stroke-linejoin="round">' + layers(scene, LW) + '</g>'
    + `<path d="${lead}" fill="none" stroke="${PENCIL.ink}" stroke-width="${num(0.85 * LW)}" stroke-linecap="round"/>`
    + `<g fill="${PENCIL.ink}">${dots}</g>`
    + `<g fill="${PAPER}" stroke="${PENCIL.ink}" stroke-width="${num(1.15 * LW)}">${rings}</g>`
    + `<g fill="${PENCIL.ink}" font-family="${FONT}" font-size="${Math.round(BR * 0.92)}" text-anchor="middle" dominant-baseline="central">${text}</g>`
    + '</svg>';
}

/* one part on its own, every part at the same scale so the ledger reads like a parts sheet */
export function partSvg(spec, index, o) {
  const piece = spec.pieces[index];
  const lo = [0, 1, 2].map((a) => Math.min(...piece.cells.map((c) => c[a])));
  const hi = [0, 1, 2].map((a) => Math.max(...piece.cells.map((c) => c[a])));
  const dims = [0, 1, 2].map((a) => hi[a] - lo[a] + 1);
  const solo = { dims, pieces: [{ dir: piece.dir, cells: piece.cells.map((c) => [c[0] - lo[0], c[1] - lo[1], c[2] - lo[2]]) }] };
  const scene = createScene(solo);
  const S = o.unit, LW = o.weight || 0.8;
  const ext = scene.extent(null, 0);
  const m = 2;
  const W = Math.ceil((ext.x1 - ext.x0) * S + m * 2), H = Math.ceil((ext.y1 - ext.y0) * S + m * 2);
  scene.place({ S, LW, BR: 0, CX: m - ext.x0 * S, CY: m - ext.y0 * S, box: [0, 0, W, H] });
  scene.build(YAW0, PITCH0, { seat: false, axes: false, balloons: false });
  return `<svg${o.cls ? ` class="${o.cls}"` : ''} viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" aria-hidden="true" focusable="false">`
    + '<g fill="none" stroke-linecap="round" stroke-linejoin="round">' + layers(scene, LW, [3, 8]) + '</g></svg>';
}
