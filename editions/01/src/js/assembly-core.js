/* Assembly — the drawing core, shared by the live canvas (hero.js) and the build (static SVG).

   Every work is one part of a single block. The drawing is an axonometric with exact, object-space
   hidden-line removal: every edge is clipped analytically against every facing plane, so the ink stays
   true at any angle. Each part is a height-field toward one of three faces — every cell in front of a
   part's cell, along the part's own axis, belongs to the same part — which is what lets the whole
   assembly come apart along its axes without any two parts ever colliding, whatever the travel.

   Nothing here touches the DOM. A scene is built from a spec:
     { dims: [a, b, c], pieces: [{ dir: 0 | 1 | 2, cells: [[x, y, z], …] }, …] }                       */

export const YAW0 = 0.66;
export const PITCH0 = 0.5;

const HATCH = 0.25;
const EPS = 1e-6;
const TOL = 1e-4;
const QB = [0, 1, 1, 0];
const QC = [0, 0, 1, 1];
const SAMPLES = [[0.5, 0.5], [0.26, 0.26], [0.74, 0.26], [0.74, 0.74], [0.26, 0.74]];

/* paint order, back to front: [bucket, pencil, alpha, width, dash]. Widths and dashes are multiplied by
   the scene's line weight. Buckets: 0 contour · 1 crease · 2 tone · 3 hidden · 4 travel axis,
   5–8 the same four in red for the active part, 9 the seat. */
export const LAYERS = [
  [9, 'blue', 0.7, 0.8, [13, 3, 2, 3, 2, 3]],
  [4, 'blue', 0.85, 0.8, [9, 3, 1.5, 3]],
  [3, 'blue', 0.5, 0.75, [2.6, 3.4]],
  [8, 'red', 0.6, 0.75, [2.6, 3.4]],
  [2, 'ink', 0.6, 0.62, null],
  [7, 'red', 0.8, 0.62, null],
  [1, 'ink', 1, 0.95, null],
  [0, 'ink', 1, 1.9, null],
  [6, 'red', 1, 1.1, null],
  [5, 'red', 1, 2.1, null],
];
const BUCKETS = 10;

export const partLabel = (p) => String(p + 1).padStart(2, '0');

