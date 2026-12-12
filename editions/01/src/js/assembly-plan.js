/* Assembly — the plan: which block the works are cut from, and how far each part travels.

   Build-time only (build.mjs); the page receives the finished plan as data.

   Seven works get the hand-cut dissection of the 3 × 3 × 3 cube from the original drawing, exactly.
   Any other count gets a procedural one with the same guarantee. The guarantee is a property of the cut,
   not of the count: a part that leaves along +d owns every cell in front of each of its cells along +d,
   so parts never collide whatever their travel (two parts on one axis never share a column; two parts on
   different axes would have to both own the cell where their columns cross).

   Any such cut can be laid down row by row without ever backing up, which is what makeField() does:
   in a row of cells along x, a cell that can be neither a y-part cell (the cell above it is not one) nor a
   z-part cell (likewise) has to belong to an x-part, and then so does everything in front of it. So each
   row is an x-suffix, as long as the row demands or longer, and behind it every cell picks y or z from
   what its neighbours allow. Columns of one axis that touch on their face are then merged into parts. */

import { YAW0, PITCH0 } from './assembly-core.js';

const SOMA = {
  dims: [3, 3, 3],
  pieces: [
    { cells: [[2, 0, 0], [2, 1, 0], [2, 2, 0]], dir: 0 },                       // 01 — the bar on the right edge
    { cells: [[1, 0, 1], [2, 0, 1], [2, 1, 1], [2, 0, 2]], dir: 0 },            // 02
    { cells: [[0, 0, 0], [0, 0, 1], [0, 0, 2], [1, 0, 2]], dir: 2 },            // 03
    { cells: [[1, 1, 1], [1, 1, 2], [2, 1, 2], [2, 2, 2]], dir: 2 },            // 04
    { cells: [[0, 1, 1], [0, 1, 2], [0, 2, 2], [1, 2, 2]], dir: 2 },            // 05
    { cells: [[0, 1, 0], [0, 2, 0], [0, 2, 1]], dir: 1 },                       // 06
    { cells: [[1, 0, 0], [1, 1, 0], [1, 2, 0], [1, 2, 1], [2, 2, 1]], dir: 1 }, // 07
  ],
  // how far each part travels when the view is exploded (lattice units); parts that share an axis are
  // staggered so they read as seven. Portrait stages spread upward instead of sideways.
  wide: [1.5, 0.72, 0.68, 1.5, 1.08, 0.72, 1.42],
  tall: [1.0, 0.5, 0.5, 1.02, 0.76, 0.9, 1.72],
};

// the plan as the page receives it: "0:200210220" is a part that leaves along x, one digit per coordinate
export function packPlan(plan) {
  if (Math.max(...plan.dims) > 10) throw new Error('the packed plan carries one digit per coordinate');
  return {
    dims: plan.dims,
    wide: plan.wide,
    tall: plan.tall,
    pieces: plan.pieces.map((p) => p.dir + ':' + p.cells.map((c) => c.join('')).join('')),
  };
}

/* ───────── small tools ───────── */

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PERMS = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];

// the 24 rotations of the lattice, as [axis permutation, signs]
const ROTATIONS = (() => {
  const out = [];
  for (const perm of PERMS) {
    const even = (perm[0] === 0 && perm[1] === 1) || (perm[0] === 1 && perm[1] === 2) || (perm[0] === 2 && perm[1] === 0);
    for (let m = 0; m < 8; m++) {
      const sg = [m & 1 ? -1 : 1, m & 2 ? -1 : 1, m & 4 ? -1 : 1];
      const neg = (sg[0] < 0) + (sg[1] < 0) + (sg[2] < 0);
      if ((neg % 2 === 0) === even) out.push([perm, sg]);
    }
  }
  return out;
})();

// a shape's name, the same for every rotation and position of it
function shapeKey(cells) {
  let best = null;
  for (const [perm, sg] of ROTATIONS) {
    const pts = cells.map((c) => [c[perm[0]] * sg[0], c[perm[1]] * sg[1], c[perm[2]] * sg[2]]);
    const m = [0, 1, 2].map((a) => Math.min(...pts.map((q) => q[a])));
    const key = pts.map((q) => [q[0] - m[0], q[1] - m[1], q[2] - m[2]].join('')).sort().join(' ');
    if (best === null || key < best) best = key;
  }
  return best;
}

/* ───────── the block ───────── */

