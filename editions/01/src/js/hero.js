/* Assembly — the live drawing. Takes over the hero when scripts run: the parts list becomes a set of
   toggles, the canvas draws the plan it is handed, and both stay in step. Nothing here listens to
   scrolling, and nothing is redrawn unless the drawing itself has changed. */

import { createScene, fitScene, unpackSpec, LAYERS, YAW0, PITCH0, partLabel } from './assembly-core.js';

const PENCIL = { ink: '#17181b', red: '#b9280f', blue: '#2f5a8a' };
const PAPER = '#ebe6d9';
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// if the live drawing cannot start, show the still that a visit without scripts gets
export function showStill() {
  const stage = document.getElementById('stage');
  const held = stage && stage.querySelector('noscript');
  if (held) stage.innerHTML = held.textContent;
}

// true once the live drawing has taken over
export function startHero() {
  const canvas = document.getElementById('dwg');
  const sheet = document.getElementById('sheet');
  const stage = document.getElementById('stage');
  const partsEl = document.getElementById('parts');
  if (!canvas || !sheet || !stage || !partsEl || !canvas.getContext) return false;
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;
  let spec;
  try { spec = unpackSpec(JSON.parse(canvas.getAttribute('data-plan'))); } catch (err) { return false; }
  if (partsEl.querySelectorAll('a.row').length !== spec.pieces.length) return false;

  const frameEl = sheet.querySelector('.frame');
  const idxEl = sheet.querySelector('.idx');
  const detail = document.getElementById('detail');
  const dX = document.getElementById('d-x');
  const hint = document.getElementById('hint');
  const hintK = document.getElementById('hint-k');
  const toggle = document.getElementById('toggle');
  const turn = document.getElementById('turn');

  const scene = createScene(spec);
  const N = scene.n;

  const mqReduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  let reduce = mqReduce.matches;

  /* ───────── the parts list: links become toggles, and each brings its spec ───────── */

  const rows = Array.from(partsEl.querySelectorAll('a.row')).map((a) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = a.className;
    b.setAttribute('aria-expanded', 'false');
    while (a.firstChild) b.appendChild(a.firstChild);
    const tpl = a.parentNode.querySelector('template');
    a.replaceWith(b);
    if (tpl) tpl.replaceWith(tpl.content);
    return b;
  });
  for (const el of partsEl.querySelectorAll('.ctl')) el.hidden = false;
  if (hintK) hintK.textContent = hintK.getAttribute('data-live') || hintK.textContent;
  canvas.hidden = false;

  /* ───────── view state ───────── */

  let yaw = YAW0, pitch = PITCH0, vyaw = 0, vpitch = 0;
  let E = 1, Et = 1;                    // explode amount and its target
  let sel = -1, hot = -1;
  const selA = new Float64Array(N);     // eased 0..1 pull of each part
  let plot = 1;                         // pen progress of the opening drawing
  let homing = false;
  let turning = false, yawGoal = 0;
  let introT = -1;
  let travel = spec.wide;
  let PULL = 0.95;                      // extra travel for the selected part
  let W = 0, H = 0, DPR = 1;
  let balloonsReady = false;

  function strokeBucket(b, frac) {
    const a = scene.buf[b], n = scene.bn[b];
    if (!n) return;
    ctx.beginPath();
    if (frac >= 1) {
      for (let i = 0; i < n; i += 4) { ctx.moveTo(a[i], a[i + 1]); ctx.lineTo(a[i + 2], a[i + 3]); }
    } else {
      let total = 0;
      for (let i = 0; i < n; i += 4) total += Math.hypot(a[i + 2] - a[i], a[i + 3] - a[i + 1]);
      let budget = total * frac;
      for (let i = 0; i < n && budget > 0; i += 4) {
        const len = Math.hypot(a[i + 2] - a[i], a[i + 3] - a[i + 1]);
        const t = len > budget ? budget / len : 1;
        ctx.moveTo(a[i], a[i + 1]);
        ctx.lineTo(a[i] + (a[i + 2] - a[i]) * t, a[i + 1] + (a[i + 3] - a[i + 1]) * t);
        budget -= len;
      }
    }
    ctx.stroke();
  }

  function draw(dt) {
    for (let p = 0; p < N; p++) scene.off[p] = travel[p] * E + PULL * selA[p];
    scene.setActive(sel, hot);
    scene.build(yaw, pitch);
    const moving = scene.settle(balloonsReady && !reduce ? 1 - Math.exp(-dt * 16) : 1);
    balloonsReady = true;
    scene.leaders();

    const LW = scene.lw, BR = scene.br;
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const [bucket, pencil, alpha, width, dash] of LAYERS) {
      ctx.strokeStyle = PENCIL[pencil];
      ctx.globalAlpha = alpha;
      ctx.lineWidth = width * LW;
      ctx.setLineDash(dash ? dash.map((v) => v * LW) : []);
      strokeBucket(bucket, plot);
    }
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;

    // leaders and balloons
    const ba = clamp((plot - 0.55) / 0.45, 0, 1);
    if (ba > 0) {
      const bx = scene.bx, by = scene.by, lx = scene.lx, ly = scene.ly, lok = scene.lok;
      ctx.globalAlpha = ba;
      ctx.font = `${Math.round(BR * 0.92)}px "Assembly Draft", "Avenir Next", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (let p = 0; p < N; p++) {
        const active = p === sel || p === hot;
        const dx = lx[p] - bx[p], dy = ly[p] - by[p];
        const d = Math.hypot(dx, dy) || 1;
        ctx.strokeStyle = active ? PENCIL.red : PENCIL.ink;
        ctx.fillStyle = active ? PENCIL.red : PENCIL.ink;
        ctx.lineWidth = 0.85 * LW;
        if (!lok[p]) ctx.setLineDash([3 * LW, 3 * LW]);
        ctx.beginPath();
        ctx.moveTo(bx[p] + (dx / d) * BR, by[p] + (dy / d) * BR);
        ctx.lineTo(lx[p], ly[p]);
        ctx.stroke();
        ctx.setLineDash([]);
        if (lok[p]) { ctx.beginPath(); ctx.arc(lx[p], ly[p], 2.1 * LW, 0, 6.2832); ctx.fill(); }
        ctx.beginPath();
        ctx.arc(bx[p], by[p], BR, 0, 6.2832);
        ctx.fillStyle = active ? PENCIL.red : PAPER;
        ctx.fill();
        ctx.lineWidth = 1.15 * LW;
        ctx.stroke();
        ctx.fillStyle = active ? PAPER : PENCIL.ink;
        ctx.fillText(partLabel(p), bx[p], by[p] + BR * 0.06);
      }
      ctx.globalAlpha = 1;
    }
    return moving;
  }

  /* ───────── layout ───────── */

  let cur = null, goal = null;          // where the drawing is placed, and where it is headed
  let glideUntil = 0;                   // a part opening may resize the stage: the drawing eases to its new fit

  function layout() {
    const r = sheet.getBoundingClientRect();
    W = Math.round(r.width); H = Math.round(r.height);
    if (!W || !H) return;
    DPR = Math.min(3, window.devicePixelRatio || 1);
    const cw = Math.round(W * DPR), ch = Math.round(H * DPR);
    if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
    const s = stage.getBoundingClientRect();
    const edge = parseFloat(getComputedStyle(sheet).getPropertyValue('--edge')) || 26;
    // balloons stay inside the border of the sheet, and below the section index when it sits at the top
    const f = frameEl ? frameEl.getBoundingClientRect() : r;
    const m = edge + 4;
    let top = f.top - r.top + m;
    if (idxEl) {
      const ix = idxEl.getBoundingClientRect();
      if (ix.height && ix.bottom <= s.top + 1) top = Math.max(top, ix.bottom - r.top + 5);
    }
    // the lettering the drawing must not run under: the name as set, and the lines below it
    const keepOut = [];
    const pad = 10;
    const nameEl = sheet.querySelector('.name');
    if (nameEl) {
      const nb = nameEl.getBoundingClientRect();
      let x0 = 1e9, x1 = -1e9;
      for (const w of nameEl.querySelectorAll('.w')) { const b = w.getBoundingClientRect(); x0 = Math.min(x0, b.left); x1 = Math.max(x1, b.right); }
      if (x1 > x0) keepOut.push([x0 - r.left - pad, nb.top - r.top - pad, x1 - r.left + pad, nb.bottom - r.top + pad]);
    }
    for (const el of sheet.querySelectorAll('.role, .notes')) {
      const b = el.getBoundingClientRect();
      if (b.width) keepOut.push([b.left - r.left - pad, b.top - r.top - pad, b.right - r.left + pad, b.bottom - r.top + pad]);
    }
    const fit = fitScene(scene, spec, {
      stage: [s.left - r.left, s.top - r.top, s.right - r.left, s.bottom - r.top],
      box: [f.left - r.left + m, top, f.right - r.left - m, f.bottom - r.top - m],
      small: edge < 20,
      keepOut,
    });
    travel = fit.travel;
    PULL = fit.pull;
    goal = fit.place;
    if (!cur || reduce || performance.now() > glideUntil) cur = { ...goal };
    else cur.box = goal.box;
    scene.place(cur);
    balloonsReady = false;
  }
  // true while the drawing is still easing to its fit
  function glide(dt) {
    if (!cur || !goal || cur === goal) return false;
    let moving = false;
    const k = 1 - Math.exp(-dt * 13);
    for (const key of ['S', 'CX', 'CY', 'LW', 'BR']) {
      const v = cur[key] + (goal[key] - cur[key]) * k;
      if (Math.abs(goal[key] - v) < 0.04) cur[key] = goal[key];
      else { cur[key] = v; moving = true; }
    }
    scene.place(cur);
    return moving;
  }

  /* ───────── loop: runs only while something is moving ───────── */

  let raf = 0, last = 0;
  let drag = null;
  function invalidate() { if (!raf) raf = requestAnimationFrame(frame); }
  const approach = (v, t, k, dt) => (reduce ? t : v + (t - v) * (1 - Math.exp(-dt * k)));

  function frame(now) {
    raf = 0;
    const dt = Math.min(0.05, last ? (now - last) / 1000 : 0.016);
    last = now;
    let active = false;

    if (introT >= 0) {
      introT += dt;
      plot = Math.min(1, introT / 1.05);
      plot = 1 - Math.pow(1 - plot, 2.2);
      if (introT > 0.5) Et = 1;
      yaw = approach(yaw, YAW0, 2.6, dt);
      if (introT > 2.6) { introT = -1; plot = 1; }
      active = true;
    }
    if (!drag) {
      if (homing) {
        yaw = approach(yaw, YAW0, 6, dt); pitch = approach(pitch, PITCH0, 6, dt);
        if (Math.abs(yaw - YAW0) + Math.abs(pitch - PITCH0) < 0.002) { yaw = YAW0; pitch = PITCH0; homing = false; }
        active = true;
      } else if (turning) {
        yaw = approach(yaw, yawGoal, 7, dt);
        if (Math.abs(yaw - yawGoal) < 0.002) { yaw = yawGoal; turning = false; }
        active = true;
      } else if (Math.abs(vyaw) + Math.abs(vpitch) > 0.002) {
        yaw += vyaw * dt; pitch += vpitch * dt;
        const fr = Math.exp(-dt * 3.4);
        vyaw *= fr; vpitch *= fr;
        active = true;
      }
    }
    pitch = clamp(pitch, -1.25, 1.4);
    if (glide(dt)) active = true;

    const e0 = E;
    E = approach(E, Et, 6.5, dt);
    if (Math.abs(Et - E) < 0.0006) E = Et;
    if (E !== e0) active = true;
    for (let p = 0; p < N; p++) {
      const t = p === sel ? 1 : 0, a0 = selA[p];
      selA[p] = approach(a0, t, 8, dt);
      if (Math.abs(t - selA[p]) < 0.0006) selA[p] = t;
      if (selA[p] !== a0) active = true;
    }

    if (draw(dt)) active = true;
    if (hint) {
      let az = Math.round((yaw * 180) / Math.PI) % 360;
      if (az < 0) az += 360;
      const el = Math.round((pitch * 180) / Math.PI);
      const txt = 'Az ' + String(az).padStart(3, '0') + '° · El ' + (el < 0 ? '−' : '') + String(Math.abs(el)).padStart(2, '0') + '°';
      if (hint.textContent !== txt) hint.textContent = txt;
    }
    if (active || drag) invalidate();
    else last = 0;
  }

  /* ───────── selection ───────── */

  function select(i) {
    sel = i === sel ? -1 : i;
    glideUntil = performance.now() + 300;
    rows.forEach((r, k) => {
      r.setAttribute('aria-expanded', String(k === sel));
      r.parentNode.classList.toggle('is-open', k === sel);
    });
    if (sel >= 0) {
      const row = rows[sel];
      const nm = document.createElement('h3');
      nm.className = 'd-nm';
      nm.textContent = row.querySelector('.nm').textContent;
      const md = document.createElement('span');
      md.className = 'd-md';
      md.textContent = row.querySelector('.md').textContent;
      const inner = row.parentNode.querySelector('.spec-in');
      detail.replaceChildren(nm, md, ...Array.from(inner ? inner.children : []).map((n) => n.cloneNode(true)));
      detail.hidden = false;
      partsEl.classList.add('has-sel');
    } else {
      detail.hidden = true;
      partsEl.classList.remove('has-sel');
    }
    invalidate();
  }
  function setHot(i) {
    if (hot === i) return;
    hot = i;
    rows.forEach((r, k) => r.classList.toggle('is-hot', k === hot));
    invalidate();
  }
  function close(keepFocus = true) {
    const i = sel;
    if (i < 0) return;
    select(i);
    if (keepFocus) rows[i].focus({ preventScroll: true });
    else setHot(-1);
  }
  function explode() {
    Et = Et > 0.5 ? 0 : 1;
    if (toggle) toggle.setAttribute('data-state', Et > 0.5 ? 'exploded' : 'assembled');
    invalidate();
  }
  function stopIntro() {
    if (introT >= 0) { introT = -1; plot = 1; Et = 1; }
  }

  rows.forEach((r, i) => {
    r.addEventListener('click', () => select(i));
    r.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') setHot(i); });
    r.addEventListener('pointerleave', () => setHot(-1));
    r.addEventListener('focus', () => {
      let kb = true;
      try { kb = r.matches(':focus-visible'); } catch (err) { /* old engines */ }
      if (kb) setHot(i);
    });
    r.addEventListener('blur', () => setHot(-1));
  });
  if (dX) dX.addEventListener('click', (e) => close(e.detail === 0));
  if (toggle) toggle.addEventListener('click', explode);
  if (turn) {
    turn.addEventListener('click', () => {
      stopIntro();
      yawGoal = (turning ? yawGoal : yaw) - Math.PI / 4;
      turning = true; homing = false; vyaw = vpitch = 0;
      invalidate();
    });
  }
  partsEl.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && sel >= 0) { e.preventDefault(); close(); }
  });

  /* ───────── pointer: drag turns, tap picks. On touch a vertical drag is the page's, to scroll ───────── */

  const local = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button) return;
    try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* older engines */ }
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: 0, t: performance.now(), lt: performance.now(), yaw, pitch };
    vyaw = vpitch = 0; homing = false; turning = false;
    stopIntro();
    canvas.classList.add('is-drag');
    sheet.classList.add('is-dragging');
    invalidate();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (drag && e.pointerId === drag.id) {
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      drag.x = e.clientX; drag.y = e.clientY;
      drag.moved += Math.abs(dx) + Math.abs(dy);
      if (drag.moved > 5) {
        const k = 0.0085;
        yaw -= dx * k; pitch += dy * k;
        const now = performance.now(), dt = Math.max(1, now - drag.lt) / 1000;
        drag.lt = now;
        vyaw = vyaw * 0.5 + ((-dx * k) / dt) * 0.5;
        vpitch = vpitch * 0.5 + ((dy * k) / dt) * 0.5;
        setHot(-1);
      }
      invalidate();
    } else if (e.pointerType === 'mouse') {
      const [x, y] = local(e);
      const p = scene.pick(x, y);
      setHot(p);
      canvas.classList.toggle('is-pick', p >= 0);
    }
  });
  const endDrag = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const tap = drag.moved <= 5 && performance.now() - drag.t < 600;
    const idle = performance.now() - drag.lt > 90;
    // a cancelled touch was the page's (a scroll), so the view goes back to where the finger found it
    if (e.type === 'pointercancel') { yaw = drag.yaw; pitch = drag.pitch; }
    drag = null;
    canvas.classList.remove('is-drag');
    sheet.classList.remove('is-dragging');
    if (tap && e.type === 'pointerup') {
      const [x, y] = local(e);
      const p = scene.pick(x, y);
      if (p >= 0) select(p);
      else if (sel >= 0) select(sel);
      vyaw = vpitch = 0;
    } else if (idle || reduce || e.type === 'pointercancel') {
      vyaw = vpitch = 0;
    } else {
      vyaw = clamp(vyaw, -6, 6);
      vpitch = clamp(vpitch, -6, 6);
    }
    if (e.pointerType !== 'mouse') setHot(-1);
    invalidate();
  };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('pointerleave', (e) => { if (!drag && e.pointerType === 'mouse') { setHot(-1); canvas.classList.remove('is-pick'); } });
  canvas.addEventListener('dblclick', () => { homing = true; turning = false; vyaw = vpitch = 0; invalidate(); });

  // keys belong to the drawing only while it has focus, so the page keeps its own
  canvas.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key;
    const arrow = k.startsWith('Arrow');
    if (k.length === 1 && k >= '1' && k <= '9' && Number(k) <= N) select(Number(k) - 1);
    else if (k === 'Escape' || k === '0') { if (sel >= 0) select(sel); }
    else if (k === 'e' || k === 'E') explode();
    else if (k === 'Home') { homing = true; turning = false; vyaw = vpitch = 0; }
    else if (k === 'ArrowLeft') { vyaw += 2.4; homing = false; turning = false; }
    else if (k === 'ArrowRight') { vyaw -= 2.4; homing = false; turning = false; }
    else if (k === 'ArrowUp') { vpitch += 1.6; homing = false; turning = false; }
    else if (k === 'ArrowDown') { vpitch -= 1.6; homing = false; turning = false; }
    else return;
    e.preventDefault();
    stopIntro();
    if (arrow && reduce) { yaw += vyaw * 0.11; pitch += vpitch * 0.11; vyaw = vpitch = 0; }
    invalidate();
  });

  /* ───────── start ───────── */

  layout();
  if (!reduce) {
    introT = 0; plot = 0; E = 0; Et = 0; yaw = YAW0 - 0.55;
  }
  invalidate();

  const relayout = () => { layout(); invalidate(); };
  if ('ResizeObserver' in window) {
    const ro = new ResizeObserver(relayout);
    ro.observe(sheet);
    ro.observe(stage);
  } else window.addEventListener('resize', relayout);
  const onReduce = () => {
    reduce = mqReduce.matches;
    if (reduce) { stopIntro(); vyaw = vpitch = 0; }
    invalidate();
  };
  if (mqReduce.addEventListener) mqReduce.addEventListener('change', onReduce);
  else if (mqReduce.addListener) mqReduce.addListener(onReduce);
  if (document.fonts && document.fonts.load) {
    document.fonts.load('14px "Assembly Draft"').then(relayout, () => {});
  }
  return true;
}