/* "0:200210220" → { dir: 0, cells: [[2,0,0],[2,1,0],[2,2,0]] } (one digit per coordinate) */
export function unpackSpec(packed) {
  return {
    dims: packed.dims,
    wide: packed.wide,
    tall: packed.tall,
    pieces: packed.pieces.map((s) => {
      const cells = [];
      for (let i = 2; i + 2 < s.length; i += 3) cells.push([+s[i], +s[i + 1], +s[i + 2]]);
      return { dir: +s[0], cells };
    }),
  };
}
export function createScene(spec) {
  const DIM = spec.dims;
  const DA = DIM[0], DB = DIM[1];
  const HX = DIM[0] / 2, HY = DIM[1] / 2, HZ = DIM[2] / 2;
  const HALF = [HX, HY, HZ];
  const PIECES = spec.pieces;
  const N = PIECES.length;

  const owner = new Int16Array(DIM[0] * DIM[1] * DIM[2]).fill(-1);
  PIECES.forEach((p, i) => p.cells.forEach((c) => { owner[c[0] + DA * (c[1] + DB * c[2])] = i; }));
  const at = (x, y, z) => (x < 0 || y < 0 || z < 0 || x >= DIM[0] || y >= DIM[1] || z >= DIM[2] ? -1 : owner[x + DA * (y + DB * z)]);

  const faces = [];     // { p, a, s, k, c: [x, y, z], nb }
  const edges = [];     // { p, P0, P1, f1: { a, s, nb }, f2: { a, s, nb } }
  const hatch = [];     // { p, s, P0, P1 }   (x-normal faces only)
  const centroid = [];

  PIECES.forEach((piece, p) => {
    const cx = [0, 0, 0];
    for (const c of piece.cells) {
      for (let a = 0; a < 3; a++) cx[a] += (c[a] + 0.5) / piece.cells.length;
      for (let a = 0; a < 3; a++) {
        for (const s of [1, -1]) {
          const n = [c[0], c[1], c[2]];
          n[a] += s;
          const nb = at(n[0], n[1], n[2]);
          if (nb === p) continue;
          faces.push({ p, a, s, k: c[a] + (s > 0 ? 1 : 0), c, nb });
          if (a === 0) {
            const y0 = c[1], z0 = c[2];
            const k = c[0] + (s > 0 ? 1 : 0);
            for (let m = Math.ceil((y0 + z0 - HATCH / 2) / HATCH); m * HATCH + HATCH / 2 < y0 + z0 + 2; m++) {
              const cst = m * HATCH + HATCH / 2;
              const ya = Math.max(y0, cst - z0 - 1);
              const yb = Math.min(y0 + 1, cst - z0);
              if (yb - ya > 1e-6) hatch.push({ p, s, P0: [k, ya, cst - ya], P1: [k, yb, cst - yb] });
            }
          }
        }
      }
    }
    centroid.push(cx);

    // feature edges: walk every lattice line and look at the four cells around it
    const raw = [];
    for (let a = 0; a < 3; a++) {
      const b = (a + 1) % 3, c = (a + 2) % 3;
      const cell = (k, i, j) => { const v = [0, 0, 0]; v[a] = k; v[b] = i; v[c] = j; return at(v[0], v[1], v[2]); };
      for (let i = 0; i <= DIM[b]; i++) for (let j = 0; j <= DIM[c]; j++) for (let k = 0; k < DIM[a]; k++) {
        const occ = [];
        let count = 0;
        for (const dc of [-1, 0]) for (const db of [-1, 0]) {
          const o = cell(k, i + db, j + dc) === p;
          occ.push({ db, dc, o });
          if (o) count++;
        }
        const convex = (q) => {
          const sb = q.db === -1 ? 1 : -1, sc = q.dc === -1 ? 1 : -1;
          raw.push({
            a, i, j, k,
            f1: { a: b, s: sb, nb: cell(k, i + q.db + sb, j + q.dc) },
            f2: { a: c, s: sc, nb: cell(k, i + q.db, j + q.dc + sc) },
          });
        };
        if (count === 1) convex(occ.find((q) => q.o));
        else if (count === 3) {
          const q = occ.find((e) => !e.o);
          const hole = cell(k, i + q.db, j + q.dc);
          raw.push({
            a, i, j, k,
            f1: { a: b, s: q.db === -1 ? -1 : 1, nb: hole },
            f2: { a: c, s: q.dc === -1 ? -1 : 1, nb: hole },
          });
        } else if (count === 2 && occ[0].o === occ[3].o) {
          occ.filter((q) => q.o).forEach(convex);
        }
      }
    }
    // merge collinear unit edges that share the same neighbours
    const groups = new Map();
    for (const e of raw) {
      const key = [e.a, e.i, e.j, e.f1.a, e.f1.s, e.f1.nb, e.f2.a, e.f2.s, e.f2.nb].join(',');
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(e);
    }
    for (const list of groups.values()) {
      list.sort((u, v) => u.k - v.k);
      let start = 0;
      for (let n = 1; n <= list.length; n++) {
        if (n === list.length || list[n].k !== list[n - 1].k + 1) {
          const e0 = list[start], e1 = list[n - 1];
          const b = (e0.a + 1) % 3, c = (e0.a + 2) % 3;
          const P0 = [0, 0, 0], P1 = [0, 0, 0];
          P0[e0.a] = e0.k; P0[b] = e0.i; P0[c] = e0.j;
          P1[e0.a] = e1.k + 1; P1[b] = e0.i; P1[c] = e0.j;
          edges.push({ p, P0, P1, f1: e0.f1, f2: e0.f2 });
          start = n;
        }
      }
    }
  });

  /* ───────── view ───────── */

  const cam = [0, 0, 0], rt = [0, 0, 0], up = [0, 0, 0];
  let S = 60, CX = 0, CY = 0, LW = 1, BR = 14;
  let BX0 = 0, BY0 = 0, BX1 = 1e9, BY1 = 1e9;     // the box balloons must stay inside
  let sel = -1, hot = -1;
  const off = new Float64Array(N);                 // current travel of each part along its axis

  function setCamera(yaw, pitch) {
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    cam[0] = sy * cp; cam[1] = sp; cam[2] = cy * cp;
    rt[0] = cy; rt[1] = 0; rt[2] = -sy;
    up[0] = -sy * sp; up[1] = cp; up[2] = -cy * sp;
  }
  const px = (x, y, z) => CX + S * ((x - HX) * rt[0] + (z - HZ) * rt[2]);
  const py = (x, y, z) => CY - S * ((x - HX) * up[0] + (y - HY) * up[1] + (z - HZ) * up[2]);

  /* ───────── occluders (rebuilt for every view) ───────── */

  const MAXF = faces.length;
  const oA = new Int8Array(MAXF), oS = new Int8Array(MAXF), oP = new Int16Array(MAXF);
  const oK = new Float64Array(MAXF);
  const oMinX = new Float64Array(MAXF), oMaxX = new Float64Array(MAXF), oMinY = new Float64Array(MAXF), oMaxY = new Float64Array(MAXF);
  const eNX = new Float64Array(MAXF * 4), eNY = new Float64Array(MAXF * 4), eC = new Float64Array(MAXF * 4);
  const qX = new Float64Array(MAXF * 4), qY = new Float64Array(MAXF * 4);
  const oW = new Float64Array(MAXF * 3);
  let oN = 0;

  function buildOccluders() {
    oN = 0;
    const v = [0, 0, 0];
    for (const f of faces) {
      if (f.s * cam[f.a] <= 1e-4) continue;
      const i = oN++, j = i * 4;
      const d = PIECES[f.p].dir, o = off[f.p];
      const b = (f.a + 1) % 3, c = (f.a + 2) % 3;
      let minx = 1e9, maxx = -1e9, miny = 1e9, maxy = -1e9;
      for (let q = 0; q < 4; q++) {
        v[f.a] = f.k; v[b] = f.c[b] + QB[q]; v[c] = f.c[c] + QC[q];
        v[d] += o;
        const x = px(v[0], v[1], v[2]), y = py(v[0], v[1], v[2]);
        qX[j + q] = x; qY[j + q] = y;
        if (x < minx) minx = x;
        if (x > maxx) maxx = x;
        if (y < miny) miny = y;
        if (y > maxy) maxy = y;
      }
      oA[i] = f.a; oS[i] = f.s; oP[i] = f.p;
      oK[i] = f.k + (f.a === d ? o : 0);
      oMinX[i] = minx; oMaxX[i] = maxx; oMinY[i] = miny; oMaxY[i] = maxy;
      v[f.a] = f.k; v[b] = f.c[b] + 0.5; v[c] = f.c[c] + 0.5; v[d] += o;
      oW[i * 3] = v[0]; oW[i * 3 + 1] = v[1]; oW[i * 3 + 2] = v[2];
      for (let q = 0; q < 4; q++) {
        const q1 = (q + 1) & 3, q2 = (q + 2) & 3;
        const ex = qX[j + q1] - qX[j + q], ey = qY[j + q1] - qY[j + q];
        const len = Math.hypot(ex, ey) || 1;
        let nx = -ey / len, ny = ex / len;
        if (nx * (qX[j + q2] - qX[j + q]) + ny * (qY[j + q2] - qY[j + q]) < 0) { nx = -nx; ny = -ny; }
        eNX[j + q] = nx; eNY[j + q] = ny; eC[j + q] = nx * qX[j + q] + ny * qY[j + q];
      }
    }
  }

  /* ───────── exact hidden-line clipping ───────── */

  const hid = new Float64Array(MAXF * 2 + 8);
  const vis = new Float64Array(MAXF * 2 + 8);
  let hn = 0, vn = 0;

  // fills vis[] with the visible parameter runs of segment A→B and hid[] with the merged hidden runs
  function clip(ax, ay, az, bx, by, bz, sax, say, sbx, sby) {
    hn = 0;
    const minx = sax < sbx ? sax : sbx, maxx = sax < sbx ? sbx : sax;
    const miny = say < sby ? say : sby, maxy = say < sby ? sby : say;
    for (let i = 0; i < oN; i++) {
      if (maxx < oMinX[i] || minx > oMaxX[i] || maxy < oMinY[i] || miny > oMaxY[i]) continue;
      const a = oA[i], s = oS[i], k = oK[i];
      const ga = s * ((a === 0 ? ax : a === 1 ? ay : az) - k);
      const gb = s * ((a === 0 ? bx : a === 1 ? by : bz) - k);
      if (ga >= -EPS && gb >= -EPS) continue;         // never behind this plane
      let t0 = 0, t1 = 1;
      if (ga >= -EPS) t0 = (-EPS - ga) / (gb - ga);
      else if (gb >= -EPS) t1 = (-EPS - ga) / (gb - ga);
      const j = i * 4;
      let inside = true;
      for (let e = 0; e < 4; e++) {
        const nx = eNX[j + e], ny = eNY[j + e], c = eC[j + e];
        const da = nx * sax + ny * say - c, db = nx * sbx + ny * sby - c;
        if (da < -TOL) {
          if (db < -TOL) { inside = false; break; }
          const t = (-TOL - da) / (db - da);
          if (t > t0) t0 = t;
        } else if (db < -TOL) {
          const t = (-TOL - da) / (db - da);
          if (t < t1) t1 = t;
        }
      }
      if (!inside || t1 - t0 < 1e-7) continue;
      hid[hn++] = t0; hid[hn++] = t1;
    }
    // sort + merge hidden runs
    for (let i = 2; i < hn; i += 2) {
      const a0 = hid[i], a1 = hid[i + 1];
      let j = i - 2;
      while (j >= 0 && hid[j] > a0) { hid[j + 2] = hid[j]; hid[j + 3] = hid[j + 1]; j -= 2; }
      hid[j + 2] = a0; hid[j + 3] = a1;
    }
    let m = 0;
    for (let i = 0; i < hn; i += 2) {
      if (m && hid[i] <= hid[m - 1] + 1e-6) { if (hid[i + 1] > hid[m - 1]) hid[m - 1] = hid[i + 1]; }
      else { hid[m++] = hid[i]; hid[m++] = hid[i + 1]; }
    }
    hn = m;
    const len = Math.hypot(sbx - sax, sby - say);
    const minT = len > 0 ? 0.6 / len : 1;
    vn = 0;
    let cur = 0;
    for (let i = 0; i < hn; i += 2) {
      if (hid[i] - cur > minT) { vis[vn++] = cur; vis[vn++] = hid[i]; }
      if (hid[i + 1] > cur) cur = hid[i + 1];
    }
    if (1 - cur > minT) { vis[vn++] = cur; vis[vn++] = 1; }
  }

  function pointHidden(x, y, z, sx, sy, skip) {
    for (let i = 0; i < oN; i++) {
      if (i === skip) continue;
      if (sx < oMinX[i] || sx > oMaxX[i] || sy < oMinY[i] || sy > oMaxY[i]) continue;
      const a = oA[i];
      if (oS[i] * ((a === 0 ? x : a === 1 ? y : z) - oK[i]) >= -1e-4) continue;
      const j = i * 4;
      let inside = true;
      for (let e = 0; e < 4; e++) if (eNX[j + e] * sx + eNY[j + e] * sy - eC[j + e] < 0) { inside = false; break; }
      if (inside) return true;
    }
    return false;
  }

  /* ───────── draw lists ───────── */

  const buf = [];
  const bn = new Int32Array(BUCKETS);
  for (let i = 0; i < BUCKETS; i++) buf.push(new Float32Array(1024));
  function emit(b, x0, y0, x1, y1) {
    const n = bn[b];
    let a = buf[b];
    if (n + 4 > a.length) {
      const grown = new Float32Array(a.length * 2);
      grown.set(a);
      buf[b] = a = grown;
    }
    a[n] = x0; a[n + 1] = y0; a[n + 2] = x1; a[n + 3] = y1;
    bn[b] = n + 4;
  }

  const bx = new Float64Array(N), by = new Float64Array(N);     // balloon centres (smoothed)
  const tx = new Float64Array(N), ty = new Float64Array(N);     // balloon targets
  const lx = new Float64Array(N), ly = new Float64Array(N);     // leader dots
  const lok = new Uint8Array(N);

  function segment(bucketV, bucketH, A, B, d, o) {
    const ax = A[0] + (d === 0 ? o : 0), ay = A[1] + (d === 1 ? o : 0), az = A[2] + (d === 2 ? o : 0);
    const bx2 = B[0] + (d === 0 ? o : 0), by2 = B[1] + (d === 1 ? o : 0), bz2 = B[2] + (d === 2 ? o : 0);
    const sax = px(ax, ay, az), say = py(ax, ay, az), sbx = px(bx2, by2, bz2), sby = py(bx2, by2, bz2);
    clip(ax, ay, az, bx2, by2, bz2, sax, say, sbx, sby);
    const dx = sbx - sax, dy = sby - say;
    for (let i = 0; i < vn; i += 2) emit(bucketV, sax + dx * vis[i], say + dy * vis[i], sax + dx * vis[i + 1], say + dy * vis[i + 1]);
    if (bucketH >= 0) for (let i = 0; i < hn; i += 2) emit(bucketH, sax + dx * hid[i], say + dy * hid[i], sax + dx * hid[i + 1], say + dy * hid[i + 1]);
  }

  const flush = (p, q) => q >= 0 && PIECES[p].dir === PIECES[q].dir && Math.abs(off[p] - off[q]) < 1e-3
    || q >= 0 && off[p] < 1e-3 && off[q] < 1e-3;

  /* fills the draw lists and the balloon targets for one view. opts: { seat, axes, balloons } */
  function build(yaw, pitch, opts) {
    const o = opts || {};
    setCamera(yaw, pitch);
    buildOccluders();
    bn.fill(0);

    for (const e of edges) {
      const front1 = e.f1.s * cam[e.f1.a] > 1e-4, front2 = e.f2.s * cam[e.f2.a] > 1e-4;
      if (!front1 && !front2) continue;
      const active = e.p === sel || e.p === hot;
      let contour = front1 !== front2;
      if (contour) {
        const back = front1 ? e.f2 : e.f1;
        if (flush(e.p, back.nb)) contour = false;      // a seam between seated parts, not a silhouette
      }
      segment((active ? 5 : 0) + (contour ? 0 : 1), active ? 8 : 3, e.P0, e.P1, PIECES[e.p].dir, off[e.p]);
    }
    for (const h of hatch) {
      if (h.s * cam[0] <= 1e-4) continue;
      const active = h.p === sel || h.p === hot;
      segment(active ? 7 : 2, -1, h.P0, h.P1, PIECES[h.p].dir, off[h.p]);
    }

    // travel axes
    if (o.axes !== false) {
      for (let p = 0; p < N; p++) {
        if (off[p] < 0.04) continue;
        const c = centroid[p];
        const d = PIECES[p].dir;
        const b = [c[0], c[1], c[2]];
        b[d] += off[p];
        const sax = px(c[0], c[1], c[2]), say = py(c[0], c[1], c[2]), sbx = px(b[0], b[1], b[2]), sby = py(b[0], b[1], b[2]);
        clip(c[0], c[1], c[2], b[0], b[1], b[2], sax, say, sbx, sby);
        const dx = sbx - sax, dy = sby - say;
        for (let i = 0; i < vn; i += 2) emit(4, sax + dx * vis[i], say + dy * vis[i], sax + dx * vis[i + 1], say + dy * vis[i + 1]);
      }
    }

    // the seat: a phantom outline of the assembled block, so the parts always read as one solid
    if (o.seat !== false) {
      let maxOff = 0;
      for (let p = 0; p < N; p++) if (off[p] > maxOff) maxOff = off[p];
      if (maxOff > 0.03) {
        for (let a = 0; a < 3; a++) {
          const b = (a + 1) % 3, c = (a + 2) % 3;
          for (let q = 0; q < 4; q++) {
            const fb = q & 1 ? 1 : -1, fc = q & 2 ? 1 : -1;
            if (fb * cam[b] <= 1e-4 && fc * cam[c] <= 1e-4) continue;
            const A = [0, 0, 0], B = [0, 0, 0];
            A[a] = 0; B[a] = DIM[a]; A[b] = B[b] = q & 1 ? DIM[b] : 0; A[c] = B[c] = q & 2 ? DIM[c] : 0;
            segment(9, -1, A, B, 0, 0);
          }
        }
      }
    }

    if (o.balloons === false) return;
    // balloons ride the end of each part's axis, just clear of the part's own outline
    const w = [0, 0, 0];
    for (let p = 0; p < N; p++) {
      const d = PIECES[p].dir, c = centroid[p];
      w[0] = c[0]; w[1] = c[1]; w[2] = c[2];
      w[d] += off[p];
      const sx0 = px(w[0], w[1], w[2]), sy0 = py(w[0], w[1], w[2]);
      w[d] += 1;
      const vx = px(w[0], w[1], w[2]) - sx0, vy = py(w[0], w[1], w[2]) - sy0;
      const len = Math.hypot(vx, vy);
      // when an axis points at the eye, lean on the radial direction instead
      let rx = sx0 - CX, ry = sy0 - CY;
      const rl = Math.hypot(rx, ry) || 1;
      rx /= rl; ry /= rl;
      const k = Math.min(1, len / (S * 0.45));
      let ux = (len > 1e-6 ? vx / len : 0) * k + rx * (1 - k), uy = (len > 1e-6 ? vy / len : 0) * k + ry * (1 - k);
      const ul = Math.hypot(ux, uy) || 1;
      ux /= ul; uy /= ul;
      let ext = 0;
      for (const cell of PIECES[p].cells) for (let q = 0; q < 8; q++) {
        w[0] = cell[0] + (q & 1); w[1] = cell[1] + (q >> 1 & 1); w[2] = cell[2] + (q >> 2 & 1);
        w[d] += off[p];
        const e = (px(w[0], w[1], w[2]) - sx0) * ux + (py(w[0], w[1], w[2]) - sy0) * uy;
        if (e > ext) ext = e;
      }
      const want = ext + BR + 11 * LW;
      tx[p] = Math.max(BX0 + BR, Math.min(BX1 - BR, sx0 + ux * want));
      ty[p] = Math.max(BY0 + BR, Math.min(BY1 - BR, sy0 + uy * want));
    }
    for (let it = 0; it < 4; it++) {
      for (let p = 0; p < N; p++) for (let q = p + 1; q < N; q++) {
        const dx = tx[q] - tx[p], dy = ty[q] - ty[p];
        const d = Math.hypot(dx, dy), need = BR * 2 + 8;
        if (d < need && d > 1e-3) {
          const m = (need - d) / 2;
          tx[p] -= (dx / d) * m; ty[p] -= (dy / d) * m;
          tx[q] += (dx / d) * m; ty[q] += (dy / d) * m;
        }
      }
    }
  }

  // eases the balloons toward their targets (k = 1 snaps); true while any is still moving
  function settle(k) {
    let moving = false;
    for (let p = 0; p < N; p++) {
      bx[p] += (tx[p] - bx[p]) * k; by[p] += (ty[p] - by[p]) * k;
      if (Math.abs(tx[p] - bx[p]) + Math.abs(ty[p] - by[p]) > 0.25) moving = true;
    }
    return moving;
  }

  // each leader ends on a visible spot of its part, as close to the balloon as it can
  function leaders() {
    for (let p = 0; p < N; p++) {
      let found = false, bd = 1e18, fx = 0, fy = 0;
      for (let i = 0; i < oN; i++) {
        if (oP[i] !== p) continue;
        const a = oA[i], b = (a + 1) % 3, c = (a + 2) % 3, j = i * 4;
        for (let n = 0; n < 5; n++) {
          const u = SAMPLES[n][0], v = SAMPLES[n][1];
          // bilinear point on the face, in world and on screen
          const sx = (qX[j] * (1 - u) + qX[j + 1] * u) * (1 - v) + (qX[j + 3] * (1 - u) + qX[j + 2] * u) * v;
          const sy = (qY[j] * (1 - u) + qY[j + 1] * u) * (1 - v) + (qY[j + 3] * (1 - u) + qY[j + 2] * u) * v;
          const d = (sx - bx[p]) * (sx - bx[p]) + (sy - by[p]) * (sy - by[p]) + (n ? 1e-3 : 0);
          if (d >= bd) continue;
          const w = [oW[i * 3], oW[i * 3 + 1], oW[i * 3 + 2]];
          w[b] += u - 0.5; w[c] += v - 0.5;
          if (!pointHidden(w[0], w[1], w[2], sx, sy, i)) { bd = d; fx = sx; fy = sy; found = true; }
        }
      }
      lok[p] = found ? 1 : 0;
      if (found) { lx[p] = fx; ly[p] = fy; }
      else {
        const d = PIECES[p].dir, c = centroid[p];
        const w = [c[0], c[1], c[2]];
        w[d] += off[p];
        lx[p] = px(w[0], w[1], w[2]); ly[p] = py(w[0], w[1], w[2]);
      }
    }
  }

  // which part is under a screen point (its balloon, else the front-most facing plane), or -1
  function pick(sx, sy) {
    for (let p = 0; p < N; p++) {
      if (Math.hypot(sx - bx[p], sy - by[p]) < BR + 7) return p;
    }
    let best = -1, bestZ = -1e9;
    const X = (sx - CX) / S, Y = -(sy - CY) / S;
    for (let i = 0; i < oN; i++) {
      if (sx < oMinX[i] || sx > oMaxX[i] || sy < oMinY[i] || sy > oMaxY[i]) continue;
      const j = i * 4;
      let inside = true;
      for (let e = 0; e < 4; e++) if (eNX[j + e] * sx + eNY[j + e] * sy - eC[j + e] < 0) { inside = false; break; }
      if (!inside) continue;
      const a = oA[i];
      const z = (oK[i] - HALF[a] - X * rt[a] - Y * up[a]) / cam[a];
      if (z > bestZ) { bestZ = z; best = oP[i]; }
    }
    return best;
  }

  // does the drawing, as last built, put ink inside this screen rectangle? (parts, seat, balloons)
  function touches(x0, y0, x1, y1) {
    for (let p = 0; p < N; p++) {
      if (bx[p] + BR > x0 && bx[p] - BR < x1 && by[p] + BR > y0 && by[p] - BR < y1) return true;
    }
    const crosses = (ax, ay, cx, cy) => {
      let t0 = 0, t1 = 1;
      const dx = cx - ax, dy = cy - ay;
      const edge = (pp, q) => {
        if (pp === 0) return q >= 0;
        const r = q / pp;
        if (pp < 0) { if (r > t1) return false; if (r > t0) t0 = r; } else { if (r < t0) return false; if (r < t1) t1 = r; }
        return true;
      };
      return edge(-dx, ax - x0) && edge(dx, x1 - ax) && edge(-dy, ay - y0) && edge(dy, y1 - ay);
    };
    const a = [0, 0, 0], b = [0, 0, 0];
    for (const e of edges) {
      const d = PIECES[e.p].dir, o = off[e.p];
      a[0] = e.P0[0]; a[1] = e.P0[1]; a[2] = e.P0[2]; a[d] += o;
      b[0] = e.P1[0]; b[1] = e.P1[1]; b[2] = e.P1[2]; b[d] += o;
      if (crosses(px(a[0], a[1], a[2]), py(a[0], a[1], a[2]), px(b[0], b[1], b[2]), py(b[0], b[1], b[2]))) return true;
    }
    for (let ax = 0; ax < 3; ax++) {
      const u = (ax + 1) % 3, v = (ax + 2) % 3;
      for (let q = 0; q < 4; q++) {
        a[ax] = 0; b[ax] = DIM[ax]; a[u] = b[u] = q & 1 ? DIM[u] : 0; a[v] = b[v] = q & 2 ? DIM[v] : 0;
        if (crosses(px(a[0], a[1], a[2]), py(a[0], a[1], a[2]), px(b[0], b[1], b[2]), py(b[0], b[1], b[2]))) return true;
      }
    }
    // a rectangle that sits wholly inside one face crosses no edge
    return pick(x0, y0) >= 0 || pick(x1, y0) >= 0 || pick(x0, y1) >= 0 || pick(x1, y1) >= 0 || pick((x0 + x1) / 2, (y0 + y1) / 2) >= 0;
  }

  /* fits the resting drawing — every part at `travel`, seen from the home view — into a w × h box and
     returns { S, x0, y0, x1, y1 }: the scale, and the drawing's extent in lattice units around (0, 0).
     `room` is the allowance beyond each part for its balloon. */
  function extent(travel, room) {
    const keep = [S, CX, CY];
    S = 1; CX = 0; CY = 0;
    setCamera(YAW0, PITCH0);
    let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
    PIECES.forEach((piece, p) => {
      const o = travel ? travel[p] : 0;
      for (const c of piece.cells) for (let q = 0; q < 8; q++) {
        const v = [c[0] + (q & 1), c[1] + (q >> 1 & 1), c[2] + (q >> 2 & 1)];
        v[piece.dir] += o;
        for (let pass = 0; pass < 2; pass++) {
          const x = px(v[0], v[1], v[2]), y = py(v[0], v[1], v[2]);
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
          v[piece.dir] += room;
        }
      }
    });
    S = keep[0]; CX = keep[1]; CY = keep[2];
    return { x0, y0, x1, y1 };
  }

  return {
    n: N,
    dims: DIM,
    pieces: PIECES,
    off, bx, by, lx, ly, lok,
    buf, bn,
    build, settle, leaders, pick, extent, touches,
    setActive(s, h) { sel = s; hot = h; },
    // place the drawing: scale, centre, line weight, balloon radius, and the box balloons stay in
    place(o) {
      S = o.S; CX = o.CX; CY = o.CY; LW = o.LW; BR = o.BR;
      BX0 = o.box[0]; BY0 = o.box[1]; BX1 = o.box[2]; BY1 = o.box[3];
    },
    get lw() { return LW; },
    get br() { return BR; },
  };
}