// the most cube-like lattice that gives each part about as many cells as the original (27 / 7)
export function dimsFor(n) {
  if (n <= 2) return [2, 2, 2];
  let best = null;
  for (let a = 2; a <= 9; a++) for (let b = 2; b <= a; b++) for (let c = 2; c <= b; c++) {
    if (a - c > 1) continue;
    const each = (a * b * c) / n;
    if (each < 3) continue;
    const cost = Math.abs(each - 27 / 7) + (a - c) * 0.05;
    if (!best || cost < best.cost - 1e-9) best = { cost, dims: [a, c, b] };      // wider than tall
  }
  return best.dims;
}

/* ───────── the cut ───────── */

// one valid labelling of every cell with the axis it leaves along (see the note at the top)
function makeField(dims, rnd) {
  const [a, b, c] = dims;
  const L = new Int8Array(a * b * c).fill(-1);
  const id = (x, y, z) => x + a * (y + b * z);
  const pStart = 0.15 + rnd() * 0.5;      // a row with no demand still starts an x-part
  const pDeep = 0.15 + rnd() * 0.5;       // … and runs deeper than it must
  const pKeep = 0.3 + rnd() * 0.6;        // a cell behind the suffix agrees with the cell in front of it
  const pY = 0.3 + rnd() * 0.4;
  const canY = new Array(a), canZ = new Array(a);
  for (let z = c - 1; z >= 0; z--) for (let y = b - 1; y >= 0; y--) {
    let k = a;
    for (let x = a - 1; x >= 0; x--) {
      canY[x] = y === b - 1 || L[id(x, y + 1, z)] === 1;
      canZ[x] = z === c - 1 || L[id(x, y, z + 1)] === 2;
      if (!canY[x] && !canZ[x]) k = x;
    }
    if (k === a && rnd() < pStart) k = a - 1;
    while (k > 0 && k < a && rnd() < pDeep) k--;
    for (let x = a - 1; x >= 0; x--) {
      let v;
      if (x >= k) v = 0;
      else if (canY[x] && canZ[x]) {
        const front = x + 1 < k ? L[id(x + 1, y, z)] : -1;
        v = front > 0 && rnd() < pKeep ? front : rnd() < pY ? 1 : 2;
      } else v = canY[x] ? 1 : 2;
      L[id(x, y, z)] = v;
    }
  }
  return L;
}

// columns of one axis, merged where they touch on their face until there are n parts
function makeParts(dims, L, n, rnd, maxSize) {
  const [a, b, c] = dims;
  const id = (x, y, z) => x + a * (y + b * z);
  const cols = [];                        // { d, u, v, cells }
  const colAt = new Map();
  for (let d = 0; d < 3; d++) {
    const e = (d + 1) % 3, f = (d + 2) % 3;
    for (let u = 0; u < dims[e]; u++) for (let v = 0; v < dims[f]; v++) {
      const cells = [];
      for (let t = dims[d] - 1; t >= 0; t--) {
        const q = [0, 0, 0];
        q[d] = t; q[e] = u; q[f] = v;
        if (L[id(q[0], q[1], q[2])] !== d) break;
        cells.push(q);
      }
      if (cells.length) { colAt.set(d + ',' + u + ',' + v, cols.length); cols.push({ d, u, v, cells }); }
    }
  }
  if (cols.length < n) return null;
  // union–find over columns
  const parent = cols.map((_, i) => i);
  const size = cols.map((col) => col.cells.length);
  const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  const links = [];
  cols.forEach((col, i) => {
    for (const [du, dv] of [[1, 0], [0, 1]]) {
      const j = colAt.get(col.d + ',' + (col.u + du) + ',' + (col.v + dv));
      if (j !== undefined) links.push([i, j]);
    }
  });
  let count = cols.length;
  while (count > n) {
    // the smallest part that can still grow takes its smallest neighbour
    let best = null;
    for (const [i, j] of links) {
      const ri = find(i), rj = find(j);
      if (ri === rj) continue;
      const total = size[ri] + size[rj];
      if (total > maxSize) continue;
      const key = Math.min(size[ri], size[rj]) * 100 + total + rnd() * 0.9;
      if (!best || key < best.key) best = { key, ri, rj };
    }
    if (!best) return null;
    parent[best.rj] = best.ri;
    size[best.ri] += size[best.rj];
    count--;
  }
  const byRoot = new Map();
  cols.forEach((col, i) => {
    const r = find(i);
    if (!byRoot.has(r)) byRoot.set(r, { dir: col.d, cells: [] });
    byRoot.get(r).cells.push(...col.cells);
  });
  return [...byRoot.values()];
}

