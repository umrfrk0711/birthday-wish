(() => {
  'use strict';

  const DATA = window.PORTRAIT_DATA;
  if (!DATA || !DATA.cells) {
    console.error('Portrait data missing.');
    return;
  }

  // =========================================================================
  // PERSONALIZATION CONFIG (also supports ?name=...&msg=... URL parameters)
  // =========================================================================
  const params = new URLSearchParams(window.location.search);
  const BIRTHDAY_CONFIG = {
    name: (params.get('name') || '').trim(),
    kickerWithName: 'HAPPY BIRTHDAY',
    kickerDefault: 'WISHING YOU A VERY',
    headlineDefault: 'Happy Birthday',
    loveLine: (params.get('love') || 'LOVE YOU AMMU').trim(),
    subtitle: (params.get('msg') || 'May your smile keep lighting up every room').trim(),
  };

  // DOM overlays
  const introWishEl   = document.getElementById('intro-wish');
  const settledWishEl = document.getElementById('settled-wish');
  const wishKickerEl  = document.getElementById('wish-kicker');
  const wishNameEl    = document.getElementById('wish-name');
  const wishLoveEl    = document.getElementById('wish-love');
  const wishSubEl     = document.getElementById('wish-subtitle');
  const controlsEl    = document.getElementById('controls');
  const btnReplay     = document.getElementById('btn-replay');
  const btnBurst      = document.getElementById('btn-burst');
  const btnMusic      = document.getElementById('btn-music');

  if (wishKickerEl && wishNameEl && wishSubEl) {
    if (BIRTHDAY_CONFIG.name) {
      wishKickerEl.textContent = BIRTHDAY_CONFIG.kickerWithName;
      wishNameEl.textContent   = BIRTHDAY_CONFIG.name;
    } else {
      wishKickerEl.textContent = BIRTHDAY_CONFIG.kickerDefault;
      wishNameEl.textContent   = BIRTHDAY_CONFIG.headlineDefault;
    }
    if (wishLoveEl) {
      wishLoveEl.textContent = BIRTHDAY_CONFIG.loveLine;
    }
    wishSubEl.textContent = BIRTHDAY_CONFIG.subtitle;
  }

  // Region identifiers matching portrait-data.js
  const R_HAIR  = 1;
  const R_FACE  = 2;
  const R_EYE_L = 3;
  const R_EYE_R = 4;
  const R_BINDI = 5;
  const R_HAND  = 6;
  const R_BODY  = 7;

  const COLS = DATA.cols;
  const ROWS = DATA.rows;
  const SRC_W = DATA.srcW;
  const SRC_H = DATA.srcH;
  const CELL_W = SRC_W / COLS;
  const CELL_H = SRC_H / ROWS;
  const RAMP = DATA.ramp;
  const RAMP_LEN = RAMP.length;
  const LID_SKIN_RAMP = [4, 6, 7, 8, 9, 12, 13, 14, 15];
  const MORPH_GLYPHS = ['.', ':', '*', '+', '~', '?', '#', '%'];
  const WISH_GLYPHS  = ['\u2665', '*', '+', '\u2726', '.', ':'];

  const FACE_CX = DATA.faceCenter[0] * SRC_W;
  const FACE_CY = DATA.faceCenter[1] * SRC_H;
  const EYE_MID_X = ((DATA.eyes.left.cx + DATA.eyes.right.cx) * 0.5) * SRC_W;
  const EYE_MID_Y = ((DATA.eyes.left.cy + DATA.eyes.right.cy) * 0.5) * SRC_H;

  // =========================================================================
  // 3-ACT BIRTHDAY TIMELINE (seconds)
  // =========================================================================
  const HEART_BUILD_END = 1.15; // 0.0–1.15s: ASCII heart coalesces
  const ACT1_END        = 3.80; // 1.15–3.80s: Glowing pulsing heart + "Happy Birthday"
  const ACT2_END        = 7.80; // 3.80–7.80s: Heart blooms open -> swirl morph into portrait
  const REVEAL_END      = 8.70; // 7.80–8.70s: Portrait settles, breathes, first blink
  const ZOOM_END        = 11.60; // 8.70–11.60s: Smooth cinematic zoom toward face

  // Canvas setup
  const canvas = document.getElementById('wallpaper');
  const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });

  const glowCanvas = document.createElement('canvas');
  const glowCtx = glowCanvas.getContext('2d', { alpha: true });

  // Pure white / monochrome palette (heart, morph, sparkles & portrait)
  const BUCKETS = 16;
  const PALETTE = new Array(BUCKETS);
  const ROSE_PALETTE = new Array(BUCKETS);
  const BLUSH_PALETTE = new Array(BUCKETS);
  for (let i = 0; i < BUCKETS; i++) {
    const t = i / (BUCKETS - 1);
    const v = Math.round(32 + t * 223);
    const col = `rgb(${v},${v},${v})`;
    PALETTE[i] = col;
    ROSE_PALETTE[i] = col;
    BLUSH_PALETTE[i] = col;
  }

  function hash01(n) {
    const s = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
    return s - Math.floor(s);
  }

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function smoothstep(edge0, edge1, x) {
    const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
  }

  function smootherstep(edge0, edge1, x) {
    const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * t * (t * (t * 6 - 15) + 10);
  }

  // =========================================================================
  // CELL STORAGE & SUBJECT BOUNDING BOX
  // =========================================================================
  const rawCells = DATA.cells;
  const N = rawCells.length;

  const baseX       = new Float32Array(N);
  const baseY       = new Float32Array(N);
  const baseIdx     = new Uint8Array(N);
  const baseLum     = new Uint8Array(N);
  const regionArr   = new Uint8Array(N);
  const hairWeight  = new Float32Array(N);
  const hairStrand  = new Uint8Array(N);
  const hairZone    = new Uint8Array(N);
  const eyeU        = new Float32Array(N);
  const eyeV        = new Float32Array(N);
  const isHairEdge  = new Uint8Array(N);

  const seedA       = new Float32Array(N);
  const seedB       = new Float32Array(N);
  const seedC       = new Float32Array(N);

  // Act 1 & Act 2 Heart -> Portrait Morph attributes
  const heartNormX  = new Float32Array(N); // Normalized [-1..1] around heart center
  const heartNormY  = new Float32Array(N);
  const heartIdx    = new Uint8Array(N);
  const heartLum    = new Uint8Array(N);
  const heartEdge   = new Uint8Array(N);   // 1 = glowing heart rim
  const heartSpawn  = new Float32Array(N);
  const morphStart  = new Float32Array(N);
  const morphEnd    = new Float32Array(N);
  const swirlSign   = new Float32Array(N);
  const swirlAmp    = new Float32Array(N);

  // Interactive cursor spring-damper state per cell
  const curOffX     = new Float32Array(N);
  const curOffY     = new Float32Array(N);
  const curVelX     = new Float32Array(N);
  const curVelY     = new Float32Array(N);

  const hairEdgeIndices = [];

  let subjMinX = SRC_W, subjMaxX = 0, subjMinY = SRC_H, subjMaxY = 0;

  for (let i = 0; i < N; i++) {
    const cell = rawCells[i];
    const col = cell[0];
    const row = cell[1];
    const idx = cell[2];
    const lum = cell[3];
    const reg = cell[4];
    const hw  = cell[5] / 100;
    const hs  = cell[6];
    const hz  = cell[7];
    const uOrEdge = cell[8];
    const vInt    = cell[9];

    const bx = (col + 0.5) * CELL_W;
    const by = (row + 0.5) * CELL_H;
    baseX[i]      = bx;
    baseY[i]      = by;
    baseIdx[i]    = idx;
    baseLum[i]    = lum;
    regionArr[i]  = reg;
    hairWeight[i] = hw;
    hairStrand[i] = hs;
    hairZone[i]   = hz;

    if (bx < subjMinX) subjMinX = bx;
    if (bx > subjMaxX) subjMaxX = bx;
    if (by < subjMinY) subjMinY = by;
    if (by > subjMaxY) subjMaxY = by;

    if (reg === R_EYE_L || reg === R_EYE_R) {
      eyeU[i] = uOrEdge / 100;
      eyeV[i] = vInt / 100;
    } else if (reg === R_HAIR && uOrEdge === 1) {
      isHairEdge[i] = 1;
      hairEdgeIndices.push(i);
    }

    const r1 = hash01(i * 1.13 + row * 7.3 + col * 3.1);
    const r2 = hash01(i * 2.71 + col * 11.9 + row * 1.7);
    const r3 = hash01(i * 4.37 + row * 5.9 + col * 13.3);
    seedA[i] = r1;
    seedB[i] = r2;
    seedC[i] = r3;

    // Parametric Heart Distribution:
    // ~24% of cells form a crisp glowing outline; ~76% fill the 3D-shaded interior
    const theta = r1 * Math.PI * 2;
    const isRim = r2 < 0.24;
    const rad = isRim ? (0.96 + (r3 - 0.5) * 0.08) : (0.14 + Math.sqrt(r3) * 0.82);
    const sinT = Math.sin(theta);
    const hx = (16 * sinT * sinT * sinT) / 16.5;
    const hy = -(13 * Math.cos(theta) - 5 * Math.cos(2 * theta) - 2 * Math.cos(3 * theta) - Math.cos(4 * theta) + 2.2) / 16.5;

    heartNormX[i] = hx * rad;
    heartNormY[i] = hy * rad;
    heartEdge[i]  = isRim ? 1 : 0;

    // Inner shading: bright rim + upper-left highlight, softer core
    if (isRim) {
      heartLum[i] = Math.round(195 + r3 * 60);
      heartIdx[i] = 12 + Math.floor(r3 * 5); // #%@0
    } else {
      const sheen = clamp(0.55 + (1 - rad) * 0.25 - hx * 0.14 - hy * 0.16, 0.25, 1.0);
      heartLum[i] = Math.round(72 + sheen * 140);
      heartIdx[i] = clamp(Math.round(3 + sheen * 10), 2, RAMP_LEN - 1);
    }

    // Heart materializes quickly from top/center outward across 0.0..1.15s
    heartSpawn[i] = 0.04 + r2 * 0.55 + rad * 0.28;

    // Act 2 morph timing: center cells burst slightly earlier, rim trails gracefully
    const rowFrac = row / (ROWS - 1);
    const mStart = ACT1_END + (1 - rad) * 0.42 + rowFrac * 0.55 + (r1 - 0.5) * 0.22;
    const mDur   = 1.85 + r2 * 1.15;
    morphStart[i] = clamp(mStart, ACT1_END, ACT2_END - 1.4);
    morphEnd[i]   = clamp(morphStart[i] + mDur, morphStart[i] + 0.9, ACT2_END - 0.05);

    swirlSign[i] = (hx >= 0 ? 1 : -1) * (r3 > 0.25 ? 1 : -1);
    swirlAmp[i]  = 0.28 + r2 * 0.48;
  }

  const SUBJ_W = Math.max(120, subjMaxX - subjMinX);
  const SUBJ_H = Math.max(120, subjMaxY - subjMinY);
  const SUBJ_MID_X = (subjMinX + subjMaxX) * 0.5;

  // Pre-allocated bucket draw buffers (Silver, Rose, Blush) — zero per-frame GC
  const bucketChar   = Array.from({ length: BUCKETS }, () => new Uint8Array(N));
  const bucketX      = Array.from({ length: BUCKETS }, () => new Float32Array(N));
  const bucketY      = Array.from({ length: BUCKETS }, () => new Float32Array(N));
  const bucketCnt    = new Int32Array(BUCKETS);

  const roseChar     = Array.from({ length: BUCKETS }, () => new Uint8Array(N));
  const roseX        = Array.from({ length: BUCKETS }, () => new Float32Array(N));
  const roseY        = Array.from({ length: BUCKETS }, () => new Float32Array(N));
  const roseCnt      = new Int32Array(BUCKETS);

  const blushChar    = Array.from({ length: BUCKETS }, () => new Uint8Array(N));
  const blushX       = Array.from({ length: BUCKETS }, () => new Float32Array(N));
  const blushY       = Array.from({ length: BUCKETS }, () => new Float32Array(N));
  const blushCnt     = new Int32Array(BUCKETS);

  // Glow pass buffer
  const glowChar  = new Uint8Array(N);
  const glowX     = new Float32Array(N);
  const glowY     = new Float32Array(N);
  const glowAlpha = new Float32Array(N);
  const glowRose  = new Uint8Array(N);
  let glowCnt = 0;

  // =========================================================================
  // 1. RESPONSIVE VIEWPORT & CAMERA (Mobile Aspect Ratio + Widescreen Desktop)
  // =========================================================================
  let vw = window.innerWidth;
  let vh = window.innerHeight;
  let dpr = Math.min(window.devicePixelRatio || 1, 2);

  const camera = {
    scale: 1,
    offsetX: 0,
    offsetY: 0,
    baseScale: 1,
    targetScale: 1,
    baseOffsetX: 0,
    baseOffsetY: 0,
    pivotX: 0,
    pivotY: 0,
    anchorSX: 0,
    anchorSY: 0,
    zoomProgress: 0,
    isMobilePortrait: false,

    resize() {
      vw = window.innerWidth;
      vh = window.innerHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 2);

      canvas.width = Math.round(vw * dpr);
      canvas.height = Math.round(vh * dpr);
      canvas.style.width = vw + 'px';
      canvas.style.height = vh + 'px';

      glowCanvas.width = Math.max(1, Math.round(vw * 0.28));
      glowCanvas.height = Math.max(1, Math.round(vh * 0.28));

      const aspect = vw / Math.max(1, vh);
      this.isMobilePortrait = aspect < 1.05;

      let finalOX;
      let finalOY;

      if (aspect >= 1.25) {
        // Desktop: final zoomed portrait fills right half completely without cropping
        this.targetScale = Math.min((vw * 0.54) / SUBJ_W, (vh * 0.94) / SUBJ_H);
        finalOX = vw * 0.97 - subjMaxX * this.targetScale;
        finalOY = vh * 0.98 - subjMaxY * this.targetScale;
      } else if (this.isMobilePortrait) {
        // Mobile Portrait: final zoomed portrait fills lower ~70% & ~94% width without cropping
        this.targetScale = Math.min((vw * 0.94) / SUBJ_W, (vh * 0.70) / SUBJ_H);
        finalOX = vw * 0.5 - SUBJ_MID_X * this.targetScale;
        finalOY = vh * 0.94 - subjMaxY * this.targetScale;
      } else {
        // Square / narrow tablet
        this.targetScale = Math.min((vw * 0.90) / SUBJ_W, (vh * 0.78) / SUBJ_H);
        finalOX = vw * 0.56 - SUBJ_MID_X * this.targetScale;
        finalOY = vh * 0.95 - subjMaxY * this.targetScale;
      }

      // Start smaller (68% of final size) and zoom straight forward to fill screen uncropped
      this.baseScale = this.targetScale * 0.68;
      this.pivotX = SUBJ_MID_X;
      this.pivotY = (subjMinY + subjMaxY) * 0.5;
      this.anchorSX = finalOX + this.pivotX * this.targetScale;
      this.anchorSY = finalOY + this.pivotY * this.targetScale;
      this.baseOffsetX = this.anchorSX - this.pivotX * this.baseScale;
      this.baseOffsetY = this.anchorSY - this.pivotY * this.baseScale;
    },

    update(elapsed) {
      const zp = smootherstep(REVEAL_END, ZOOM_END, elapsed);
      this.zoomProgress = zp;

      const postZoom = smoothstep(ZOOM_END, ZOOM_END + 2.5, elapsed);
      const breathZoom = postZoom * (Math.sin((elapsed - ZOOM_END) * 0.34) * 0.018);
      const breathPanX = postZoom * (Math.sin((elapsed - ZOOM_END) * 0.23) * 3.5);
      const breathPanY = postZoom * (Math.cos((elapsed - ZOOM_END) * 0.29) * 2.2);

      // Straight optical zoom in-place from small baseScale -> full uncropped targetScale
      const curScale = this.baseScale * Math.pow(this.targetScale / this.baseScale, zp);
      const finalScale = curScale * (1 + breathZoom);

      this.scale = finalScale;
      this.offsetX = this.anchorSX - (this.pivotX + breathPanX) * finalScale;
      this.offsetY = this.anchorSY - (this.pivotY + breathPanY) * finalScale;
    },

    screenToPortraitX(sx) {
      return (sx - this.offsetX) / this.scale;
    },

    screenToPortraitY(sy) {
      return (sy - this.offsetY) / this.scale;
    }
  };

  // =========================================================================
  // 2. HEART FIREFLIES & AMBIENT CONSTELLATION SPARKLES + TAP WISH PARTICLES
  // =========================================================================
  const HEART_SPARKLES = 44;
  const heartSparkles = Array.from({ length: HEART_SPARKLES }, (_, k) => ({
    angle: hash01(k * 7.1) * Math.PI * 2,
    speed: (0.28 + hash01(k * 3.7) * 0.42) * (k % 2 === 0 ? 1 : -1),
    orbitR: 1.08 + hash01(k * 11.3) * 0.48,
    bobFreq: 1.5 + hash01(k * 5.3) * 2.0,
    phase: hash01(k * 13.9) * Math.PI * 2,
    glyph: MORPH_GLYPHS[2 + Math.floor(hash01(k * 17.1) * 4)],
    lum: 130 + Math.floor(hash01(k * 19.3) * 115),
  }));

  const AMBIENT_STARS = 42;
  const ambientStars = Array.from({ length: AMBIENT_STARS }, (_, k) => ({
    nx: hash01(k * 8.3 + 1.1),
    ny: hash01(k * 4.9 + 2.7),
    twinkleFreq: 1.2 + hash01(k * 6.1) * 2.4,
    phase: hash01(k * 14.3) * Math.PI * 2,
    driftSpeed: 6 + hash01(k * 2.9) * 10,
    glyphIdx: 1 + Math.floor(hash01(k * 9.7) * 4),
    isRose: hash01(k * 21.1) > 0.65,
  }));

  // Interactive rising heart-sparkles spawned on tap/click or "Wish" button
  const MAX_WISH_SPARKS = 90;
  const wishSparks = [];
  function spawnWishBurst(screenX, screenY, count) {
    for (let k = 0; k < count; k++) {
      if (wishSparks.length >= MAX_WISH_SPARKS) wishSparks.shift();
      const ang = -Math.PI * 0.5 + (Math.random() - 0.5) * 1.9;
      const spd = 45 + Math.random() * 115;
      wishSparks.push({
        x: screenX + (Math.random() - 0.5) * 22,
        y: screenY + (Math.random() - 0.5) * 18,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 20,
        swayFreq: 2.2 + Math.random() * 2.5,
        phase: Math.random() * Math.PI * 2,
        age: 0,
        life: 1.4 + Math.random() * 1.1,
        glyph: WISH_GLYPHS[Math.floor(Math.random() * WISH_GLYPHS.length)],
        isHeart: Math.random() < 0.42,
      });
    }
  }

  // =========================================================================
  // 3. FLOWING HAIR + STRAY DRIFT PARTICLES (Gentle for Tied-Back Hair)
  // =========================================================================
  const STRAY_COUNT = 18;
  const strayParticles = [];
  if (hairEdgeIndices.length > 0) {
    for (let k = 0; k < STRAY_COUNT; k++) {
      const homeIdx = hairEdgeIndices[Math.floor(hash01(k * 11.7 + 3.1) * hairEdgeIndices.length)];
      strayParticles.push({
        homeIdx,
        phase: hash01(k * 6.3 + 1.9) * 14.0,
        period: 5.2 + hash01(k * 8.9) * 4.4,
        driftX: (baseX[homeIdx] < FACE_CX ? -1 : 1) * (8 + hash01(k * 4.7) * 16),
        driftY: -6 + hash01(k * 15.1) * 18,
        curlFreq: 1.4 + hash01(k * 3.9) * 1.5,
        glyphIdx: 1 + Math.floor(hash01(k * 19.3) * 5),
      });
    }
  }

  function computeWindState(t) {
    const gust = 0.72
      + 0.28 * Math.sin(t * 0.41)
      + 0.18 * Math.sin(t * 0.73 + 1.4)
      + 0.12 * Math.cos(t * 0.19 - 0.8);
    const crossDraft = Math.sin(t * 0.33 + 0.6) * 0.55 + Math.cos(t * 0.58) * 0.3;
    return { gust, crossDraft };
  }

  // =========================================================================
  // 4. REALISTIC ASCII EYES (BLINKING + GAZE TRACKING)
  // =========================================================================
  const eyeSystem = {
    blink: 0,
    blinkState: 'idle',
    blinkTimer: 0,
    nextBlinkIn: 8.35, // First natural blink shortly after portrait settles!
    doubleBlinkPending: false,
    forcedBlink: null,

    gazeX: 0,
    gazeY: 0,
    targetGazeX: 0,
    targetGazeY: 0,
    idleSaccadeTimer: 2.2,
    idleTargetX: 0,
    idleTargetY: 0,
    shimmerPulse: 0,

    update(dt, elapsed, cursor) {
      if (this.forcedBlink !== null) {
        this.blink = this.forcedBlink;
      } else if (elapsed > ACT2_END - 0.2) {
        if (this.blinkState === 'idle') {
          this.nextBlinkIn -= dt;
          if (this.nextBlinkIn <= 0) {
            this.blinkState = 'closing';
            this.blinkTimer = 0;
          }
        } else if (this.blinkState === 'closing') {
          const closeDur = 0.078;
          this.blinkTimer += dt;
          const p = clamp(this.blinkTimer / closeDur, 0, 1);
          this.blink = p * p * (2.2 - 1.2 * p);
          if (p >= 1) {
            this.blink = 1;
            this.blinkState = 'hold';
            this.blinkTimer = 0;
          }
        } else if (this.blinkState === 'hold') {
          const holdDur = 0.036;
          this.blinkTimer += dt;
          this.blink = 1;
          if (this.blinkTimer >= holdDur) {
            this.blinkState = 'opening';
            this.blinkTimer = 0;
          }
        } else if (this.blinkState === 'opening') {
          const openDur = 0.145;
          this.blinkTimer += dt;
          const p = clamp(this.blinkTimer / openDur, 0, 1);
          const inv = 1 - p;
          this.blink = inv * inv * inv;
          if (p >= 1) {
            this.blink = 0;
            this.blinkState = 'idle';
            if (this.doubleBlinkPending) {
              this.doubleBlinkPending = false;
              this.nextBlinkIn = 0.19 + Math.random() * 0.11;
            } else {
              this.nextBlinkIn = 2.7 + Math.random() * 3.7;
              this.doubleBlinkPending = Math.random() < 0.17;
            }
          }
        }
      }

      this.idleSaccadeTimer -= dt;
      if (this.idleSaccadeTimer <= 0) {
        this.idleSaccadeTimer = 2.2 + Math.random() * 3.6;
        this.idleTargetX = (Math.random() - 0.5) * 0.14;
        this.idleTargetY = (Math.random() - 0.5) * 0.08;
      }

      const cursorActiveWeight = cursor.active ? clamp(1 - cursor.idleTime / 4.5, 0, 1) : 0;
      if (cursorActiveWeight > 0.02 && elapsed > ACT2_END - 0.5) {
        const dx = cursor.px - EYE_MID_X;
        const dy = cursor.py - EYE_MID_Y;
        const cx = Math.atan(dx / 155) * (2 / Math.PI) * 0.27;
        const cy = Math.atan(dy / 135) * (2 / Math.PI) * 0.17;
        this.targetGazeX = cx * cursorActiveWeight + this.idleTargetX * (1 - cursorActiveWeight);
        this.targetGazeY = cy * cursorActiveWeight + this.idleTargetY * (1 - cursorActiveWeight);
      } else {
        this.targetGazeX = this.idleTargetX;
        this.targetGazeY = this.idleTargetY;
      }

      const lerpRate = 1 - Math.exp(-dt * 5.8);
      this.gazeX += (this.targetGazeX - this.gazeX) * lerpRate;
      this.gazeY += (this.targetGazeY - this.gazeY) * lerpRate;
      this.shimmerPulse = 0.5 + 0.5 * Math.sin(elapsed * 2.15) * Math.cos(elapsed * 0.87 + 0.5);
    },

    evaluateEyeCell(i, origLum) {
      const u = eyeU[i];
      const v = eyeV[i];
      const b = this.blink;

      const lidTop = -1.06 + b * 1.76;
      const lidBot =  1.06 - b * 0.18;

      const dome = Math.cos(u * 1.25) * 34 + Math.sin((v + 0.55) * 1.25) * 24;
      const creaseShadow = smoothstep(-0.35, -1.0, v) * 36;
      const microTex = (seedA[i] - 0.5) * 14;
      const lidSkinLum = clamp(154 + dome - creaseShadow + microTex, 68, 212);

      if (v < lidTop - 0.19) {
        return { lum: lidSkinLum, shimmer: 0, isLidSkin: true };
      }

      if (b > 0.05 && v <= lidTop + 0.18) {
        const edgeDist = Math.abs(v - lidTop) / 0.185;
        const lashLum = 8 + edgeDist * edgeDist * 42;
        return { lum: lashLum, shimmer: 0, isLidSkin: false };
      }

      if (b > 0.18 && v > lidBot) {
        return { lum: clamp(lidSkinLum * 0.90, 58, 185), shimmer: 0, isLidSkin: true };
      }

      let lum = origLum;
      const gx = this.gazeX;
      const gy = this.gazeY;

      const restU = -0.05;
      const restV = -0.04;
      const irisRU = 0.42;
      const irisRV = 0.66;

      const dRest = Math.hypot((u - restU) / irisRU, (v - restV) / irisRV);
      const dNew  = Math.hypot((u - (restU + gx)) / irisRU, (v - (restV + gy)) / irisRV);

      const mRest = 1 - smoothstep(0.55, 1.15, dRest);
      const mNew  = 1 - smoothstep(0.55, 1.15, dNew);

      const deltaIris = mNew - mRest;
      lum -= deltaIris * 128;

      if (deltaIris < -0.08) {
        lum = Math.max(lum, 138 + (-deltaIris) * 58);
      }

      const catchU = restU + gx + 0.18;
      const catchV = restV + gy - 0.22;
      const dCatch = Math.hypot((u - catchU) / 0.25, (v - catchV) / 0.36);
      const catchAmt = (1 - smoothstep(0.0, 1.0, dCatch)) * (1 - b);

      const shimmerStrength = catchAmt * (0.72 + 0.28 * this.shimmerPulse);
      lum += catchAmt * (64 + 28 * this.shimmerPulse);

      if (b > 0.05) {
        const shadowNearLid = 1 - smoothstep(0.18, 0.56, v - lidTop);
        lum *= (1 - shadowNearLid * 0.35 * b);
      }

      return { lum: clamp(lum, 0, 255), shimmer: shimmerStrength, isLidSkin: false };
    }
  };

  // =========================================================================
  // 5. INTERACTIVE CURSOR / TOUCH + RIPPLE WAVES
  // =========================================================================
  const MAX_RIPPLES = 8;
  const ripples = [];

  const cursor = {
    sx: -9999,
    sy: -9999,
    px: -9999,
    py: -9999,
    prevPx: -9999,
    prevPy: -9999,
    vx: 0,
    vy: 0,
    speed: 0,
    active: false,
    idleTime: 10,
    rippleCooldown: 0,

    onMove(clientX, clientY) {
      this.sx = clientX;
      this.sy = clientY;
      this.active = true;
      this.idleTime = 0;
    },

    onLeave() {
      this.active = false;
      this.vx = 0;
      this.vy = 0;
      this.speed = 0;
    },

    update(dt) {
      this.idleTime += dt;
      this.rippleCooldown = Math.max(0, this.rippleCooldown - dt);

      if (this.active) {
        const newPx = camera.screenToPortraitX(this.sx);
        const newPy = camera.screenToPortraitY(this.sy);
        if (this.prevPx < -5000) {
          this.prevPx = newPx;
          this.prevPy = newPy;
        }
        const rawVx = (newPx - this.prevPx) / Math.max(dt, 0.008);
        const rawVy = (newPy - this.prevPy) / Math.max(dt, 0.008);
        const damp = 1 - Math.exp(-dt * 12);
        this.vx += (clamp(rawVx, -900, 900) - this.vx) * damp;
        this.vy += (clamp(rawVy, -900, 900) - this.vy) * damp;
        this.speed = Math.hypot(this.vx, this.vy);
        this.px = newPx;
        this.py = newPy;
        this.prevPx = newPx;
        this.prevPy = newPy;

        if (this.speed > 55 && this.rippleCooldown <= 0) {
          if (ripples.length >= MAX_RIPPLES) ripples.shift();
          ripples.push({
            x: newPx,
            y: newPy,
            radius: 10,
            maxRadius: 95 + Math.min(85, this.speed * 0.14),
            strength: Math.min(1.0, 0.35 + this.speed / 480),
            age: 0,
            life: 0.95,
          });
          this.rippleCooldown = 0.11;
        }
      } else {
        const decay = Math.exp(-dt * 7);
        this.vx *= decay;
        this.vy *= decay;
        this.speed *= decay;
        this.prevPx = -9999;
        this.prevPy = -9999;
      }

      for (let r = ripples.length - 1; r >= 0; r--) {
        const rp = ripples[r];
        rp.age += dt;
        const p = rp.age / rp.life;
        if (p >= 1) {
          ripples.splice(r, 1);
        } else {
          rp.radius = 10 + (rp.maxRadius - 10) * (1 - (1 - p) * (1 - p));
        }
      }
    }
  };

  window.addEventListener('pointermove', (e) => cursor.onMove(e.clientX, e.clientY), { passive: true });
  window.addEventListener('pointerdown', (e) => {
    if (e.target && e.target.closest && e.target.closest('.controls')) return;
    cursor.onMove(e.clientX, e.clientY);
    if (ripples.length >= MAX_RIPPLES) ripples.shift();
    ripples.push({
      x: camera.screenToPortraitX(e.clientX),
      y: camera.screenToPortraitY(e.clientY),
      radius: 8,
      maxRadius: 155,
      strength: 1.0,
      age: 0,
      life: 1.1,
    });
    spawnWishBurst(e.clientX, e.clientY, 8);
  }, { passive: true });
  window.addEventListener('pointerup', (e) => {
    if (e.pointerType === 'touch') cursor.onLeave();
  }, { passive: true });
  window.addEventListener('pointercancel', () => cursor.onLeave(), { passive: true });
  window.addEventListener('pointerleave', () => cursor.onLeave(), { passive: true });
  window.addEventListener('blur', () => cursor.onLeave(), { passive: true });

  // =========================================================================
  // 6. WEB AUDIO MUSIC BOX ("Happy Birthday" — Zero External Assets)
  // =========================================================================
  const musicBox = {
    ctx: null,
    playing: false,
    timerId: null,
    step: 0,
    // Notes in Hz (F major, gentle music-box register) + durations in beats
    melody: [
      [261.63, 0.75], [261.63, 0.25], [293.66, 1.0], [261.63, 1.0], [349.23, 1.0], [329.63, 2.0],
      [261.63, 0.75], [261.63, 0.25], [293.66, 1.0], [261.63, 1.0], [392.00, 1.0], [349.23, 2.0],
      [261.63, 0.75], [261.63, 0.25], [523.25, 1.0], [440.00, 1.0], [349.23, 1.0], [329.63, 1.0], [293.66, 2.0],
      [466.16, 0.75], [466.16, 0.25], [440.00, 1.0], [349.23, 1.0], [392.00, 1.0], [349.23, 2.5],
    ],

    playNote(freq, durSec) {
      if (!this.ctx || !this.playing) return;
      const now = this.ctx.currentTime;
      const osc1 = this.ctx.createOscillator();
      const osc2 = this.ctx.createOscillator();
      const gain = this.ctx.createGain();

      osc1.type = 'sine';
      osc1.frequency.setValueAtTime(freq, now);
      osc2.type = 'triangle';
      osc2.frequency.setValueAtTime(freq * 2, now);

      const g2 = this.ctx.createGain();
      g2.gain.setValueAtTime(0.18, now);
      osc2.connect(g2);
      g2.connect(gain);
      osc1.connect(gain);

      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.09, now + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + Math.max(0.45, durSec * 1.15));

      gain.connect(this.ctx.destination);
      osc1.start(now);
      osc2.start(now);
      osc1.stop(now + Math.max(0.5, durSec * 1.2));
      osc2.stop(now + Math.max(0.5, durSec * 1.2));
    },

    scheduleNext() {
      if (!this.playing) return;
      const [freq, beats] = this.melody[this.step];
      const durSec = beats * 0.44;
      this.playNote(freq, durSec);
      this.step = (this.step + 1) % this.melody.length;
      const gapMs = (this.step === 0 ? durSec + 1.2 : durSec) * 1000;
      this.timerId = window.setTimeout(() => this.scheduleNext(), gapMs);
    },

    toggle() {
      if (this.playing) {
        this.playing = false;
        if (this.timerId) clearTimeout(this.timerId);
        this.timerId = null;
        return false;
      }
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return false;
      if (!this.ctx) this.ctx = new AudioCtx();
      if (this.ctx.state === 'suspended') this.ctx.resume();
      this.playing = true;
      this.step = 0;
      this.scheduleNext();
      return true;
    }
  };

  // =========================================================================
  // 7. MAIN SIMULATION & RENDER LOOP (60 FPS)
  // =========================================================================
  camera.resize();
  window.addEventListener('resize', () => camera.resize());

  let startTime = performance.now();
  let lastTime = startTime;
  let manualElapsed = null;

  let uiIntroState = null;
  let uiWishVisible = null;
  let uiLoveVisible = null;
  let uiControlsVisible = null;

  function syncUI(elapsed) {
    if (introWishEl) {
      const state = elapsed < 0.7 ? 'hidden' : elapsed < ACT1_END + 0.15 ? 'visible' : 'leaving';
      if (state !== uiIntroState) {
        uiIntroState = state;
        introWishEl.classList.toggle('visible', state === 'visible');
        introWishEl.classList.toggle('leaving', state === 'leaving');
      }
    }
    if (settledWishEl) {
      const showWish = elapsed >= ACT2_END - 0.15;
      if (showWish !== uiWishVisible) {
        uiWishVisible = showWish;
        settledWishEl.classList.toggle('visible', showWish);
      }
    }
    if (wishLoveEl) {
      const showLove = elapsed >= ZOOM_END - 0.15;
      if (showLove !== uiLoveVisible) {
        uiLoveVisible = showLove;
        wishLoveEl.classList.toggle('visible', showLove);
      }
    }
    if (controlsEl) {
      const showCtrls = elapsed >= ACT2_END + 1.4;
      if (showCtrls !== uiControlsVisible) {
        uiControlsVisible = showCtrls;
        controlsEl.classList.toggle('visible', showCtrls);
      }
    }
  }

  function replayAnimation() {
    manualElapsed = null;
    startTime = performance.now();
    ripples.length = 0;
    wishSparks.length = 0;
    curOffX.fill(0);
    curOffY.fill(0);
    curVelX.fill(0);
    curVelY.fill(0);
    eyeSystem.blink = 0;
    eyeSystem.blinkState = 'idle';
    eyeSystem.nextBlinkIn = 8.35;
    syncUI(0);
  }

  if (btnReplay) btnReplay.addEventListener('click', replayAnimation);
  if (btnBurst) {
    btnBurst.addEventListener('click', () => {
      const cx = camera.isMobilePortrait ? vw * 0.5 : (vw / Math.max(1, vh) >= 1.25 ? vw * 0.64 : vw * 0.52);
      const cy = camera.isMobilePortrait ? vh * 0.52 : vh * 0.45;
      spawnWishBurst(cx, cy, 24);
    });
  }
  if (btnMusic) {
    btnMusic.addEventListener('click', () => {
      const active = musicBox.toggle();
      btnMusic.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function renderFrame(now) {
    const rawDt = (now - lastTime) * 0.001;
    const dt = clamp(rawDt, 0.001, 0.05);
    lastTime = now;

    const elapsed = manualElapsed !== null ? manualElapsed : (now - startTime) * 0.001;

    camera.update(elapsed);
    cursor.update(dt);
    eyeSystem.update(dt, elapsed, cursor);
    syncUI(elapsed);

    const wind = computeWindState(elapsed);
    const hairFlowStrength = smoothstep(ACT2_END - 0.6, ACT2_END + 1.8, elapsed);
    const liveRamp = smoothstep(ACT2_END - 0.8, ACT2_END + 1.2, elapsed);
    const breathPhase = elapsed * 1.15;
    const bodyBreathY = Math.sin(breathPhase) * 0.72 * liveRamp;
    const handBreathY = Math.sin(breathPhase - 0.35) * 0.44 * liveRamp;
    const faceBreathY = Math.sin(breathPhase - 0.55) * 0.28 * liveRamp;
    const faceBreathX = Math.sin(elapsed * 0.42) * 0.16 * liveRamp;

    bucketCnt.fill(0);
    roseCnt.fill(0);
    blushCnt.fill(0);
    glowCnt = 0;

    const scale = camera.scale;
    const offX = camera.offsetX;
    const offY = camera.offsetY;
    const interactRamp = smoothstep(ACT2_END - 0.5, ACT2_END + 1.2, elapsed);
    const curRadius = 96;
    const curRadiusSq = curRadius * curRadius;
    const springK = 28.0;
    const damping = Math.exp(-dt * 7.8);

    // Heart screen geometry (centered cleanly on both mobile and desktop)
    const heartCenterX = vw * 0.5;
    const heartCenterY = camera.isMobilePortrait ? vh * 0.43 : vh * 0.44;
    const baseHeartR = Math.min(vw * 0.34, vh * 0.235);
    // Organic double-heartbeat (~72 BPM)
    const beatCycle = (elapsed * 1.2) % 1.0;
    const beat1 = Math.exp(-Math.pow((beatCycle - 0.16) / 0.075, 2));
    const beat2 = 0.62 * Math.exp(-Math.pow((beatCycle - 0.33) / 0.085, 2));
    const heartBeat = (beat1 + beat2) * smoothstep(0.6, 1.5, elapsed) * (1 - smoothstep(ACT1_END, ACT1_END + 0.8, elapsed));
    const heartR = baseHeartR * (1 + heartBeat * 0.095);
    const swirlScale = Math.min(vw, vh) * 0.18;

    // -----------------------------------------------------------------------
    // PER-CELL EVALUATION (Act 1 Heart -> Act 2 Swirl Morph -> Act 3 Portrait)
    // -----------------------------------------------------------------------
    for (let i = 0; i < N; i++) {
      const hSpawn = heartSpawn[i];
      if (elapsed < hSpawn) continue;

      const reg = regionArr[i];
      const bx = baseX[i];
      const by = baseY[i];
      const mStart = morphStart[i];
      const mEnd = morphEnd[i];

      // Compute final portrait-space target (px, py, lum, charIdx)
      let px = bx;
      let py = by;
      let lum = baseLum[i];
      let charIdx = baseIdx[i];
      let extraGlow = 0;

      if (elapsed >= mStart) {
        if (reg === R_HAIR) {
          const hw = hairWeight[i] * hairFlowStrength;
          const hs = hairStrand[i];
          const hz = hairZone[i];
          const strandPhase = hs * 0.78 + seedA[i] * 0.35;
          let waveX = 0, waveY = 0, waveCrest = 0;
          if (hz === 0) {
            const w1 = Math.sin(by * 0.022 - elapsed * 1.45 + strandPhase);
            waveX = w1 * 3.6 * hw * wind.gust;
            waveY = Math.cos(by * 0.022 - elapsed * 1.45 + strandPhase) * 1.2 * hw;
            waveCrest = w1;
          } else if (hz === 1) {
            const w1 = Math.sin(by * 0.0175 - elapsed * 1.85 + strandPhase);
            const w2 = Math.sin(by * 0.036  - elapsed * 2.95 + strandPhase * 1.65);
            waveX = (w1 * 7.4 + w2 * 2.8 + wind.crossDraft * 2.2) * hw;
            waveY = Math.cos(by * 0.0175 - elapsed * 1.85 + strandPhase) * 1.9 * hw;
            waveCrest = 0.65 * w1 + 0.35 * w2;
          } else {
            const w1 = Math.sin(by * 0.0195 - elapsed * 1.62 + strandPhase + 1.9);
            const w2 = Math.sin(by * 0.039  - elapsed * 2.68 + strandPhase * 1.4);
            waveX = (w1 * 6.5 + w2 * 2.4 + wind.crossDraft * 2.0) * hw * wind.gust;
            waveY = Math.cos(by * 0.0195 - elapsed * 1.62 + strandPhase + 1.9) * 1.8 * hw;
            waveCrest = 0.65 * w1 + 0.35 * w2;
          }
          px += waveX;
          py += waveY;
          if (elapsed >= mEnd && charIdx > 0) {
            lum = clamp(lum + waveCrest * 24 * hw, 28, 255);
            charIdx = clamp(charIdx + Math.round(waveCrest * 1.4 * hw), 1, RAMP_LEN - 1);
          }
        } else if (reg === R_EYE_L || reg === R_EYE_R) {
          px += faceBreathX;
          py += faceBreathY;
          if (elapsed >= mEnd - 0.15) {
            const res = eyeSystem.evaluateEyeCell(i, lum);
            lum = res.lum;
            if (lum < 14) {
              charIdx = 0;
            } else if (res.isLidSkin) {
              const lidStep = clamp(Math.floor(((lum - 48) / 172) * (LID_SKIN_RAMP.length - 1)), 0, LID_SKIN_RAMP.length - 1);
              charIdx = LID_SKIN_RAMP[lidStep];
            } else {
              charIdx = clamp(Math.floor(Math.pow(lum / 255, 0.92) * (RAMP_LEN - 1)), 1, RAMP_LEN - 1);
            }
            extraGlow += res.shimmer * 0.78;
          }
        } else if (reg === R_FACE || reg === R_BINDI) {
          px += faceBreathX;
          py += faceBreathY;
        } else if (reg === R_HAND) {
          px += faceBreathX * 0.55;
          py += handBreathY;
        } else if (reg === R_BODY) {
          py += bodyBreathY;
        }

        // Gentle ASCII highlight shimmer
        if (elapsed >= mEnd && charIdx > 0 && reg !== R_BINDI && reg !== R_EYE_L && reg !== R_EYE_R) {
          const flicker = Math.sin(elapsed * (1.8 + seedA[i] * 2.9) + seedB[i] * 62.8);
          const hiWeight = lum > 155 ? 1.0 : 0.42;
          lum = clamp(lum + flicker * 11 * hiWeight, 22, 255);
          if (seedC[i] > 0.86 && lum > 135 && flicker > 0.82) {
            charIdx = clamp(charIdx + (seedA[i] > 0.5 ? 1 : -1), 1, RAMP_LEN - 1);
          }
        }

        // Interactive cursor/touch repulsion & concentric ripples
        let forceX = 0, forceY = 0, rippleGlint = 0;
        if (interactRamp > 0.01 && elapsed >= mEnd) {
          const resp = reg === R_HAIR ? 1.65
            : (reg === R_EYE_L || reg === R_EYE_R || reg === R_BINDI) ? 0.22
            : reg === R_FACE ? 0.40
            : 0.90;

          if (cursor.active) {
            const dx = px - cursor.px;
            const dy = py - cursor.py;
            const d2 = dx * dx + dy * dy;
            if (d2 < curRadiusSq && d2 > 0.001) {
              const dist = Math.sqrt(d2);
              const falloff = 1 - dist / curRadius;
              const smoothF = falloff * falloff * (3 - 2 * falloff);
              const nx = dx / dist, ny = dy / dist;
              const push = 300 * smoothF * resp * interactRamp;
              forceX += nx * push - ny * push * 0.16;
              forceY += ny * push + nx * push * 0.16;
              if (reg === R_HAIR && cursor.speed > 12) {
                const drag = smoothF * 0.48 * hairWeight[i] * interactRamp;
                forceX += cursor.vx * drag;
                forceY += cursor.vy * drag;
              }
              rippleGlint += smoothF * 28 * resp;
            }
          }

          for (let r = 0; r < ripples.length; r++) {
            const rp = ripples[r];
            const dx = px - rp.x, dy = py - rp.y;
            const dist = Math.hypot(dx, dy);
            const band = Math.abs(dist - rp.radius);
            if (band < 26 && dist > 1) {
              const wave = Math.cos((band / 26) * Math.PI * 0.5);
              const env = (1 - rp.age / rp.life) * rp.strength * wave * wave;
              const nx = dx / dist, ny = dy / dist;
              const rPush = 240 * env * resp * interactRamp;
              forceX += nx * rPush;
              forceY += ny * rPush;
              rippleGlint += env * 34;
            }
          }
        }

        let vx = (curVelX[i] + (forceX - curOffX[i] * springK) * dt) * damping;
        let vy = (curVelY[i] + (forceY - curOffY[i] * springK) * dt) * damping;
        let ox = curOffX[i] + vx * dt;
        let oy = curOffY[i] + vy * dt;

        const maxDisp = reg === R_HAIR ? 32 : (reg === R_FACE || reg === R_EYE_L || reg === R_EYE_R || reg === R_BINDI) ? 7.5 : 20;
        const dMag = Math.hypot(ox, oy);
        if (dMag > maxDisp) {
          const s = maxDisp / dMag;
          ox *= s; oy *= s;
        }
        curVelX[i] = vx; curVelY[i] = vy; curOffX[i] = ox; curOffY[i] = oy;
        px += ox; py += oy;

        if (rippleGlint > 0.5 && charIdx > 0) {
          lum = clamp(lum + rippleGlint, 0, 255);
          extraGlow += Math.min(0.45, rippleGlint / 90);
        }
      }

      // Portrait screen target
      const targetSX = offX + px * scale;
      const targetSY = offY + py * scale;

      let sx, sy, drawLum, drawChar, colorMode; // 0 = silver, 1 = rose, 2 = blush

      if (elapsed < mStart) {
        // ACT 1: Glowing, breathing ASCII Heart in center of screen
        const appear = smoothstep(hSpawn, hSpawn + 0.55, elapsed);
        const invApp = 1 - appear;
        const hnx = heartNormX[i];
        const hny = heartNormY[i];
        const floatX = Math.sin(elapsed * 1.4 + seedA[i] * 6.28) * 2.2;
        const floatY = Math.cos(elapsed * 1.2 + seedB[i] * 6.28) * 2.2;
        sx = heartCenterX + hnx * heartR * (1 + invApp * 0.45) + floatX + (seedA[i] - 0.5) * 40 * invApp * invApp;
        sy = heartCenterY + hny * heartR * (1 + invApp * 0.45) + floatY - 35 * invApp * invApp;

        const beatGlow = heartBeat * (heartEdge[i] ? 52 : 28);
        const shimmer = Math.sin(elapsed * 3.1 + seedC[i] * 25.0) * 14;
        drawLum = clamp((heartLum[i] + beatGlow + shimmer) * appear, 0, 255);
        drawChar = heartIdx[i];
        colorMode = 1;
        if (heartEdge[i] || drawLum > 195) {
          extraGlow = Math.max(extraGlow, 0.32 + heartBeat * 0.45);
        }
      } else if (elapsed < mEnd) {
        // ACT 2: Heart blooms open -> graceful swirl morph directly into her portrait
        const rawP = clamp((elapsed - mStart) / (mEnd - mStart), 0, 1);
        const p = rawP * rawP * (3 - 2 * rawP);
        const hnx = heartNormX[i];
        const hny = heartNormY[i];
        const hx = heartCenterX + hnx * heartR;
        const hy = heartCenterY + hny * heartR;

        // Smooth arc + tangential spiral curl peaking mid-flight
        const arc = Math.sin(p * Math.PI);
        const dx = targetSX - hx;
        const dy = targetSY - hy;
        const dist = Math.hypot(dx, dy) + 1e-4;
        const perpX = -dy / dist;
        const perpY = dx / dist;
        const radialBurst = arc * swirlScale * swirlAmp[i] * 0.55;
        const spiralCurl  = arc * swirlScale * swirlAmp[i] * swirlSign[i];

        sx = hx + dx * p + hnx * radialBurst + perpX * spiralCurl;
        sy = hy + dy * p + hny * radialBurst + perpY * spiralCurl;

        if (p < 0.72) {
          const mGlyph = MORPH_GLYPHS[Math.floor(elapsed * 12 + seedB[i] * 12) % MORPH_GLYPHS.length];
          const mIdx = RAMP.indexOf(mGlyph);
          drawChar = mIdx > 0 ? mIdx : Math.max(1, charIdx);
        } else {
          drawChar = charIdx;
        }
        drawLum = heartLum[i] * (1 - p) + Math.max(lum, 95) * p + arc * 48;
        colorMode = p < 0.36 ? 1 : (p < 0.74 ? 2 : 0);
        extraGlow = Math.max(extraGlow, arc * 0.42);
      } else {
        // ACT 3: Settled Living Portrait (with brief silver arrival gleam)
        sx = targetSX;
        sy = targetSY;
        drawLum = lum;
        drawChar = charIdx;
        colorMode = 0;
        const sinceLock = elapsed - mEnd;
        if (sinceLock < 0.45) {
          const gleam = 1 - sinceLock / 0.45;
          drawLum = Math.min(255, drawLum + gleam * gleam * 62);
          extraGlow += gleam * gleam * 0.42;
        }
      }

      if (drawChar <= 0 || drawLum < 16) continue;
      if (sx < -24 || sx > vw + 24 || sy < -24 || sy > vh + 24) continue;

      const bIdx = clamp(Math.floor(((drawLum - 16) / 239) * (BUCKETS - 1)), 0, BUCKETS - 1);
      if (colorMode === 1) {
        const pos = roseCnt[bIdx]++;
        roseChar[bIdx][pos] = drawChar;
        roseX[bIdx][pos] = sx;
        roseY[bIdx][pos] = sy;
      } else if (colorMode === 2) {
        const pos = blushCnt[bIdx]++;
        blushChar[bIdx][pos] = drawChar;
        blushX[bIdx][pos] = sx;
        blushY[bIdx][pos] = sy;
      } else {
        const pos = bucketCnt[bIdx]++;
        bucketChar[bIdx][pos] = drawChar;
        bucketX[bIdx][pos] = sx;
        bucketY[bIdx][pos] = sy;
      }

      if (drawLum > 186 || extraGlow > 0.16) {
        const gStrength = clamp(((drawLum - 180) / 75) * 0.55 + extraGlow, 0.1, 1.0);
        glowChar[glowCnt]  = drawChar;
        glowX[glowCnt]     = sx;
        glowY[glowCnt]     = sy;
        glowAlpha[glowCnt] = gStrength;
        glowRose[glowCnt]  = colorMode === 1 ? 1 : 0;
        glowCnt++;
      }
    }

    // -----------------------------------------------------------------------
    // ORBITING HEART SPARKLES (Act 1 & Act 2 Fade)
    // -----------------------------------------------------------------------
    if (elapsed < ACT2_END - 1.2) {
      const spFade = smoothstep(0.3, 1.2, elapsed) * (1 - smoothstep(ACT1_END + 0.2, ACT2_END - 1.4, elapsed));
      if (spFade > 0.02) {
        for (let k = 0; k < HEART_SPARKLES; k++) {
          const sp = heartSparkles[k];
          const t = sp.angle + elapsed * sp.speed;
          const sinT = Math.sin(t);
          const hx = (16 * sinT * sinT * sinT) / 16.5;
          const hy = -(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t) + 2.2) / 16.5;
          const rMult = sp.orbitR + Math.sin(elapsed * sp.bobFreq + sp.phase) * 0.07;
          const sx = heartCenterX + hx * heartR * rMult;
          const sy = heartCenterY + hy * heartR * rMult;
          const twinkle = 0.5 + 0.5 * Math.sin(elapsed * 3.8 + sp.phase);
          const lum = sp.lum * spFade * (0.45 + 0.55 * twinkle);
          if (lum < 24) continue;
          const gIdx = Math.max(1, RAMP.indexOf(sp.glyph));
          const bIdx = clamp(Math.floor(((lum - 16) / 239) * (BUCKETS - 1)), 0, BUCKETS - 1);
          const pos = roseCnt[bIdx]++;
          roseChar[bIdx][pos] = gIdx;
          roseX[bIdx][pos] = sx;
          roseY[bIdx][pos] = sy;
        }
      }
    }

    // -----------------------------------------------------------------------
    // AMBIENT STARLIGHT CONSTELLATION IN NEGATIVE SPACE (Act 3)
    // -----------------------------------------------------------------------
    if (elapsed > ACT2_END - 1.5) {
      const starRamp = smoothstep(ACT2_END - 1.5, ACT2_END + 1.0, elapsed);
      for (let k = 0; k < AMBIENT_STARS; k++) {
        const st = ambientStars[k];
        const sx = st.nx * vw;
        const sy = ((st.ny * vh - elapsed * st.driftSpeed) % vh + vh) % vh;
        // Keep stars outside the core portrait face so they frame her cleanly
        const pxEst = (sx - offX) / scale;
        const pyEst = (sy - offY) / scale;
        if (pxEst > subjMinX - 18 && pxEst < subjMaxX + 18 && pyEst > subjMinY - 12 && pyEst < subjMaxY + 10) {
          continue;
        }
        const twinkle = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(elapsed * st.twinkleFreq + st.phase));
        const lum = 135 * twinkle * starRamp;
        if (lum < 22) continue;
        const bIdx = clamp(Math.floor(((lum - 16) / 239) * (BUCKETS - 1)), 0, BUCKETS - 1);
        if (st.isRose) {
          const pos = roseCnt[bIdx]++;
          roseChar[bIdx][pos] = st.glyphIdx;
          roseX[bIdx][pos] = sx;
          roseY[bIdx][pos] = sy;
        } else {
          const pos = bucketCnt[bIdx]++;
          bucketChar[bIdx][pos] = st.glyphIdx;
          bucketX[bIdx][pos] = sx;
          bucketY[bIdx][pos] = sy;
        }
      }
    }

    // -----------------------------------------------------------------------
    // STRAY DRIFTING HAIR PARTICLES (Act 3)
    // -----------------------------------------------------------------------
    if (elapsed > ACT2_END && strayParticles.length > 0) {
      const strayRamp = smoothstep(ACT2_END, ACT2_END + 2.0, elapsed);
      for (let k = 0; k < strayParticles.length; k++) {
        const sp = strayParticles[k];
        const hi = sp.homeIdx;
        const cycle = ((elapsed + sp.phase) % sp.period) / sp.period;
        if (cycle > 0.68) continue;
        const p = cycle / 0.68;
        const arc = Math.sin(p * Math.PI);
        const arcSmooth = arc * arc;

        const px = baseX[hi] + sp.driftX * arcSmooth * wind.gust
          + Math.sin(p * Math.PI * 2 * sp.curlFreq + sp.phase) * 4.5 * arc;
        const py = baseY[hi] + sp.driftY * arcSmooth
          + Math.cos(p * Math.PI * 2 + sp.phase) * 3.5 * arc;

        const sx = offX + px * scale;
        const sy = offY + py * scale;
        if (sx < -20 || sx > vw + 20 || sy < -20 || sy > vh + 20) continue;

        const lum = (88 + 74 * arc) * strayRamp;
        if (lum < 22) continue;
        const bIdx = clamp(Math.floor(((lum - 16) / 239) * (BUCKETS - 1)), 0, BUCKETS - 1);
        const pos = bucketCnt[bIdx]++;
        bucketChar[bIdx][pos] = sp.glyphIdx;
        bucketX[bIdx][pos] = sx;
        bucketY[bIdx][pos] = sy;
      }
    }

    // =======================================================================
    // RENDER PASS 1: PURE #000000 BACKGROUND + CRISP RETINA ASCII CHARACTERS
    // =======================================================================
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, vw, vh);

    const heartFontScale = elapsed < ACT2_END ? (Math.min(vw, vh) / 520) * 6.8 : 0;
    const portraitFontSize = Math.max(5.5, CELL_H * scale * 1.13);
    const actMix = smoothstep(ACT1_END, ACT2_END, elapsed);
    const fontSize = elapsed < ACT1_END
      ? Math.max(7.0, heartFontScale)
      : portraitFontSize * actMix + Math.max(7.0, heartFontScale) * (1 - actMix);

    ctx.font = `500 ${fontSize.toFixed(2)}px "SF Mono", "Menlo", "Consolas", "Liberation Mono", "Courier New", monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    // Draw Silver portrait buckets
    for (let b = 0; b < BUCKETS; b++) {
      const cnt = bucketCnt[b];
      if (cnt > 0) {
        ctx.fillStyle = PALETTE[b];
        const chars = bucketChar[b], xs = bucketX[b], ys = bucketY[b];
        for (let j = 0; j < cnt; j++) ctx.fillText(RAMP[chars[j]], xs[j], ys[j]);
      }
    }

    // Draw Blush crossfade buckets
    for (let b = 0; b < BUCKETS; b++) {
      const cnt = blushCnt[b];
      if (cnt > 0) {
        ctx.fillStyle = BLUSH_PALETTE[b];
        const chars = blushChar[b], xs = blushX[b], ys = blushY[b];
        for (let j = 0; j < cnt; j++) ctx.fillText(RAMP[chars[j]], xs[j], ys[j]);
      }
    }

    // Draw Rose-pink heart & sparkle buckets
    for (let b = 0; b < BUCKETS; b++) {
      const cnt = roseCnt[b];
      if (cnt > 0) {
        ctx.fillStyle = ROSE_PALETTE[b];
        const chars = roseChar[b], xs = roseX[b], ys = roseY[b];
        for (let j = 0; j < cnt; j++) ctx.fillText(RAMP[chars[j]], xs[j], ys[j]);
      }
    }

    // Draw interactive rising tap/click heart-sparkles
    if (wishSparks.length > 0) {
      ctx.font = `600 ${Math.max(11, fontSize * 1.45).toFixed(1)}px "SF Mono", "Menlo", "Consolas", monospace`;
      for (let k = wishSparks.length - 1; k >= 0; k--) {
        const ws = wishSparks[k];
        ws.age += dt;
        if (ws.age >= ws.life) {
          wishSparks.splice(k, 1);
          continue;
        }
        ws.x += ws.vx * dt + Math.sin(ws.age * ws.swayFreq + ws.phase) * 18 * dt;
        ws.y += ws.vy * dt;
        ws.vx *= Math.exp(-dt * 2.2);
        const alpha = (1 - ws.age / ws.life) * Math.min(1, ws.age / 0.12);
        ctx.fillStyle = `rgba(255, 255, 255, ${(ws.isHeart ? alpha : alpha * 0.88).toFixed(3)})`;
        ctx.fillText(ws.glyph, ws.x, ws.y);
      }
    }

    // =======================================================================
    // RENDER PASS 2: SUBTLE WHITE BLOOM ON BRIGHTEST CHARACTERS
    // =======================================================================
    if (glowCnt > 0) {
      const gw = glowCanvas.width;
      const gh = glowCanvas.height;
      const gsx = gw / vw;
      const gsy = gh / vh;

      glowCtx.clearRect(0, 0, gw, gh);
      const gFontSize = Math.max(2.5, fontSize * gsy * 1.18);
      glowCtx.font = `600 ${gFontSize.toFixed(2)}px "SF Mono", "Menlo", "Consolas", monospace`;
      glowCtx.textAlign = 'center';
      glowCtx.textBaseline = 'middle';

      glowCtx.fillStyle = 'rgba(255, 255, 255, 0.86)';
      for (let j = 0; j < glowCnt; j++) {
        if (glowAlpha[j] > 0.22) {
          glowCtx.fillText(RAMP[glowChar[j]], glowX[j] * gsx, glowY[j] * gsy);
        }
      }

      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.28;
      if ('filter' in ctx) {
        ctx.filter = 'blur(3.5px)';
      }
      ctx.drawImage(glowCanvas, 0, 0, vw, vh);
      ctx.restore();
    }

    requestAnimationFrame(renderFrame);
  }

  // Non-intrusive inspection & replay hook
  window.__WALLPAPER__ = {
    setElapsed(t) { manualElapsed = t; },
    clearElapsed() { manualElapsed = null; startTime = performance.now(); },
    replay() { replayAnimation(); },
    setBlink(b) { eyeSystem.forcedBlink = b; },
    setCursor(x, y) { cursor.onMove(x, y); },
    clearCursor() { cursor.onLeave(); },
    getStats() {
      return {
        cells: N,
        scale: camera.scale,
        zoomProgress: camera.zoomProgress,
        isMobilePortrait: camera.isMobilePortrait,
        blink: eyeSystem.blink,
        gazeX: eyeSystem.gazeX,
        gazeY: eyeSystem.gazeY,
      };
    }
  };

  if (params.has('_t')) {
    manualElapsed = parseFloat(params.get('_t')) || 0;
  }
  if (params.has('_blink')) {
    eyeSystem.forcedBlink = clamp(parseFloat(params.get('_blink')) || 0, 0, 1);
  }
  if (params.has('_cx') && params.has('_cy')) {
    const cx = parseFloat(params.get('_cx')) * window.innerWidth;
    const cy = parseFloat(params.get('_cy')) * window.innerHeight;
    cursor.onMove(cx, cy);
  }

  requestAnimationFrame(renderFrame);
})();