/* Where the resting drawing goes on the sheet: the largest scale at which it fits the stage and keeps
   clear of the lettering that reaches into the stage, a part pulled out included. Rectangles are
   [x0, y0, x1, y1], in the coordinates the drawing is placed in.
     g: { stage, box, small, keepOut: [rect, …] }  →  { place, travel, pull }                          */
const SLIDES = [[0.5, 0.5], [0.5, 1], [1, 0.5], [1, 1], [0.75, 0.75], [0, 1]];
export function fitScene(scene, spec, g) {
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const s = g.stage;
  const sw = s[2] - s[0], sh = s[3] - s[1];
  const travel = sh > sw * 1.04 ? spec.tall : spec.wide;      // portrait stages spread upward
  const pull = g.small ? 0.5 : 0.95;                          // extra travel for the selected part
  const ext = scene.extent(travel, 0.62);
  const padX = g.small ? 6 : 18, padY = g.small ? 6 : 14;
  const ew = ext.x1 - ext.x0, eh = ext.y1 - ext.y0;
  const top = clamp(Math.min((sw - padX * 2) / ew, (sh - padY * 2) / eh), 14, 96);
  const at = (S, fx, fy) => {
    let slackX = sw - padX * 2 - S * ew, slackY = sh - padY * 2 - S * eh;
    if (fx !== 0.5) slackX = Math.max(0, slackX);
    if (fy !== 0.5) slackY = Math.max(0, slackY);
    return {
      S, LW: clamp(S / 62, 0.7, 1.15), BR: clamp(S * 0.215, 10.5, 15.5),
      CX: s[0] + padX + slackX * fx - S * ext.x0,
      CY: s[1] + padY + slackY * fy - S * ext.y0,
      box: g.box,
    };
  };
  const keepOut = (g.keepOut || []).filter((r) => r[2] > s[0] && r[0] < s[2] && r[3] > s[1] && r[1] < s[3]);
  const clear = (place) => {
    scene.place(place);
    for (const extra of [0, pull]) {
      for (let p = 0; p < scene.n; p++) scene.off[p] = travel[p] + extra;
      scene.build(YAW0, PITCH0);
      scene.settle(1);
      for (const r of keepOut) if (scene.touches(r[0], r[1], r[2], r[3])) return false;
    }
    return true;
  };
  let place = at(top, 0.5, 0.5);
  if (keepOut.length) {
    search: for (let k = 0; k <= 14; k++) {
      const S = top * (1 - k * 0.035);
      if (S < 14) break;
      for (const [fx, fy] of SLIDES) {
        const candidate = at(S, fx, fy);
        if (clear(candidate)) { place = candidate; break search; }
      }
    }
  }
  return { place, travel, pull };
}