const isBar = (cells) => [0, 1, 2].filter((ax) => cells.some((q) => q[ax] !== cells[0][ax])).length <= 1;
function isBox(cells) {
  let vol = 1;
  for (let ax = 0; ax < 3; ax++) {
    const v = cells.map((q) => q[ax]);
    vol *= Math.max(...v) - Math.min(...v) + 1;
  }
  return vol === cells.length;
}

// lower is better: even sizes, the three axes shared out, bent parts that reach into each other
function score(dims, pieces) {
  const n = pieces.length;
  const each = (dims[0] * dims[1] * dims[2]) / n;
  let s = 0;
  const perDir = [0, 0, 0];
  const keys = new Map();
  let bars = 0, edgeBar = false;
  for (const p of pieces) {
    const k = p.cells.length;
    s += (k - each) * (k - each) * 0.6;
    if (k === 1) s += 30;
    else if (k === 2) s += each >= 3 ? 8 : 0;
    if (k > 6) s += (k - 6) * 6;
    perDir[p.dir]++;
    if (isBar(p.cells)) {
      bars++;
      // the original's first part: an upright bar on the right edge
      if (p.dir === 0 && k === dims[1] && p.cells.every((q) => q[0] === dims[0] - 1 && q[2] === 0)) edgeBar = true;
    } else if (isBox(p.cells)) s += 4;
    const key = shapeKey(p.cells);
    keys.set(key, (keys.get(key) || 0) + 1);
  }
  for (const k of perDir) s += (k - n / 3) * (k - n / 3) * 1.2;
  if (n >= 3 && perDir.some((k) => k === 0)) s += 12;
  s += Math.max(0, bars - 1) * 3;
  if (edgeBar) s -= 3;
  for (const k of keys.values()) s += (k - 1) * (k - 1) * 0.8;
  // reach: a part whose bounding box takes in cells of other parts is nested with them
  let nested = 0;
  for (const p of pieces) {
    let vol = 1;
    for (let ax = 0; ax < 3; ax++) {
      const v = p.cells.map((q) => q[ax]);
      vol *= Math.max(...v) - Math.min(...v) + 1;
    }
    nested += Math.min(4, vol - p.cells.length);
  }
  s -= (nested / n) * 1.4;
  return s;
}

// drawing order, as in the original: the x-parts first (the edge bar leading), then z, then y
function order(dims, pieces) {
  const rank = [0, 2, 1];
  const mid = (p, ax) => p.cells.reduce((t, q) => t + q[ax], 0) / p.cells.length;
  const lead = (p) => (p.dir === 0 && isBar(p.cells) && p.cells.every((q) => q[0] === dims[0] - 1) ? 0 : 1);
  const key = (p) => (p.dir === 0 ? [lead(p), mid(p, 2), -mid(p, 1)] : p.dir === 2 ? [mid(p, 1), mid(p, 0), 0] : [mid(p, 0), mid(p, 2), 0]);
  return pieces
    .map((p) => ({ p, r: rank[p.dir], k: key(p) }))
    .sort((u, v) => u.r - v.r || u.k[0] - v.k[0] || u.k[1] - v.k[1] || u.k[2] - v.k[2])
    .map((e) => {
      const d = e.p.dir, a = (d + 1) % 3, b = (d + 2) % 3;
      return { dir: d, cells: e.p.cells.slice().sort((u, v) => u[b] - v[b] || u[a] - v[a] || u[d] - v[d]) };
    });
}

/* ───────── checks ───────── */

// throws unless the plan is a true dissection that can always come apart
export function checkPlan(plan) {
  const [a, b, c] = plan.dims;
  const owner = new Int16Array(a * b * c).fill(-1);
  const id = (q) => q[0] + a * (q[1] + b * q[2]);
  plan.pieces.forEach((p, i) => {
    if (!p.cells.length) throw new Error(`part ${i + 1} is empty`);
    for (const q of p.cells) {
      if (q[0] < 0 || q[1] < 0 || q[2] < 0 || q[0] >= a || q[1] >= b || q[2] >= c) throw new Error(`part ${i + 1} leaves the block`);
      if (owner[id(q)] !== -1) throw new Error(`parts ${owner[id(q)] + 1} and ${i + 1} overlap`);
      owner[id(q)] = i;
    }
  });
  if (owner.includes(-1)) throw new Error('the block has a hole');
  plan.pieces.forEach((p, i) => {
    for (const q of p.cells) {
      const f = [q[0], q[1], q[2]];
      f[p.dir]++;
      if (f[p.dir] < plan.dims[p.dir] && owner[id(f)] !== i) throw new Error(`part ${i + 1} is blocked along its axis`);
    }
    const seen = new Set([id(p.cells[0])]);
    const todo = [p.cells[0]];
    while (todo.length) {
      const q = todo.pop();
      for (let ax = 0; ax < 3; ax++) for (const s of [1, -1]) {
        const m = [q[0], q[1], q[2]];
        m[ax] += s;
        if (m[ax] < 0 || m[ax] >= plan.dims[ax] || owner[id(m)] !== i || seen.has(id(m))) continue;
        seen.add(id(m));
        todo.push(m);
      }
    }
    if (seen.size !== p.cells.length) throw new Error(`part ${i + 1} is in two pieces`);
  });
  for (const key of ['wide', 'tall']) {
    if (!Array.isArray(plan[key]) || plan[key].length !== plan.pieces.length || plan[key].some((t) => !(t >= 0))) {
      throw new Error(`travel "${key}" does not match the parts`);
    }
  }
  return plan;
}

