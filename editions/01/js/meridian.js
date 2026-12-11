(() => {
  'use strict';

  const root = document.documentElement;
  const hero = document.getElementById('hero');
  const canvas = document.getElementById('optical-canvas');
  const worksTrigger = document.getElementById('works-trigger');
  const worksDrawer = document.getElementById('works-drawer');
  const worksClose = document.getElementById('works-close');
  const drawerBackdrop = document.getElementById('drawer-backdrop');
  const motionToggle = document.getElementById('motion-toggle');
  const motionLabel = document.getElementById('motion-label');
  const workItems = Array.from(document.querySelectorAll('.drawer-work-item'));
  const copyEmailBtn = document.getElementById('copy-email-btn');
  const contactForm = document.getElementById('contact-form');
  const contactStatus = document.getElementById('contact-status');
  const contactSubmit = document.getElementById('contact-submit');

  /* ==========================================================================
     1. One-Click Email Copy (works on all pages that include #copy-email-btn)
     ========================================================================== */

  if (copyEmailBtn) {
    let copyTimer = 0;
    copyEmailBtn.addEventListener('click', async () => {
      const email = copyEmailBtn.dataset.email || 'komal@revhance.com';
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(email);
          copyEmailBtn.textContent = 'Copied';
          copyEmailBtn.classList.add('is-copied');
          if (copyTimer) window.clearTimeout(copyTimer);
          copyTimer = window.setTimeout(() => {
            copyEmailBtn.textContent = 'Copy';
            copyEmailBtn.classList.remove('is-copied');
          }, 2200);
        } else {
          window.location.href = `mailto:${email}`;
        }
      } catch {
        window.location.href = `mailto:${email}`;
      }
    });
  }

  /* ==========================================================================
     2. Progressive Contact Form (/api/contact)
     ========================================================================== */

  if (contactForm && contactStatus) {
    const startedAt = Date.now();
    const elapsedInput = contactForm.querySelector('input[name="form_elapsed_s"]');

    contactForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      contactStatus.classList.remove('is-error', 'is-success');

      const elapsedSec = Math.round(((Date.now() - startedAt) / 1000) * 10) / 10;
      if (elapsedInput) elapsedInput.value = String(elapsedSec);

      const formData = new FormData(contactForm);
      const payload = {
        name: String(formData.get('name') || '').trim(),
        contact: String(formData.get('contact') || '').trim(),
        message: String(formData.get('message') || '').trim(),
        kg_hp: String(formData.get('kg_hp') || '').trim(),
        form_elapsed_s: elapsedSec,
      };

      if (!payload.name || !payload.contact || payload.message.length < 4) {
        contactStatus.textContent = 'Please include your name, reply email, and a short message.';
        contactStatus.classList.add('is-error');
        return;
      }

      if (contactSubmit) {
        contactSubmit.disabled = true;
        contactSubmit.textContent = 'Sending…';
      }
      contactStatus.textContent = '';

      try {
        const res = await fetch('/api/contact', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(payload),
        });
        let data = {};
        try {
          data = await res.json();
        } catch {
          data = {};
        }

        if (res.ok && data.ok) {
          contactForm.reset();
          contactStatus.textContent = data.standIn
            ? 'Local preview accepted (stand-in endpoint — nothing was sent).'
            : "Sent. Thank you — I'll reply soon.";
          contactStatus.classList.add('is-success');
        } else {
          contactStatus.textContent =
            data.error || 'Could not send right now. Please email komal@revhance.com directly.';
          contactStatus.classList.add('is-error');
        }
      } catch {
        contactStatus.textContent =
          'Network unavailable. Please email komal@revhance.com directly once connected.';
        contactStatus.classList.add('is-error');
      } finally {
        if (contactSubmit) {
          contactSubmit.disabled = false;
          contactSubmit.textContent = 'Send note';
        }
      }
    });
  }

  // Exit early on subpages (/notes, /colophon, /404) that do not mount the WebGL2 hero
  if (!hero || !canvas) return;

  /* ==========================================================================
     3. Meridian Glass — Elevated WebGL2 Optical Engine & Drawer Controller
     ========================================================================== */

  const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');

  const state = {
    reducedMotion: reducedMotionQuery.matches,
    userPaused: false,
    drawerOpen: false,
    heroVisible: true,
    isRunning: false,
    rafId: 0,
    lastTime: 0,
    simTime: 18.4,
    // Smooth pointer optical steering (-1..1)
    targetPtrX: 0.0,
    targetPtrY: 0.0,
    ptrX: 0.0,
    ptrY: 0.0,
    // Scroll-coupled optical glide (0 at top -> 1 leaving hero)
    targetScroll: 0.0,
    scroll: 0.0,
    // Harmonic optical nudge when exploring Works drawer
    targetHarmonic: 0.0,
    harmonic: 0.0,
    // Elastic optical ripple on pointer tap/click
    rippleX: 0.0,
    rippleY: 0.0,
    rippleAge: 10.0,
    rippleAmp: 0.0,
    // Adaptive DPR guard
    dprCap: 2.0,
    slowFrames: 0,
    crawlFrames: 0,
  };

  const glState = {
    gl: null,
    program: null,
    vao: null,
    uniforms: null,
    ready: false,
    width: 0,
    height: 0,
  };

  const outsideDrawer = Array.from(
    document.querySelectorAll('.skip-link, .gallery-frame, #main, .site-footer')
  );

  function setDrawerOpen(open) {
    if (!worksDrawer || !worksTrigger || state.drawerOpen === open) return;
    state.drawerOpen = open;
    hero.classList.toggle('is-drawer-open', open);
    root.classList.toggle('has-drawer-open', open);
    worksTrigger.setAttribute('aria-expanded', String(open));
    if (drawerBackdrop) drawerBackdrop.setAttribute('aria-hidden', String(!open));
    outsideDrawer.forEach((el) => {
      el.inert = open;
    });

    if (open) {
      worksDrawer.removeAttribute('inert');
      worksDrawer.setAttribute('aria-hidden', 'false');
      state.targetHarmonic = 0.24;
      if (worksClose) worksClose.focus({ preventScroll: true });
    } else {
      worksTrigger.focus({ preventScroll: true });
      worksDrawer.setAttribute('inert', '');
      worksDrawer.setAttribute('aria-hidden', 'true');
      state.targetHarmonic = 0.0;
    }

    if (shouldRenderSingleFrame()) {
      renderFrame(0);
    }
  }

  if (worksTrigger) {
    worksTrigger.setAttribute('role', 'button');
    worksTrigger.setAttribute('aria-haspopup', 'dialog');
    worksTrigger.setAttribute('aria-expanded', 'false');
    worksTrigger.setAttribute('aria-controls', 'works-drawer');
    worksTrigger.addEventListener('click', (event) => {
      event.preventDefault();
      setDrawerOpen(!state.drawerOpen);
    });
    worksTrigger.addEventListener('keydown', (event) => {
      if (event.key === ' ') {
        event.preventDefault();
        setDrawerOpen(!state.drawerOpen);
      }
    });
  }
  if (worksClose) {
    worksClose.addEventListener('click', () => setDrawerOpen(false));
  }
  if (drawerBackdrop) {
    drawerBackdrop.addEventListener('click', () => setDrawerOpen(false));
  }
  if (worksDrawer) {
    worksDrawer.addEventListener('click', (event) => {
      if (event.target && event.target.closest('a[href^="#"]')) {
        setDrawerOpen(false);
      }
    });
  }

  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && state.drawerOpen) {
      event.preventDefault();
      setDrawerOpen(false);
    }
  });

  workItems.forEach((item, index) => {
    const count = Math.max(1, workItems.length - 1);
    const shift = ((index / count) * 2 - 1) * 0.58;
    const activate = () => {
      state.targetHarmonic = shift;
      if (shouldRenderSingleFrame()) {
        state.harmonic = shift;
        renderFrame(0);
      }
    };
    const deactivate = () => {
      state.targetHarmonic = state.drawerOpen ? 0.24 : 0.0;
    };
    item.addEventListener('mouseenter', activate);
    item.addEventListener('focusin', activate);
    item.addEventListener('mouseleave', deactivate);
  });

  function isMotionActive() {
    return !state.reducedMotion && !state.userPaused && !document.hidden && state.heroVisible;
  }

  function shouldRenderSingleFrame() {
    return !isMotionActive() && glState.ready && state.heroVisible;
  }

  function updateMotionUI() {
    if (!motionToggle || !motionLabel) return;
    const active = !state.reducedMotion && !state.userPaused;
    motionToggle.setAttribute('aria-pressed', String(active));
    motionToggle.setAttribute('aria-label', 'Daylight motion');
    motionLabel.textContent = 'Daylight';
  }

  if (motionToggle) {
    motionToggle.addEventListener('click', () => {
      if (state.reducedMotion) {
        state.reducedMotion = false;
        state.userPaused = false;
      } else {
        state.userPaused = !state.userPaused;
      }
      updateMotionUI();
      syncLoopState();
    });
  }

  const onReducedMotionChange = (event) => {
    state.reducedMotion = event.matches;
    if (state.reducedMotion) {
      state.ptrX = 0.0;
      state.ptrY = 0.0;
      state.targetPtrX = 0.0;
      state.targetPtrY = 0.0;
      state.rippleAmp = 0.0;
    }
    updateMotionUI();
    syncLoopState();
  };

  if (typeof reducedMotionQuery.addEventListener === 'function') {
    reducedMotionQuery.addEventListener('change', onReducedMotionChange);
  }

  updateMotionUI();

  // Scroll-coupled refraction & off-screen GPU sleep
  function updateScrollProgress() {
    if (state.reducedMotion) return;
    const heroH = Math.max(1, hero.offsetHeight || window.innerHeight || 1);
    const y = window.scrollY || 0;
    state.targetScroll = Math.max(0, Math.min(1, y / heroH));
    if (shouldRenderSingleFrame()) {
      state.scroll = state.targetScroll;
      renderFrame(0);
    }
  }

  window.addEventListener('scroll', updateScrollProgress, { passive: true });
  updateScrollProgress();

  if (typeof IntersectionObserver === 'function') {
    const obs = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          state.heroVisible = entry.isIntersecting;
          syncLoopState();
        }
      },
      { threshold: 0.01 }
    );
    obs.observe(hero);
  }

  // Pointer & touch optical steering
  function updatePointerNormalized(clientX, clientY) {
    const rect = hero.getBoundingClientRect();
    const w = rect.width || window.innerWidth || 1;
    const h = rect.height || window.innerHeight || 1;
    state.targetPtrX = Math.max(-1, Math.min(1, ((clientX - rect.left) / w) * 2 - 1));
    state.targetPtrY = Math.max(-1, Math.min(1, 1 - ((clientY - rect.top) / h) * 2));
  }

  hero.addEventListener(
    'pointermove',
    (event) => {
      if (state.reducedMotion || !state.heroVisible) return;
      updatePointerNormalized(event.clientX, event.clientY);
    },
    { passive: true }
  );

  hero.addEventListener(
    'pointerdown',
    (event) => {
      if (state.reducedMotion || !state.heroVisible) return;
      if (event.target && event.target.closest('a, button, .works-drawer')) return;
      updatePointerNormalized(event.clientX, event.clientY);

      const rect = hero.getBoundingClientRect();
      const w = rect.width || 1;
      const h = rect.height || 1;
      const minDim = Math.min(w, h);
      state.rippleX = (event.clientX - rect.left - 0.5 * w) / minDim;
      state.rippleY = (0.5 * h - (event.clientY - rect.top)) / minDim;
      state.rippleAge = 0.0;
      state.rippleAmp = 1.0;
    },
    { passive: true }
  );

  hero.addEventListener(
    'pointerleave',
    () => {
      state.targetPtrX = 0.0;
      state.targetPtrY = 0.0;
    },
    { passive: true }
  );

  /* ==========================================================================
     WebGL2 Optical Raymarcher — Fluted Low-Iron Glass & Coupled Caustics
     ========================================================================== */

  const VERTEX_SRC = `#version 300 es
    precision highp float;
    const vec2 POS[3] = vec2[3](
      vec2(-1.0, -1.0),
      vec2( 3.0, -1.0),
      vec2(-1.0,  3.0)
    );
    void main() {
      gl_Position = vec4(POS[gl_VertexID], 0.0, 1.0);
    }
  `;

  const FRAGMENT_SRC = `#version 300 es
    precision highp float;

    out vec4 fragColor;

    uniform vec2  u_res;
    uniform float u_time;
    uniform vec2  u_pointer;
    uniform float u_harmonic;
    uniform float u_scroll;
    uniform vec3  u_ripple;
    uniform float u_rippleAmp;

    const float PI = 3.14159265359;

    float hash21(vec2 p) {
      p = fract(p * vec2(123.34, 456.21));
      p += dot(p, p + 45.32);
      return fract(p.x * p.y);
    }

    float vnoise(vec2 p) {
      vec2 i = floor(p);
      vec2 f = fract(p);
      vec2 u = f * f * (3.0 - 2.0 * f);
      float a = hash21(i);
      float b = hash21(i + vec2(1.0, 0.0));
      float c = hash21(i + vec2(0.0, 1.0));
      float d = hash21(i + vec2(1.0, 1.0));
      return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
    }

    float fbmTravertine(vec2 p) {
      float sum = 0.0;
      float amp = 0.5;
      mat2 rot = mat2(0.96, 0.28, -0.28, 0.96);
      for (int i = 0; i < 4; i++) {
        sum += amp * vnoise(p);
        p = rot * p * 2.04 + vec2(7.3, 1.9);
        amp *= 0.48;
      }
      return sum;
    }

    struct StageGeom {
      vec2  slabCenter;
      vec2  slabHalf;
      float slabZ;
      float slabThick;
      vec2  lensOffset;
      float lensRad;
      float landscape;
    };

    StageGeom getStageGeom() {
      float aspect = u_res.x / max(u_res.y, 1.0);
      float landscape = smoothstep(0.84, 1.12, aspect);

      float deskX = mix(0.23, 0.315, smoothstep(1.1, 1.65, aspect));
      vec2 centerDesk = vec2(deskX, 0.056 + u_scroll * 0.14);
      vec2 halfDesk = vec2(0.212, 0.316);

      float halfH = 0.5 / max(aspect, 0.35);
      float mobY = clamp(halfH * 0.34, 0.21, 0.37) + u_scroll * 0.12;
      vec2 centerMob = vec2(-0.045, mobY);
      vec2 halfMob = vec2(0.228, 0.322);

      StageGeom g;
      g.slabCenter = mix(centerMob, centerDesk, landscape);
      g.slabHalf   = mix(halfMob, halfDesk, landscape);
      g.slabZ      = mix(0.148, 0.182, landscape) + u_scroll * 0.03;
      g.slabThick  = 0.042;
      g.lensOffset = vec2(0.0, g.slabHalf.y * 0.10);
      g.lensRad    = g.slabHalf.x * 0.54;
      g.landscape  = landscape;
      return g;
    }

    float glassSurfaceHeight(vec2 localXY, StageGeom g) {
      vec2 uv = localXY / g.slabHalf;
      vec2 edgeDist = 1.0 - abs(uv);

      float fluteMask = smoothstep(0.058, 0.138, edgeDist.x) *
                        smoothstep(0.058, 0.138, edgeDist.y);

      float phase = uv.x * 13.0 * PI;
      float flute = 0.86 * cos(phase) + 0.14 * cos(2.0 * phase);

      vec2 dLens = localXY - g.lensOffset;
      float rLens = length(dLens);
      float rn = clamp(rLens / g.lensRad, 0.0, 1.0);
      float bowl = 1.0 - rn * rn;
      float bowlSq = bowl * bowl;

      float dishBlend = smoothstep(g.lensRad * 1.18, g.lensRad * 0.56, rLens);
      float fluteMod = mix(1.0, 0.15, dishBlend);
      float hFlute = (0.0132 * g.slabHalf.x) * flute * fluteMask * fluteMod;
      float hDish = -(0.056 * g.slabHalf.x) * bowlSq;

      float hRipple = 0.0;
      if (u_rippleAmp > 0.001) {
        vec2 rDiff = (localXY + g.slabCenter) - u_ripple.xy;
        float rD = length(rDiff);
        float age = u_ripple.z;
        float waveEnv = exp(-rD * 5.0) * exp(-age * 1.35) * smoothstep(0.0, 0.12, age);
        hRipple = u_rippleAmp * (0.0052 * g.slabHalf.x) *
                  sin(rD * 40.0 - age * 7.0) * waveEnv * fluteMask;
      }

      return hFlute + hDish + hRipple;
    }

    float sdRoundRect2D(vec2 p, vec2 b, float r) {
      vec2 q = abs(p) - b + r;
      return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
    }

    float mapGlass(vec3 p, StageGeom g) {
      vec3 q = p - vec3(g.slabCenter, g.slabZ);

      float hFront = glassSurfaceHeight(q.xy, g);
      vec2 uv = q.xy / g.slabHalf;
      float hBack = -0.0035 * g.slabHalf.x * (1.0 - clamp(dot(uv, uv) * 0.5, 0.0, 1.0));

      float rCorner = 0.010;
      vec3 b = vec3(g.slabHalf, g.slabThick);

      vec3 qb = q;
      float xyIn = smoothstep(0.03, -0.02, sdRoundRect2D(q.xy, g.slabHalf * 0.965, rCorner));
      float frontMix = smoothstep(-0.015, 0.018, q.z);
      qb.z -= mix(hBack, hFront, frontMix) * xyIn;

      vec3 d = abs(qb) - b + rCorner;
      float dBox = length(max(d, 0.0)) + min(max(d.x, max(d.y, d.z)), 0.0) - rCorner;

      float bevelEdge = max(abs(q.x) - g.slabHalf.x, abs(q.y) - g.slabHalf.y);
      float dChamfer = (bevelEdge + (q.z - g.slabThick) + 0.0155) * 0.70710678;

      float k = 0.0042;
      float h = clamp(0.5 - 0.5 * (dChamfer - dBox) / k, 0.0, 1.0);
      float dSlab = mix(dChamfer, dBox, h) + k * h * (1.0 - h);

      return dSlab * 0.68;
    }

    vec3 calcGlassNormal(vec3 p, StageGeom g) {
      const float e = 0.00072;
      const vec2 k = vec2(1.0, -1.0);
      return normalize(
        k.xyy * mapGlass(p + k.xyy * e, g) +
        k.yyx * mapGlass(p + k.yyx * e, g) +
        k.yxy * mapGlass(p + k.yxy * e, g) +
        k.xxx * mapGlass(p + k.xxx * e, g)
      );
    }

    vec2 intersectBox(vec3 ro, vec3 rd, vec3 boxMin, vec3 boxMax) {
      vec3 invRd = 1.0 / rd;
      vec3 t0s = (boxMin - ro) * invRd;
      vec3 t1s = (boxMax - ro) * invRd;
      vec3 tmin = min(t0s, t1s);
      vec3 tmax = max(t0s, t1s);
      float tEnter = max(max(tmin.x, tmin.y), tmin.z);
      float tExit  = min(min(tmax.x, tmax.y), tmax.z);
      return vec2(tEnter, tExit);
    }

    vec2 glassGrad(vec2 p, StageGeom g) {
      float eps = 0.0022;
      float hx = glassSurfaceHeight(p + vec2(eps, 0.0), g) -
                 glassSurfaceHeight(p - vec2(eps, 0.0), g);
      float hy = glassSurfaceHeight(p + vec2(0.0, eps), g) -
                 glassSurfaceHeight(p - vec2(0.0, eps), g);
      return vec2(hx, hy) / (2.0 * eps);
    }

    float evalCausticBand(vec2 g0, StageGeom g, float eta) {
      vec2 grad0 = glassGrad(g0, g);
      vec2 g1 = g0 + 0.65 * eta * grad0;
      vec2 grad1 = glassGrad(g1, g);
      vec2 gp = g0 + eta * grad1;

      float dPre = sdRoundRect2D(gp, g.slabHalf - vec2(0.006), 0.01);
      float preMask = smoothstep(0.018, -0.018, dPre);
      if (preMask <= 0.001) return 0.0;

      float e = 0.0028;
      float hc  = glassSurfaceHeight(gp, g);
      float hxp = glassSurfaceHeight(gp + vec2(e, 0.0), g);
      float hxm = glassSurfaceHeight(gp - vec2(e, 0.0), g);
      float hyp = glassSurfaceHeight(gp + vec2(0.0, e), g);
      float hym = glassSurfaceHeight(gp - vec2(0.0, e), g);
      float hpp = glassSurfaceHeight(gp + vec2(e, e), g);
      float hmm = glassSurfaceHeight(gp - vec2(e, e), g);
      float hpm = glassSurfaceHeight(gp + vec2(e, -e), g);
      float hmp = glassSurfaceHeight(gp + vec2(-e, e), g);

      float invE2 = 1.0 / (e * e);
      float hxx = (hxp - 2.0 * hc + hxm) * invE2;
      float hyy = (hyp - 2.0 * hc + hym) * invE2;
      float hxy = (hpp - hpm - hmp + hmm) * (0.25 * invE2);

      float j00 = 1.0 - eta * hxx;
      float j11 = 1.0 - eta * hyy;
      float j01 = -eta * hxy;
      float detJ = j00 * j11 - j01 * j01;

      float flux = 1.0 / sqrt(detJ * detJ + 0.19);
      return clamp(flux, 0.42, 2.55) * preMask;
    }

    vec3 shadeTravertineWall(vec2 wPos, StageGeom g, vec3 sunDir, bool throughGlass) {
      vec2 strataUV = vec2(wPos.x * 2.1, wPos.y * 13.0);
      float warp = fbmTravertine(wPos * 2.5 + vec2(0.0, 1.4));
      float vein = fbmTravertine(strataUV + vec2(warp * 1.4, warp * 0.42));
      float microGrain = (vnoise(wPos * 190.0) - 0.5) * 0.012;

      vec3 stoneWarm  = vec3(0.968, 0.952, 0.922);
      vec3 stoneVein  = vec3(0.928, 0.905, 0.866);
      vec3 stoneChalk = vec3(0.985, 0.976, 0.956);

      vec3 albedo = mix(stoneVein, stoneWarm, smoothstep(0.22, 0.78, vein));
      albedo = mix(albedo, stoneChalk, smoothstep(0.68, 0.92, vein) * 0.45);
      albedo += microGrain;

      vec2 rLocal = wPos - g.slabCenter;
      vec2 sun2D = normalize(sunDir.xy);
      float nicheSDF = sdRoundRect2D(rLocal, g.slabHalf * vec2(0.84, 0.86), 0.008);
      float nicheGrad = (sdRoundRect2D(rLocal + sun2D * 0.005, g.slabHalf * vec2(0.84, 0.86), 0.008) - nicheSDF) / 0.005;
      float nicheRim = exp(-pow(nicheSDF / 0.006, 2.0));
      float nicheInside = smoothstep(0.004, -0.004, nicheSDF);
      albedo *= mix(1.0, 0.978, nicheInside);
      albedo += vec3(0.032, 0.029, 0.022) * nicheRim * clamp(-nicheGrad, -1.0, 1.0);

      float rArc = abs(length(rLocal - g.lensOffset) - g.lensRad * 0.82);
      float arcLine = exp(-pow(rArc / 0.0025, 2.0)) * nicheInside;
      float axisLine = exp(-pow(abs(rLocal.x) / 0.0020, 2.0)) *
                       smoothstep(g.slabHalf.y * 0.80, g.slabHalf.y * 0.68, abs(rLocal.y)) *
                       nicheInside;
      float engravingVis = throughGlass ? 0.165 : 0.045;
      albedo = mix(albedo, vec3(0.56, 0.50, 0.43), clamp(arcLine + axisLine * 0.72, 0.0, 1.0) * engravingVis);

      float diagCoord = dot(wPos - g.slabCenter * 0.52, normalize(vec2(0.63, 0.78)));
      float beamShift = (sunDir.x + 0.44) * 0.55;
      float mainBeam = smoothstep(-0.66, -0.05, diagCoord + beamShift) *
                       smoothstep(0.78, 0.08, diagCoord + beamShift);
      float mullionDist = abs((diagCoord + beamShift) - 0.11);
      float mullionShadow = 1.0 - 0.135 * smoothstep(0.115, 0.018, mullionDist);

      float beamContrast = throughGlass ? 1.24 : 1.0;
      float directSun = mix(0.865, 1.055, mainBeam) * mullionShadow;
      directSun = mix(1.0, directSun, beamContrast);

      float skyGrad = smoothstep(-0.75, 0.65, wPos.y - wPos.x * 0.35);
      vec3 ambientTint = mix(vec3(0.962, 0.954, 0.943), vec3(1.014, 1.006, 0.990), skyGrad);

      vec3 color = albedo * ambientTint * directSun;

      vec2 sunProj = wPos + sunDir.xy * (g.slabZ / max(sunDir.z, 0.28));
      vec2 gLocal = sunProj - g.slabCenter;

      vec2 aoOffset = wPos - (g.slabCenter - sunDir.xy * 0.082);
      float dAO = sdRoundRect2D(aoOffset, g.slabHalf * 0.98, 0.016);
      float hoverAO = smoothstep(0.095, -0.025, dAO) * 0.048;

      float dFoot = sdRoundRect2D(gLocal, g.slabHalf, 0.012);
      float shadowMask = smoothstep(0.048, -0.024, dFoot);
      float rimShadow = exp(-pow(abs(dFoot + 0.008) / 0.022, 2.0)) * 0.072;

      float causticZone = smoothstep(0.078, 0.008, dFoot);
      if (causticZone > 0.001) {
        float etaScale = 0.175 * g.slabHalf.x * g.slabHalf.x;
        float oblique = clamp(0.76 / max(sunDir.z, 0.35), 0.85, 1.25);
        float etaR = etaScale * 0.90 * oblique;
        float etaG = etaScale * 1.00 * oblique;
        float etaB = etaScale * 1.11 * oblique;

        float cR = evalCausticBand(gLocal, g, etaR);
        float cG = evalCausticBand(gLocal, g, etaG);
        float cB = evalCausticBand(gLocal, g, etaB);
        vec3 causticRGB = vec3(cR, cG, cB);

        vec2 bevelShift = gLocal - sun2D * 0.024;
        float dBevelCaustic = abs(sdRoundRect2D(bevelShift, g.slabHalf + vec2(0.007), 0.016));
        float rimR = exp(-pow((dBevelCaustic - 0.0032) / 0.011, 2.0));
        float rimG = exp(-pow(dBevelCaustic / 0.012, 2.0));
        float rimB = exp(-pow((dBevelCaustic + 0.0032) / 0.011, 2.0));
        vec3 outerEdgeCaustic = vec3(rimR * 1.06, rimG * 1.01, rimB * 1.04) * 0.22;

        vec2 lensProj = gLocal - g.lensOffset - sun2D * 0.015;
        float rLensProj = length(lensProj);
        float lensHaloR = exp(-pow((rLensProj - g.lensRad * 0.80) / (0.045 * g.slabHalf.x), 2.0));
        float lensHaloB = exp(-pow((rLensProj - g.lensRad * 0.85) / (0.045 * g.slabHalf.x), 2.0));
        vec3 lensCausticArc = vec3(lensHaloR * 1.04, 0.5 * (lensHaloR + lensHaloB), lensHaloB * 1.05) * 0.14 * shadowMask;

        float glassShade = 1.0 - shadowMask * 0.088 - rimShadow - hoverAO;
        vec3 transmittedLight = mix(vec3(1.0), vec3(0.75) + causticRGB * 0.30, shadowMask);
        vec3 sunSpark = max(causticRGB - vec3(0.92), vec3(0.0)) * vec3(0.32, 0.295, 0.255);

        float selfSoften = throughGlass ? 0.65 : 1.0;
        color *= mix(1.0, glassShade, selfSoften);
        color *= mix(vec3(1.0), transmittedLight, 0.82 * selfSoften);
        color += (sunSpark * shadowMask + lensCausticArc + outerEdgeCaustic * causticZone) * directSun;
      } else {
        color *= (1.0 - hoverAO * (throughGlass ? 0.5 : 1.0));
      }

      vec2 bouncePos = g.slabCenter + g.lensOffset + sunDir.xy * 0.21;
      float dBounce = length(wPos - bouncePos);
      float bounceArc = exp(-pow((dBounce - g.lensRad * 0.65) / 0.058, 2.0)) *
                        smoothstep(0.32, 0.0, dBounce);
      color += vec3(0.042, 0.037, 0.029) * bounceArc * directSun;

      return color;
    }

    vec3 sampleGalleryEnv(vec3 R, vec3 sunDir) {
      float up = clamp(R.y * 0.5 + 0.5, 0.0, 1.0);
      vec3 roomBase = mix(vec3(0.88, 0.85, 0.81), vec3(1.04, 1.02, 0.99), up);

      float skylight = smoothstep(0.16, 0.72, dot(R, normalize(vec3(-0.36, 0.68, 0.64))));
      roomBase += vec3(0.38, 0.37, 0.34) * skylight;

      float mullionBand = exp(-pow((R.x + 0.42 * R.y - 0.30) / 0.13, 2.0));
      float grazingDark = smoothstep(0.18, 0.88, abs(R.x)) * (1.0 - skylight * 0.68);
      roomBase *= (1.0 - 0.30 * mullionBand - 0.13 * grazingDark);

      float sunDot = max(dot(R, sunDir), 0.0);
      float sunSpec = pow(sunDot, 150.0) * 1.75 + pow(sunDot, 24.0) * 0.26;
      roomBase += vec3(1.0, 0.98, 0.935) * sunSpec;

      return roomBase;
    }

    void main() {
      float minDim = min(u_res.x, u_res.y);
      vec2 p = (gl_FragCoord.xy - 0.5 * u_res) / minDim;

      StageGeom g = getStageGeom();

      float slowBreath = sin(u_time * 0.23) * 0.045;
      float slowLift   = cos(u_time * 0.17) * 0.032;

      vec2 ptrShift = u_pointer * 0.16;
      vec3 sunDir = normalize(vec3(
        -0.44 + slowBreath + ptrShift.x * 0.72 + u_harmonic * 0.18,
         0.48 + slowLift   + ptrShift.y * 0.52 - u_scroll * 0.16,
         0.76
      ));

      vec2 camParallax = u_pointer * 0.072 + vec2(u_harmonic * 0.032, -u_scroll * 0.05);
      vec3 ro = vec3(camParallax.x, camParallax.y, 2.25);
      vec3 rd = normalize(vec3(p - camParallax * 0.44, -2.25));

      float tWall = -ro.z / rd.z;
      vec2 wallPos = ro.xy + rd.xy * tWall;
      vec3 wallColor = shadeTravertineWall(wallPos, g, sunDir, false);

      vec3 boxPad = vec3(0.025, 0.025, 0.035);
      vec3 boxMin = vec3(g.slabCenter - g.slabHalf, g.slabZ - g.slabThick) - boxPad;
      vec3 boxMax = vec3(g.slabCenter + g.slabHalf, g.slabZ + g.slabThick) + boxPad;

      vec2 hitBounds = intersectBox(ro, rd, boxMin, boxMax);
      vec3 finalColor = wallColor;

      if (hitBounds.y > max(hitBounds.x, 0.0)) {
        float t = max(hitBounds.x, 0.0);
        float tMax = hitBounds.y;
        bool hit = false;

        for (int i = 0; i < 44; i++) {
          vec3 pos = ro + rd * t;
          float d = mapGlass(pos, g);
          if (d < 0.00026) {
            hit = true;
            break;
          }
          t += d;
          if (t > tMax) break;
        }

        if (hit) {
          vec3 hitPos = ro + rd * t;
          vec3 N = calcGlassNormal(hitPos, g);
          vec3 V = -rd;
          float NdotV = clamp(dot(N, V), 0.0, 1.0);

          float zFront = hitPos.z - (g.slabZ - g.slabThick);
          float internalDist = clamp(zFront / max(0.32, -rd.z), 0.0, g.slabThick * 3.4);
          float edgeSoft = smoothstep(0.003, 0.015, internalDist);

          const vec3 SPEC_WEIGHTS[6] = vec3[6](
            vec3(0.42, 0.04, 0.00),
            vec3(0.38, 0.22, 0.00),
            vec3(0.18, 0.34, 0.03),
            vec3(0.02, 0.30, 0.14),
            vec3(0.00, 0.09, 0.40),
            vec3(0.00, 0.01, 0.43)
          );

          vec2 localHit = (hitPos.xy - g.slabCenter) / g.slabHalf;
          vec3 Nback = normalize(vec3(localHit * 0.045, -1.0));

          vec3 refractedTotal = vec3(0.0);
          float totalRefractShift = 0.0;

          for (int i = 0; i < 6; i++) {
            float fi = float(i) - 2.5;
            float ior = 1.515 + fi * 0.026;

            vec3 rdIn = refract(rd, N, 1.0 / ior);
            if (length(rdIn) < 0.01) rdIn = reflect(rd, N);

            float tIn = max(0.008, (hitPos.z - (g.slabZ - g.slabThick)) / max(0.28, -rdIn.z));
            vec3 backPos = hitPos + rdIn * tIn;

            vec3 rdOut = refract(rdIn, -Nback, ior);
            if (length(rdOut) < 0.01) rdOut = rdIn;

            float tToWall = max(0.0, -backPos.z / min(-0.18, rdOut.z));
            vec2 sampleWallPos = backPos.xy + rdOut.xy * tToWall;

            vec3 wallSample = shadeTravertineWall(sampleWallPos, g, sunDir, true);
            refractedTotal += wallSample * SPEC_WEIGHTS[i];
            totalRefractShift += length(sampleWallPos - wallPos);
          }

          float pathFactor = clamp(internalDist / (g.slabThick * 2.0), 0.0, 2.2);
          float grazingThick = pow(1.0 - NdotV, 2.5);
          vec3 glassTint = exp(-vec3(0.105, 0.024, 0.040) * (pathFactor * 0.45 + grazingThick * 2.6));

          float internalContrast = 1.0 - 0.135 * pow(1.0 - NdotV, 1.85);
          vec3 transmitted = refractedTotal * glassTint * internalContrast;

          float F0 = 0.048;
          float fresnel = F0 + (1.0 - F0) * pow(1.0 - NdotV, 4.0);
          vec3 R = reflect(rd, N);
          vec3 envRefl = sampleGalleryEnv(R, sunDir);

          vec3 Hsun = normalize(sunDir + V);
          float NdotH = max(dot(N, Hsun), 0.0);
          float specSharp = pow(NdotH, 210.0) * 1.72;
          float specBroad = pow(NdotH, 26.0) * 0.21;

          vec3 fillDir = normalize(vec3(0.54, 0.62, 0.56));
          vec3 Hfill = normalize(fillDir + V);
          float specFill = pow(max(dot(N, Hfill), 0.0), 68.0) * 0.26;

          float rimDisperse = pow(1.0 - NdotV, 3.4) * smoothstep(0.014, 0.11, totalRefractShift / 6.0);
          vec3 subtlePrismGlint = vec3(1.05, 0.99, 0.94) * rimDisperse * 0.075;

          vec3 glassColor = mix(transmitted, envRefl, clamp(fresnel * 0.88 + 0.04, 0.0, 0.92));
          glassColor += vec3(1.0, 0.986, 0.95) * (specSharp + specBroad);
          glassColor += vec3(0.95, 0.982, 1.0) * specFill;
          glassColor += subtlePrismGlint;

          finalColor = mix(wallColor, glassColor, edgeSoft);
        }
      }

      // Smooth travertine dissolve at bottom 9% of hero into #F5F2EB monograph surface
      float vNorm = gl_FragCoord.y / max(u_res.y, 1.0);
      float bottomDissolve = smoothstep(0.0, 0.09, vNorm);
      vec3 stoneSurface = vec3(0.9608, 0.9490, 0.9216);

      vec3 over = max(finalColor - vec3(0.925), vec3(0.0));
      finalColor = min(finalColor, vec3(0.925)) + (over / (vec3(1.0) + over * 1.4)) * 0.115;
      finalColor = mix(stoneSurface, finalColor, bottomDissolve);

      float dither = (hash21(gl_FragCoord.xy + fract(u_time)) - 0.5) / 255.0;
      finalColor = clamp(finalColor + dither, 0.0, 1.0);

      fragColor = vec4(finalColor, 1.0);
    }
  `;

  function compileShader(gl, type, source) {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      gl.deleteShader(shader);
      return null;
    }
    return shader;
  }

  function initWebGL() {
    let gl = null;
    try {
      gl = canvas.getContext('webgl2', {
        alpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        preserveDrawingBuffer: false,
      });
    } catch {
      return false;
    }
    if (!gl) return false;

    const vert = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SRC);
    const frag = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SRC);
    if (!vert || !frag) {
      if (vert) gl.deleteShader(vert);
      if (frag) gl.deleteShader(frag);
      return false;
    }

    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(vert);
      gl.deleteShader(frag);
      return false;
    }
    gl.attachShader(program, vert);
    gl.attachShader(program, frag);
    gl.linkProgram(program);
    gl.deleteShader(vert);
    gl.deleteShader(frag);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      return false;
    }

    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.useProgram(program);

    glState.gl = gl;
    glState.program = program;
    glState.vao = vao;
    glState.uniforms = {
      res: gl.getUniformLocation(program, 'u_res'),
      time: gl.getUniformLocation(program, 'u_time'),
      pointer: gl.getUniformLocation(program, 'u_pointer'),
      harmonic: gl.getUniformLocation(program, 'u_harmonic'),
      scroll: gl.getUniformLocation(program, 'u_scroll'),
      ripple: gl.getUniformLocation(program, 'u_ripple'),
      rippleAmp: gl.getUniformLocation(program, 'u_rippleAmp'),
    };
    glState.ready = true;
    return true;
  }

  canvas.addEventListener('webglcontextlost', (event) => {
    event.preventDefault();
    glState.ready = false;
    root.classList.remove('has-webgl');
    stopLoop();
  });

  canvas.addEventListener('webglcontextrestored', () => {
    if (initWebGL()) {
      resizeCanvas();
      renderFrame(0);
      root.classList.add('has-webgl');
      syncLoopState();
    }
  });

  function resizeCanvas() {
    if (!glState.ready) return;
    const rect = canvas.getBoundingClientRect();
    const cssW = Math.max(1, Math.round(rect.width || window.innerWidth));
    const cssH = Math.max(1, Math.round(rect.height || window.innerHeight));
    const dpr = Math.min(window.devicePixelRatio || 1, state.dprCap);

    const targetW = Math.max(1, Math.round(cssW * dpr));
    const targetH = Math.max(1, Math.round(cssH * dpr));

    if (targetW !== glState.width || targetH !== glState.height) {
      canvas.width = targetW;
      canvas.height = targetH;
      glState.width = targetW;
      glState.height = targetH;
      glState.gl.viewport(0, 0, targetW, targetH);
    }
  }

  function renderFrame(dt) {
    if (!glState.ready) return;
    const gl = glState.gl;
    const u = glState.uniforms;

    if (dt > 0) {
      state.simTime += dt;
      const ease = 1.0 - Math.exp(-dt * 4.8);
      state.ptrX += (state.targetPtrX - state.ptrX) * ease;
      state.ptrY += (state.targetPtrY - state.ptrY) * ease;
      state.scroll += (state.targetScroll - state.scroll) * (1.0 - Math.exp(-dt * 7.5));
      state.harmonic += (state.targetHarmonic - state.harmonic) * (1.0 - Math.exp(-dt * 4.2));

      if (state.rippleAmp > 0.001) {
        state.rippleAge += dt;
        state.rippleAmp *= Math.exp(-dt * 0.95);
        if (state.rippleAge > 6.5) state.rippleAmp = 0.0;
      }
    }

    gl.useProgram(glState.program);
    gl.bindVertexArray(glState.vao);
    gl.uniform2f(u.res, glState.width, glState.height);
    gl.uniform1f(u.time, state.simTime);
    gl.uniform2f(u.pointer, state.ptrX, state.ptrY);
    gl.uniform1f(u.harmonic, state.harmonic);
    gl.uniform1f(u.scroll, state.scroll);
    gl.uniform3f(u.ripple, state.rippleX, state.rippleY, state.rippleAge);
    gl.uniform1f(u.rippleAmp, state.rippleAmp);

    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  function tick(now) {
    if (!state.isRunning) return;
    const rawDt = state.lastTime ? (now - state.lastTime) * 0.001 : 0.016;
    state.lastTime = now;

    if (rawDt > 0.045) state.crawlFrames += 1;
    else if (state.crawlFrames > 0) state.crawlFrames -= 1;

    if (rawDt > 0.028) {
      state.slowFrames += 1;
      if (state.slowFrames > 14) {
        state.slowFrames = 0;
        const effective = Math.min(window.devicePixelRatio || 1, state.dprCap);
        if (effective > 1.25) {
          state.dprCap = Math.max(1.25, effective - 0.25);
          resizeCanvas();
        } else if (state.crawlFrames > 20) {
          stopLoop();
          glState.ready = false;
          root.classList.remove('has-webgl');
          return;
        }
      }
    } else if (state.slowFrames > 0) {
      state.slowFrames -= 1;
    }

    const dt = Math.min(rawDt, 0.05);
    renderFrame(dt);
    state.rafId = window.requestAnimationFrame(tick);
  }

  function startLoop() {
    if (state.isRunning || !glState.ready) return;
    state.isRunning = true;
    state.lastTime = 0;
    state.rafId = window.requestAnimationFrame(tick);
  }

  function stopLoop() {
    state.isRunning = false;
    if (state.rafId) {
      window.cancelAnimationFrame(state.rafId);
      state.rafId = 0;
    }
  }

  function syncLoopState() {
    if (!glState.ready) return;
    if (isMotionActive()) {
      startLoop();
    } else {
      stopLoop();
      if (state.heroVisible) renderFrame(0);
    }
  }

  document.addEventListener('visibilitychange', syncLoopState);

  let resizeTimer = 0;
  window.addEventListener(
    'resize',
    () => {
      if (resizeTimer) window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        resizeCanvas();
        if (shouldRenderSingleFrame()) renderFrame(0);
      }, 40);
    },
    { passive: true }
  );

  if (initWebGL()) {
    if (Math.min(window.innerWidth, window.innerHeight) < 520) {
      state.dprCap = 1.75;
    }
    resizeCanvas();
    renderFrame(0);
    root.classList.add('has-webgl');
    syncLoopState();
  }
})();