/* ───────── travel ───────── */

/* how far each part travels in the exploded view. A coarse raster of the home view measures a candidate:
   how much of the drawing has one part in front of another, how large the whole thing is for a stage of
   the given shape, and whether parts on one axis step apart enough to read as separate. The weights are
   set so that the hand-tuned travel of the original seven-part drawing is what this would choose too. */
export function travelMeter(dims, pieces, aspect) {
  const n = pieces.length;
  const cy = Math.cos(YAW0), sy = Math.sin(YAW0), cp = Math.cos(PITCH0), sp = Math.sin(PITCH0);
  const rt = [cy, 0, -sy], up = [-sy * sp, cp, -cy * sp];
  const R = 7;                                   // raster cells per lattice unit
  const SPAN = Math.max(dims[0], dims[1], dims[2]) + 6;
  const GW = Math.ceil(SPAN * 2 * R);
  const grid = new Int16Array(GW * GW);
  const pts = [];                                // sample points through every cell, per part
  const SUB = 4;
  for (const p of pieces) {
    const list = [];
    for (const q of p.cells) for (let i = 0; i <= SUB; i++) for (let j = 0; j <= SUB; j++) for (let k = 0; k <= SUB; k++) {
      const x = q[0] + i / SUB - dims[0] / 2, y = q[1] + j / SUB - dims[1] / 2, z = q[2] + k / SUB - dims[2] / 2;
      list.push(x * rt[0] + z * rt[2], -(x * up[0] + y * up[1] + z * up[2]));
    }
    pts.push(list);
  }
  const ax = [[rt[0], -up[0]], [0, -up[1]], [rt[2], -up[2]]];      // screen step of one unit along x, y, z
  const touching = [];                           // parts on one axis that share a face
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    if (pieces[i].dir !== pieces[j].dir) continue;
    const near = pieces[i].cells.some((u) => pieces[j].cells.some((v) => Math.abs(u[0] - v[0]) + Math.abs(u[1] - v[1]) + Math.abs(u[2] - v[2]) === 1));
    if (near) touching.push([i, j]);
  }
  return (t) => {
    grid.fill(0);
    let overlap = 0, area = 0, x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
    for (let p = 0; p < n; p++) {
      const d = pieces[p].dir, ox = ax[d][0] * t[p], oy = ax[d][1] * t[p];
      const list = pts[p];
      let px0 = 1e9, px1 = -1e9, py0 = 1e9, py1 = -1e9;
      for (let i = 0; i < list.length; i += 2) {
        const x = list[i] + ox, y = list[i + 1] + oy;
        if (x < px0) px0 = x;
        if (x > px1) px1 = x;
        if (y < py0) py0 = y;
        if (y > py1) py1 = y;
        const g = Math.round((x + SPAN) * R) + GW * Math.round((y + SPAN) * R);
        const was = grid[g];
        if (was === p + 1) continue;
        if (was === 0) { grid[g] = p + 1; area++; } else if (was > 0) { grid[g] = -1; overlap++; }
      }
      // room for the balloon beyond the part, along its axis
      const bxm = ax[d][0] * 0.62, bym = ax[d][1] * 0.62;
      x0 = Math.min(x0, px0 + Math.min(0, bxm)); x1 = Math.max(x1, px1 + Math.max(0, bxm));
      y0 = Math.min(y0, py0 + Math.min(0, bym)); y1 = Math.max(y1, py1 + Math.max(0, bym));
    }
    let crowd = 0;
    for (const [i, j] of touching) {
      const gap = Math.abs(t[i] - t[j]);
      if (gap < 0.34) crowd += 0.34 - gap;
    }
    // the drawing is scaled until `size` fills the stage; measured against the seated block
    return { overlap: overlap / area, size: Math.max((x1 - x0) / aspect, y1 - y0), crowd };
  };
}

const TRAVEL_W = { overlap: 2, size: 1, crowd: 4, far: 0.3 };

function planTravel(dims, pieces, aspect, rnd) {
  const meter = travelMeter(dims, pieces, aspect);
  const cost = (t) => {
    const m = meter(t);
    let far = 0;
    for (const v of t) far += (v - 1) * (v - 1);
    return m.overlap * TRAVEL_W.overlap + m.size * TRAVEL_W.size + m.crowd * TRAVEL_W.crowd + (far / t.length) * TRAVEL_W.far;
  };
  const STEPS = [];
  for (let v = 0.5; v <= 1.751; v += 0.125) STEPS.push(+v.toFixed(3));
  let best = null;
  for (let start = 0; start < 6; start++) {
    const t = pieces.map(() => STEPS[1 + Math.floor(rnd() * 6)]);
    let c = cost(t);
    for (let pass = 0; pass < 8; pass++) {
      let improved = false;
      const seq = pieces.map((_, i) => i).sort(() => rnd() - 0.5);
      for (const p of seq) {
        const keep = t[p];
        let bestV = keep, bestC = c;
        for (const v of STEPS) {
          if (v === keep) continue;
          t[p] = v;
          const cc = cost(t);
          if (cc < bestC - 1e-9) { bestC = cc; bestV = v; }
        }
        t[p] = bestV;
        if (bestV !== keep) { c = bestC; improved = true; }
      }
      if (!improved) break;
    }
    if (!best || c < best.c) best = { c, t: t.slice() };
  }
  return best.t;
}
/* ───────── the plan ───────── */

const cache = new Map();

export function planAssembly(n) {
  if (!(Number.isInteger(n) && n >= 1)) throw new Error(`cannot plan an assembly of ${n} parts`);
  if (n > 99) throw new Error('the drawing numbers its parts with two digits: 99 works at most');
  if (cache.has(n)) return cache.get(n);
  let plan;
  if (n === 7) plan = SOMA;
  else {
    const dims = dimsFor(n);
    const rnd = mulberry32(0x9e3779b1 ^ (n * 2654435761));
    const each = (dims[0] * dims[1] * dims[2]) / n;
    const maxSize = Math.max(4, Math.ceil(each) + 2);
    let best = null;
    for (let attempt = 0, found = 0; attempt < 120000 && found < 4000; attempt++) {
      // cut in a shuffled frame so no axis is favoured, then turn the cut back
      const perm = PERMS[Math.floor(rnd() * 6)];
      const d2 = [dims[perm[0]], dims[perm[1]], dims[perm[2]]];
      const L = makeField(d2, rnd);
      const parts = makeParts(d2, L, n, rnd, maxSize);
      if (!parts) continue;
      const pieces = parts.map((p) => ({
        dir: perm[p.dir],
        cells: p.cells.map((q) => { const o = [0, 0, 0]; o[perm[0]] = q[0]; o[perm[1]] = q[1]; o[perm[2]] = q[2]; return o; }),
      }));
      found++;
      const s = score(dims, pieces);
      if (!best || s < best.s) best = { s, pieces };
    }
    if (!best) best = { pieces: slabs(dims, n) };
    const pieces = order(dims, best.pieces);
    plan = {
      dims,
      pieces,
      wide: planTravel(dims, pieces, 1.45, mulberry32(n * 7919 + 1)),
      tall: planTravel(dims, pieces, 0.78, mulberry32(n * 7919 + 2)),
    };
  }
  checkPlan(plan);
  cache.set(n, plan);
  return plan;
}

// last resort, always possible: upright prisms that all lift out of the top
function slabs(dims, n) {
  const [a, b, c] = dims;
  const cols = [];
  for (let z = 0; z < c; z++) for (let x = 0; x < a; x++) cols.push([z % 2 ? a - 1 - x : x, z]);     // a snake over the footprint
  if (cols.length < n) throw new Error(`a ${dims.join(' × ')} block cannot be cut into ${n} parts`);
  const pieces = [];
  for (let i = 0; i < n; i++) {
    const from = Math.floor((i * cols.length) / n), to = Math.floor(((i + 1) * cols.length) / n);
    const cells = [];
    for (let k = from; k < to; k++) for (let y = 0; y < b; y++) cells.push([cols[k][0], y, cols[k][1]]);
    pieces.push({ dir: 1, cells });
  }
  return pieces;
}
