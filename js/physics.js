/**
 * Tactile Sticker Physics Engine (v3)
 *
 * Key feel upgrades:
 * 1. Exact 1:1 Inverse-Kinematics fingertip tracking during peel — the grabbed point stays
 *    locked to the cursor with zero rubbery lag, smoothly steering peel direction as you drag.
 * 2. Smooth elastic uncurl + buoyant Z-pop when detaching from `peel` -> `held` (no 1-frame teleport).
 * 3. Physical pendulum torque & aerodynamic 3D tilt when held, plus natural gentle touchdown
 *    lay-flat wave when dropped (no artificial mid-air fold flash).
 * 4. Sub-stepped swept-path bubble pushing — fast mouse swipes never tunnel past bubbles,
 *    quasi-static zero-glide stopping, and smart hit priority so peeling is never blocked.
 * 5. 100% frame-rate-independent simulation in `step(dt)` for 60Hz & 120Hz ProMotion displays.
 */

import { MATERIALS, splitStickerTexturesForTear } from './presets.js';

function isPortraitViewport(w, h) {
  return w <= 680 || (h > w * 1.15 && w < 860);
}

function haptic(pattern) {
  try {
    if (navigator.vibrate) navigator.vibrate(pattern);
  } catch {
    // ignore unsupported environments
  }
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function smoothstep(e0, e1, x) {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Exact inverse of cylindrical-arc `bendSheet` along peel axis `uDir`:
 * Given a grabbed sticker coordinate `grabS`, desired screen-plane coordinate `ptrS`,
 * cylinder radius `R`, and max peel angle `angleRad`, solves for the `fold` position
 * that places the bent grabbed point directly at `ptrS`.
 */
function solveFoldForFingertip(grabS, ptrS, minS, R, angleRad) {
  const pull = ptrS - grabS;
  if (pull <= 0) return minS;

  const sinA = Math.sin(angleRad);
  const cosA = Math.cos(angleRad);
  const denom = Math.max(0.15, 1 - cosA);

  // Straight-flap exact inverse:
  // s_bent = fold - R*sinA - (fold - grabS - R*A)*cosA = ptrS
  // => fold = (ptrS - grabS*cosA - R*(angleRad*cosA - sinA)) / (1 - cosA)
  const flapFold = (ptrS - grabS * cosA - R * (angleRad * cosA - sinA)) / denom;

  // Transition threshold where the grabbed point just clears the cylindrical arc
  const arcPull = R * (angleRad - sinA);
  if (pull >= arcPull) {
    return Math.max(minS, flapFold);
  }

  // Smooth ramp while wrapping up the first curved lip (0 .. arcPull)
  const t = clamp(pull / Math.max(1, arcPull), 0, 1);
  const arcFold = grabS + R * angleRad * Math.pow(t, 0.72);
  return Math.max(minS, minS + (Math.max(arcFold, flapFold) - minS) * smoothstep(0, 1, t * 1.15));
}

export class StickerEntity {
  constructor(spec, texData, viewportW, viewportH, sceneSize, overrideId = null) {
    this.id = overrideId || spec.id;
    this.baseId = spec.id;
    this.name = spec.name;
    this.subtitle = spec.subtitle;
    this.spec = spec;
    this.texData = texData;
    this.isTornPiece = Boolean(overrideId);

    this.materialKey = spec.material;
    this.finishKey = spec.finish;
    this.cut = spec.cut ?? 0.05;
    this.borderColor = spec.borderColor || 'white';
    this.mat = { ...MATERIALS[spec.material] };
    this.holo = { ...spec.holo };

    const padRatio = texData.artWidth ? texData.width / texData.artWidth : 1;
    this.baseWidth = (spec.artWidth || spec.width || 200) * padRatio;
    this.aspect = texData.aspect;
    this.w = this.baseWidth * sceneSize;
    this.h = this.w * this.aspect;

    const posNorm = isPortraitViewport(viewportW, viewportH) && spec.atMobile ? spec.atMobile : spec.at;
    this.x = posNorm[0] * viewportW;
    this.y = posNorm[1] * viewportH;
    this.rot = (spec.rot * Math.PI) / 180;
    this.z = 0;
    this.zVel = 0;
    this.zTarget = 0;

    this.tiltX = 0;
    this.tiltY = 0;
    this.pivotX = 0;
    this.pivotY = 0;

    this.vx = 0;
    this.vy = 0;
    this.omega = 0;

    // Mode: 'stuck' | 'peel' | 'settle' | 'held' | 'drop'
    this.mode = 'stuck';

    // Peel & uncurl state
    this.peelActive = false;
    this.peelDirX = 1;
    this.peelDirY = 0;
    this.targetDirX = 1;
    this.targetDirY = 0;
    this.fold = -this.w * 0.5;
    this.targetFold = -this.w * 0.5;
    this.foldVel = 0;
    this.minS = -this.w * 0.5;
    this.maxS = this.w * 0.5;
    this.maxFoldReached = -this.w * 0.5;
    this.isPinned = false;
    this.dropTouchedDown = false;

    this.adhesive = 1.0;
    this.dust = 0.0;
    this.creases = [];
    this.bubbles = [];

    this.lightLevel = 0;
    this.glint = 0;
    this.targetGlint = 0;
  }

  applyScale(sceneSize) {
    const ratio = (this.baseWidth * sceneSize) / this.w;
    this.w = this.baseWidth * sceneSize;
    this.h = this.w * this.aspect;
    for (const c of this.creases) c.fold *= ratio;
    for (const b of this.bubbles) {
      b.x *= ratio;
      b.y *= ratio;
      b.targetX = (b.targetX ?? b.x) * ratio;
      b.targetY = (b.targetY ?? b.y) * ratio;
      b.r *= ratio;
      b.baseR = (b.baseR ?? b.r) * ratio;
    }
  }

  reset(viewportW, viewportH, sceneSize) {
    this.materialKey = this.spec.material;
    this.finishKey = this.spec.finish;
    this.cut = this.spec.cut ?? 0.05;
    this.borderColor = this.spec.borderColor || 'white';
    this.mat = { ...MATERIALS[this.spec.material] };
    this.holo = { ...this.spec.holo };
    this.w = this.baseWidth * sceneSize;
    this.h = this.w * this.aspect;
    const posNorm = isPortraitViewport(viewportW, viewportH) && this.spec.atMobile ? this.spec.atMobile : this.spec.at;
    this.x = posNorm[0] * viewportW;
    this.y = posNorm[1] * viewportH;
    this.rot = (this.spec.rot * Math.PI) / 180;
    this.z = 0;
    this.zVel = 0;
    this.zTarget = 0;
    this.tiltX = 0;
    this.tiltY = 0;
    this.vx = 0;
    this.vy = 0;
    this.omega = 0;
    this.mode = 'stuck';
    this.peelActive = false;
    this.fold = -this.w * 0.5;
    this.targetFold = -this.w * 0.5;
    this.foldVel = 0;
    this.isPinned = false;
    this.dropTouchedDown = false;
    this.adhesive = 1.0;
    this.dust = 0.0;
    this.creases = [];
    this.bubbles = [];
  }

  worldToLocal(wx, wy) {
    const dx = wx - this.x;
    const dy = wy - this.y;
    const c = Math.cos(-this.rot);
    const s = Math.sin(-this.rot);
    return {
      x: dx * c - dy * s,
      y: dx * s + dy * c,
    };
  }

  localToWorld(lx, ly) {
    const c = Math.cos(this.rot);
    const s = Math.sin(this.rot);
    return {
      x: this.x + lx * c - ly * s,
      y: this.y + lx * s + ly * c,
    };
  }

  queryEdgeInfo(lx, ly) {
    const u = lx / this.w + 0.5;
    const v = ly / this.h + 0.5;
    if (u < 0 || u > 1 || v < 0 || v > 1) {
      const len = Math.hypot(lx, ly) || 1;
      return { inside: false, edgeDistPx: 0, outDirX: lx / len, outDirY: ly / len };
    }
    const hit = this.texData.hit;
    const gx = clamp(Math.floor(u * hit.w), 0, hit.w - 1);
    const gy = clamp(Math.floor(v * hit.h), 0, hit.h - 1);
    const idx = gy * hit.w + gx;
    const inside = hit.alpha[idx] > 0.35;
    const edgeDistPx = (hit.edgeDist[idx] / hit.w) * this.w;

    const x0 = Math.max(0, gx - 1);
    const x1 = Math.min(hit.w - 1, gx + 1);
    const y0 = Math.max(0, gy - 1);
    const y1 = Math.min(hit.h - 1, gy + 1);
    let ox = -(hit.edgeDist[gy * hit.w + x1] - hit.edgeDist[gy * hit.w + x0]);
    let oy = -(hit.edgeDist[y1 * hit.w + gx] - hit.edgeDist[y0 * hit.w + gx]);
    const olen = Math.hypot(ox, oy);
    if (olen > 0.01) {
      ox /= olen;
      oy /= olen;
    } else {
      const len = Math.hypot(lx, ly) || 1;
      ox = lx / len;
      oy = ly / len;
    }
    return { inside, edgeDistPx, outDirX: ox, outDirY: oy };
  }

  spawnBubbles(count = 2) {
    let added = 0;
    for (let attempt = 0; attempt < 42 && added < count && this.bubbles.length < 4; attempt++) {
      const lx = (Math.random() - 0.5) * this.w * 0.44;
      const ly = (Math.random() - 0.5) * this.h * 0.44;
      const info = this.queryEdgeInfo(lx, ly);
      if (!info.inside || info.edgeDistPx < 28) continue;

      let tooClose = false;
      for (const b of this.bubbles) {
        if (Math.hypot(b.x - lx, b.y - ly) < b.r + 22) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;

      const rad = 15 + Math.random() * 7;
      const ht = 4.2 + Math.random() * 1.2;
      this.bubbles.push({
        x: lx,
        y: ly,
        targetX: lx,
        targetY: ly,
        r: rad,
        baseR: rad,
        h: ht,
        baseH: ht,
        axisX: 1,
        axisY: 0,
        squash: 0,
        pressure: 0,
        centerFlat: 0,
        escaping: false,
        escapeDirX: info.outDirX,
        escapeDirY: info.outDirY,
      });
      added++;
    }
  }

  /**
   * Accurate dual-EDT silhouette hit-test with optional outer edge forgiveness (`outerTolPx`).
   * Returns exact signed distance from die-cut contour (`signedDistPx`: >0 inside, <=0 outside),
   * snapped edge anchor (`edgeAnchor`), clean inward normal, and `inEdgeZone` flag.
   */
  hitTest(wx, wy, outerTolPx = 0, isTouch = false) {
    const local = this.worldToLocal(wx, wy);
    const u = local.x / this.w + 0.5;
    const v = local.y / this.h + 0.5;

    // Allow slightly outside [0,1] if outerTolPx > 0
    const padU = outerTolPx / Math.max(1, this.w);
    const padV = outerTolPx / Math.max(1, this.h);
    if (u < -padU || u > 1 + padU || v < -padV || v > 1 + padV) return null;

    const hit = this.texData.hit;
    const gx = clamp(Math.floor(u * hit.w), 0, hit.w - 1);
    const gy = clamp(Math.floor(v * hit.h), 0, hit.h - 1);
    const idx = gy * hit.w + gx;

    const pxPerCell = this.w / hit.w;
    const inside = hit.alpha[idx] > 0.28;
    const inDistPx = inside ? hit.edgeDist[idx] * pxPerCell : 0;
    const outDistPx = inside ? 0 : (hit.outDist ? hit.outDist[idx] * pxPerCell : 999);
    const signedDistPx = inDistPx - outDistPx;

    if (signedDistPx < -outerTolPx) return null;

    // Compute smooth inward edge normal from interior or exterior EDT gradient
    const x0 = Math.max(0, gx - 1);
    const x1 = Math.min(hit.w - 1, gx + 1);
    const y0 = Math.max(0, gy - 1);
    const y1 = Math.min(hit.h - 1, gy + 1);

    let nx, ny;
    if (inside) {
      nx = hit.edgeDist[gy * hit.w + x1] - hit.edgeDist[gy * hit.w + x0];
      ny = hit.edgeDist[y1 * hit.w + gx] - hit.edgeDist[y0 * hit.w + gx];
    } else if (hit.outDist) {
      // Negative gradient of outDist points INWARD toward the nearest solid edge
      nx = -(hit.outDist[gy * hit.w + x1] - hit.outDist[gy * hit.w + x0]);
      ny = -(hit.outDist[y1 * hit.w + gx] - hit.outDist[y0 * hit.w + gx]);
    } else {
      nx = -local.x;
      ny = -local.y;
    }

    const len = Math.hypot(nx, ny);
    if (len > 0.01) {
      nx /= len;
      ny /= len;
    } else {
      const cl = Math.hypot(-local.x, -local.y) || 1;
      nx = -local.x / cl;
      ny = -local.y / cl;
    }

    // Snap slightly-outside edge grabs cleanly onto the nearest point on the die-cut edge
    const edgeAnchor = inside
      ? { x: local.x, y: local.y }
      : { x: local.x + nx * (outDistPx + 1.5), y: local.y + ny * (outDistPx + 1.5) };

    // Edge peel band proportional to the sticker's actual solid width/height (not empty padding)
    const solidW = this.w * (hit.solidSpanW || 0.65);
    const solidH = this.h * (hit.solidSpanH || 0.65);
    const minSolid = Math.min(solidW, solidH);
    const edgeBandPx = isTouch
      ? clamp(minSolid * 0.28, 44, 68)
      : clamp(minSolid * 0.23, 36, 56);

    return {
      local,
      edgeAnchor,
      inside,
      edgeDistPx: inDistPx,
      outDistPx,
      signedDistPx,
      inEdgeZone: signedDistPx <= edgeBandPx,
      inwardDirX: nx,
      inwardDirY: ny,
    };
  }

  computeExtentAlong(dx, dy) {
    const hit = this.texData.hit;
    let minS = Infinity;
    let maxS = -Infinity;
    for (let y = 0; y < hit.h; y++) {
      const ly = ((y + 0.5) / hit.h - 0.5) * this.h;
      const row = y * hit.w;
      for (let x = 0; x < hit.w; x++) {
        if (hit.alpha[row + x] > 0.28) {
          const lx = ((x + 0.5) / hit.w - 0.5) * this.w;
          const s = lx * dx + ly * dy;
          if (s < minS) minS = s;
          if (s > maxS) maxS = s;
        }
      }
    }
    if (!Number.isFinite(minS)) {
      const half = 0.5 * (Math.abs(dx) * this.w + Math.abs(dy) * this.h);
      return { minS: -half, maxS: half };
    }
    return { minS, maxS };
  }

  distToBounds(wx, wy) {
    const local = this.worldToLocal(wx, wy);
    const dx = Math.max(0, Math.abs(local.x) - this.w * 0.5);
    const dy = Math.max(0, Math.abs(local.y) - this.h * 0.5);
    return Math.hypot(dx, dy);
  }
}

export class StickerController {
  constructor(canvas, stickers, scene, audio, residue, renderer, { onSelectSticker, onFirstPeel, onStickersMutated }) {
    this.canvas = canvas;
    this.stickers = stickers;
    this.scene = scene;
    this.audio = audio;
    this.residue = residue;
    this.renderer = renderer;
    this.onSelectSticker = onSelectSticker;
    this.onFirstPeel = onFirstPeel;
    this.onStickersMutated = onStickersMutated;

    this.pointer = {
      x: 0,
      y: 0,
      clientX: window.innerWidth * 0.5,
      clientY: window.innerHeight * 0.5,
      vx: 0,
      vy: 0,
      down: false,
      inside: false,
    };

    this.active = null;
    this.bubbleTarget = null;
    this.prevBubbleLocal = { x: 0, y: 0 };

    // Live peel anchor & drag state
    this.grabLocal = { x: 0, y: 0 };
    this.grabStartWorld = { x: 0, y: 0 };
    this.heldTargetPos = { x: 0, y: 0 };
    this.grabOffset = { x: 0, y: 0 };
    this.peelDirLocked = false;
    this.lastResidueFold = 0;
    this.hasPeeledOnce = false;
    this.tearCounter = 0;
    this.keys = new Set();

    // Multi-touch twist rotation + mobile gyro / ambient shimmer state
    this.activePointers = new Map();
    this.primaryPointerId = null;
    this.prevTwistAngle = null;
    this.isTouchDevice = Boolean(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
    this.gyro = { active: false, gx: 0, gy: 0 };
    this.elapsed = 0;

    this._bindEvents();
    this._bindGyro();
  }

  _bindGyro() {
    if (typeof window === 'undefined' || !('DeviceOrientationEvent' in window)) return;
    window.addEventListener('deviceorientation', (e) => {
      if (e.gamma == null || e.beta == null) return;
      this.gyro.active = true;
      // Map comfortable phone tilt (-35°..+35° gamma, 15°..75° beta) into smooth [-1, 1]
      this.gyro.gx = clamp(e.gamma / 35, -1, 1);
      this.gyro.gy = clamp((e.beta - 45) / 35, -1, 1);
    }, { passive: true });
  }

  _toWorld(clientX, clientY) {
    return {
      x: clientX - window.innerWidth * 0.5,
      y: clientY - window.innerHeight * 0.5,
    };
  }

  _isDarkTheme() {
    return true;
  }

  _bringToFront(st) {
    const idx = this.stickers.indexOf(st);
    if (idx !== -1 && idx < this.stickers.length - 1) {
      this.stickers.splice(idx, 1);
      this.stickers.push(st);
    }
  }

  /**
   * Two-pass hit-test:
   * Pass 1: Strict interior hits (top Z-order wins — never stolen by another sticker's outer halo).
   * Pass 2: Forgiving outer-edge grab zone (12px mouse / 22px touch), closest edge wins.
   */
  _hitTopSticker(wx, wy, isTouch = false) {
    for (let i = this.stickers.length - 1; i >= 0; i--) {
      const hit = this.stickers[i].hitTest(wx, wy, 0, isTouch);
      if (hit) return { sticker: this.stickers[i], hit };
    }

    const outerTol = isTouch ? 22 : 12;
    let best = null;
    for (let i = this.stickers.length - 1; i >= 0; i--) {
      const hit = this.stickers[i].hitTest(wx, wy, outerTol, isTouch);
      if (hit && (!best || hit.outDistPx < best.hit.outDistPx - 1.5)) {
        best = { sticker: this.stickers[i], hit };
      }
    }
    return best;
  }

  _computePinLimitS(st) {
    if (!this.scene.pinning) return Infinity;
    const myIdx = this.stickers.indexOf(st);
    if (myIdx === -1 || myIdx === this.stickers.length - 1) return Infinity;

    const above = [];
    for (let i = myIdx + 1; i < this.stickers.length; i++) {
      const other = this.stickers[i];
      if (other.mode === 'held') continue;
      const maxR = Math.hypot(st.w, st.h) * 0.5 + Math.hypot(other.w, other.h) * 0.5;
      if (Math.hypot(st.x - other.x, st.y - other.y) <= maxR) {
        above.push(other);
      }
    }
    if (above.length === 0) return Infinity;

    const hit = st.texData.hit;
    let earliestPinS = Infinity;
    const step = 3;
    for (let y = 0; y < hit.h; y += step) {
      const ly = ((y + 0.5) / hit.h - 0.5) * st.h;
      for (let x = 0; x < hit.w; x += step) {
        if (hit.alpha[y * hit.w + x] <= 0.35) continue;
        const lx = ((x + 0.5) / hit.w - 0.5) * st.w;
        const s = lx * st.peelDirX + ly * st.peelDirY;
        if (s >= earliestPinS) continue;

        const wp = st.localToWorld(lx, ly);
        for (const other of above) {
          if (other.hitTest(wp.x, wp.y)) {
            earliestPinS = s;
            break;
          }
        }
      }
    }
    return earliestPinS;
  }

  _hasStickerAbove(st) {
    if (!this.scene.pinning) return false;
    const myIdx = this.stickers.indexOf(st);
    if (myIdx === -1 || myIdx === this.stickers.length - 1) return false;

    const hit = st.texData.hit;
    for (let i = myIdx + 1; i < this.stickers.length; i++) {
      const other = this.stickers[i];
      if (other.mode === 'held') continue;
      const maxR = Math.hypot(st.w, st.h) * 0.5 + Math.hypot(other.w, other.h) * 0.5;
      if (Math.hypot(st.x - other.x, st.y - other.y) > maxR) continue;
      for (let y = 0; y < hit.h; y += 5) {
        const ly = ((y + 0.5) / hit.h - 0.5) * st.h;
        for (let x = 0; x < hit.w; x += 5) {
          if (hit.alpha[y * hit.w + x] <= 0.35) continue;
          const lx = ((x + 0.5) / hit.w - 0.5) * st.w;
          const wp = st.localToWorld(lx, ly);
          if (other.hitTest(wp.x, wp.y)) return true;
        }
      }
    }
    return false;
  }

  _findNearbyBubble(st, local, extraPad = 18) {
    let best = null;
    let bestDist = Infinity;
    for (const b of st.bubbles) {
      if (b.escaping) continue;
      const d = Math.hypot(local.x - b.x, local.y - b.y);
      if (d < b.baseR + extraPad && d < bestDist) {
        best = b;
        bestDist = d;
      }
    }
    return best;
  }

  /**
   * Swept-path sub-stepped quasi-static bubble pushing:
   * Subdivides the mouse stroke into <= 5px micro-steps so fast swipes NEVER tunnel past
   * a bubble, smoothly scooping & squeezing it ahead of the cursor and halting dead on stop.
   */
  _pushBubblesSwept(st, fromLocal, toLocal, isTouch = false) {
    const totalDx = toLocal.x - fromLocal.x;
    const totalDy = toLocal.y - fromLocal.y;
    const totalDist = Math.hypot(totalDx, totalDy);
    const subSteps = Math.max(1, Math.min(18, Math.ceil(totalDist / 5)));
    const stepDx = totalDx / subSteps;
    const stepDy = totalDy / subSteps;
    const thumbR = isTouch ? 26 : 20;

    let pushedAny = false;

    for (let s = 1; s <= subSteps; s++) {
      const px = fromLocal.x + stepDx * s;
      const py = fromLocal.y + stepDy * s;
      const stepMag = Math.hypot(stepDx, stepDy);

      for (const b of st.bubbles) {
        if (b.escaping) continue;

        const rx = b.targetX - px;
        const ry = b.targetY - py;
        const dist = Math.hypot(rx, ry);
        const contactR = thumbR + b.baseR * 1.05;

        if (dist >= contactR) continue;
        pushedAny = true;

        const penetration = clamp(1 - dist / contactR, 0, 1);

        if (dist < 5.0 && stepMag < 0.8) {
          // Pressing straight down on center flattens & spreads the bubble slightly
          b.centerFlat = Math.min(1, b.centerFlat + 0.25);
          b.pressure = Math.max(b.pressure, 0.55);
          continue;
        }

        let pushDirX, pushDirY;
        if (dist > 1.2 && stepMag > 0.15) {
          const radX = rx / dist;
          const radY = ry / dist;
          const movX = stepDx / stepMag;
          const movY = stepDy / stepMag;
          // Prioritize drag direction slightly more so swipes feel effortlessly guided!
          const bx = radX * 0.45 + movX * 0.55;
          const by = radY * 0.45 + movY * 0.55;
          const bl = Math.hypot(bx, by) || 1;
          pushDirX = bx / bl;
          pushDirY = by / bl;
        } else if (stepMag > 0.15) {
          pushDirX = stepDx / stepMag;
          pushDirY = stepDy / stepMag;
        } else {
          pushDirX = rx / Math.max(0.5, dist);
          pushDirY = ry / Math.max(0.5, dist);
        }

        // Quasi-static scoop: expel overlap cleanly + track stroke directly
        const minClear = thumbR + b.baseR * 0.58;
        const overlap = Math.max(0, minClear - dist);
        const dragAlong = Math.max(0, stepDx * pushDirX + stepDy * pushDirY);
        const move = overlap * 0.48 + dragAlong * 0.86 * (0.5 + 0.5 * penetration);

        b.targetX += pushDirX * move;
        b.targetY += pushDirY * move;

        b.axisX = pushDirX;
        b.axisY = pushDirY;
        b.squash = clamp(b.squash * 0.65 + penetration * 0.46, -0.5, 0.46);
        b.pressure = clamp(Math.max(b.pressure, penetration * 0.92), 0, 1);
        b.centerFlat *= 0.72;
      }
    }

    if (pushedAny && totalDist > 0.8) {
      this.audio.updateSqueegee(totalDist * 30);
    }
  }

  _performTear(st, worldPtr) {
    if (this.stickers.length >= 10) return false;
    const split = splitStickerTexturesForTear(
      st.texData,
      st.peelDirX,
      st.peelDirY,
      st.fold,
      st.w,
      st.h
    );
    if (!split) return false;

    const { tornData, stuckData } = split;
    const idx = this.stickers.indexOf(st);
    if (idx === -1) return false;

    this.tearCounter++;
    const tornId = `${st.baseId}~tear${this.tearCounter}`;

    st.texData = stuckData;
    st.mode = 'stuck';
    st.peelActive = false;
    st.foldVel = 0;
    st.bubbles = [];
    this.renderer.uploadStickerTextures(st.id, stuckData.frontCanvas, stuckData.maskPixels, stuckData.width, stuckData.height);

    const torn = new StickerEntity(st.spec, tornData, window.innerWidth, window.innerHeight, this.scene.size, tornId);
    torn.name = `${st.spec.name} (撕片 ${this.tearCounter})`;
    torn.materialKey = st.materialKey;
    torn.finishKey = st.finishKey;
    torn.cut = st.cut;
    torn.borderColor = st.borderColor;
    torn.mat = { ...st.mat };
    torn.holo = { ...st.holo };
    torn.w = st.w;
    torn.h = st.h;
    torn.x = st.x;
    torn.y = st.y;
    torn.rot = st.rot;
    torn.adhesive = Math.max(0.25, st.adhesive - this.scene.fatigue);
    torn.dust = st.dust;
    torn.mode = 'held';
    torn.peelActive = false;
    torn.z = 18;
    torn.zTarget = 62 + torn.w * 0.08 + torn.mat.thickness * 3.0;
    torn.zVel = 240;
    torn.pivotX = clamp(this.grabLocal.x, -torn.w * 0.35, torn.w * 0.35);
    torn.pivotY = clamp(this.grabLocal.y, -torn.h * 0.35, torn.h * 0.35);

    this.renderer.uploadStickerTextures(torn.id, tornData.frontCanvas, tornData.maskPixels, tornData.width, tornData.height);
    this.stickers.push(torn);

    this.active = torn;
    this.grabOffset = { x: torn.x - worldPtr.x, y: torn.y - worldPtr.y };
    this.heldTargetPos = { x: torn.x, y: torn.y };

    this.audio.stopPeel();
    this.audio.playTear();
    haptic([10, 18, 12]);

    if (this.onStickersMutated) this.onStickersMutated(torn);
    return true;
  }

  _bindEvents() {
    const el = this.canvas;

    el.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      this.audio.unlock();
      const isTouch = e.pointerType === 'touch';
      if (isTouch) this.isTouchDevice = true;

      const w = this._toWorld(e.clientX, e.clientY);
      this.activePointers.set(e.pointerId, { x: w.x, y: w.y, clientX: e.clientX, clientY: e.clientY });

      // Second finger placed while holding a sticker -> enable two-finger twist rotation!
      if (this.activePointers.size === 2 && this.active && this.active.mode === 'held') {
        const pts = [...this.activePointers.values()];
        this.prevTwistAngle = Math.atan2(pts[1].y - pts[0].y, pts[1].x - pts[0].x);
        return;
      }

      // Ignore extra fingers if already interacting with a primary finger
      if (this.primaryPointerId !== null && this.primaryPointerId !== e.pointerId) return;

      this.pointer.x = w.x;
      this.pointer.y = w.y;
      this.pointer.clientX = e.clientX;
      this.pointer.clientY = e.clientY;
      this.pointer.down = true;
      this.pointer.inside = true;

      const found = this._hitTopSticker(w.x, w.y, isTouch);
      if (!found) {
        this.active = null;
        this.bubbleTarget = null;
        this.primaryPointerId = null;
        return;
      }

      const { sticker: st, hit } = found;
      if (!this._hasStickerAbove(st)) {
        this._bringToFront(st);
      }
      if (this.onSelectSticker) this.onSelectSticker(st);

      // Zone 1: Tapping directly on/beside a trapped air bubble -> bubble-push mode
      if (st.mode === 'stuck' && st.bubbles.some((b) => !b.escaping)) {
        const nearBubble = this._findNearbyBubble(st, hit.local, isTouch ? 28 : 18);
        if (nearBubble) {
          this.primaryPointerId = e.pointerId;
          try { el.setPointerCapture(e.pointerId); } catch { /* ignore */ }
          this.bubbleTarget = st;
          this.active = null;
          this.prevBubbleLocal = { ...hit.local };
          this._pushBubblesSwept(st, hit.local, hit.local, isTouch);
          el.style.cursor = 'pointer';
          return;
        }
      }

      // Zone 3: Pressing deep in the center of a stuck sticker (outside the peelable edge ring)
      // -> plays a tactile pat/press tap; if bubbles exist on this sticker, lets you rub to push them
      // without jankily starting a peel from an invisible far edge!
      if (!hit.inEdgeZone) {
        this.audio.playTap(0.32, st.mat.gloss);
        haptic(4);
        if (st.mode === 'stuck' && st.bubbles.some((b) => !b.escaping)) {
          this.primaryPointerId = e.pointerId;
          try { el.setPointerCapture(e.pointerId); } catch { /* ignore */ }
          this.bubbleTarget = st;
          this.active = null;
          this.prevBubbleLocal = { ...hit.local };
          el.style.cursor = 'pointer';
        } else {
          this.active = null;
          this.bubbleTarget = null;
          this.primaryPointerId = null;
        }
        return;
      }

      // Zone 2: Edge Peel Zone (`-outerTol <= signedDistPx <= edgeBandPx`)
      // Anchor peel cleanly to the snapped die-cut edge point so ear tips & outer edges never miss!
      this.primaryPointerId = e.pointerId;
      try { el.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      this.active = st;
      this.bubbleTarget = null;
      this.grabLocal = { ...hit.edgeAnchor };
      this.grabStartWorld = { ...w };
      this.peelDirLocked = false;

      const toCenterLen = Math.hypot(-hit.edgeAnchor.x, -hit.edgeAnchor.y) || 1;
      const cx = -hit.edgeAnchor.x / toCenterLen;
      const cy = -hit.edgeAnchor.y / toCenterLen;
      let ix = hit.inwardDirX * 0.6 + cx * 0.4;
      let iy = hit.inwardDirY * 0.6 + cy * 0.4;
      const ilen = Math.hypot(ix, iy) || 1;
      ix /= ilen;
      iy /= ilen;

      st.mode = 'peel';
      st.peelActive = true;
      st.peelDirX = ix;
      st.peelDirY = iy;
      st.targetDirX = ix;
      st.targetDirY = iy;

      const ext = st.computeExtentAlong(st.peelDirX, st.peelDirY);
      st.minS = ext.minS;
      st.maxS = ext.maxS;
      // Start fold cleanly right at the grabbed contour (zero dead-zone on concave notches)
      const grabS0 = this.grabLocal.x * ix + this.grabLocal.y * iy;
      const startFold = clamp(grabS0 - 2, ext.minS + 2, ext.minS + Math.max(18, (ext.maxS - ext.minS) * 0.25));
      st.fold = startFold;
      st.targetFold = startFold;
      st.foldVel = 0;
      st.maxFoldReached = st.fold;
      st.isPinned = false;
      this.lastResidueFold = st.fold;

      this.audio.playTap(0.28, st.mat.gloss);
      haptic(6);
      el.style.cursor = 'grabbing';

      if (!this.hasPeeledOnce) {
        this.hasPeeledOnce = true;
        if (this.onFirstPeel) this.onFirstPeel();
      }
    });

    window.addEventListener('pointermove', (e) => {
      const w = this._toWorld(e.clientX, e.clientY);
      const isTouch = e.pointerType === 'touch';

      if (this.activePointers.has(e.pointerId)) {
        this.activePointers.set(e.pointerId, { x: w.x, y: w.y, clientX: e.clientX, clientY: e.clientY });
      }

      // Two-finger twist rotation while holding a sticker
      if (this.activePointers.size >= 2 && this.active && this.active.mode === 'held') {
        const pts = [...this.activePointers.values()];
        const angle = Math.atan2(pts[1].y - pts[0].y, pts[1].x - pts[0].x);
        if (this.prevTwistAngle !== null) {
          let delta = angle - this.prevTwistAngle;
          if (delta > Math.PI) delta -= Math.PI * 2;
          if (delta < -Math.PI) delta += Math.PI * 2;
          this.active.rot += delta;
        }
        this.prevTwistAngle = angle;
      }

      // Ignore secondary finger moves for primary translation/peel
      if (this.primaryPointerId !== null && e.pointerId !== this.primaryPointerId) return;

      const dx = w.x - this.pointer.x;
      const dy = w.y - this.pointer.y;
      this.pointer.vx = this.pointer.vx * 0.5 + dx * 32;
      this.pointer.vy = this.pointer.vy * 0.5 + dy * 32;
      this.pointer.x = w.x;
      this.pointer.y = w.y;
      this.pointer.clientX = e.clientX;
      this.pointer.clientY = e.clientY;
      this.pointer.inside = true;

      if (this.bubbleTarget) {
        const st = this.bubbleTarget;
        const local = st.worldToLocal(w.x, w.y);
        this._pushBubblesSwept(st, this.prevBubbleLocal, local, isTouch);
        this.prevBubbleLocal = local;
        el.style.cursor = 'pointer';
        return;
      }

      if (!this.active) {
        if (this.pointer.down && this.scene.residue) {
          this.residue.rub(e.clientX, e.clientY, this.pointer.vx, this.pointer.vy, this._isDarkTheme());
        }
        if (!isTouch) {
          const hover = this._hitTopSticker(w.x, w.y, false);
          if (hover) {
            const { sticker: st, hit } = hover;
            if (st.mode === 'stuck' && this._findNearbyBubble(st, hit.local, 16)) {
              el.style.cursor = 'pointer';
            } else if (hit.inEdgeZone) {
              el.style.cursor = 'grab';
            } else {
              el.style.cursor = 'default';
            }
          } else {
            el.style.cursor = 'default';
          }
        }
        return;
      }

      const st = this.active;
      if (st.mode === 'held') {
        this.heldTargetPos.x = w.x + this.grabOffset.x;
        this.heldTargetPos.y = w.y + this.grabOffset.y;
      }
    });

    const onRelease = (e) => {
      this.activePointers.delete(e.pointerId);
      if (this.activePointers.size < 2) {
        this.prevTwistAngle = null;
      }

      // If a secondary finger lifted while primary still holds the sticker, keep holding!
      if (this.primaryPointerId !== null && e.pointerId !== this.primaryPointerId) {
        return;
      }

      this.primaryPointerId = null;
      this.pointer.down = false;
      if (e.pointerType === 'touch') {
        this.pointer.inside = false;
      }
      this.audio.stopPeel();

      if (this.bubbleTarget) {
        this.bubbleTarget = null;
        try { el.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
        el.style.cursor = 'grab';
        return;
      }

      if (!this.active) return;

      const st = this.active;
      this.active = null;
      el.style.cursor = 'grab';
      try { el.releasePointerCapture(e.pointerId); } catch { /* ignore */ }

      if (st.mode === 'peel') {
        const span = Math.max(20, st.maxS - st.minS);
        const depthFrac = (st.maxFoldReached - st.minS) / span;
        if (depthFrac > 0.16 && st.mat.crease > 0.1) {
          const maxMemDeg = Math.min(24, st.mat.memory);
          const creaseAngleDeg = maxMemDeg * clamp(depthFrac * 1.05, 0.22, 1.0) * st.mat.crease;
          const creaseAngleRad = (creaseAngleDeg * Math.PI) / 180;
          if (creaseAngleRad > 0.015) {
            const existingIdx = st.creases.findIndex(
              (c) => (c.dx * st.peelDirX + c.dy * st.peelDirY) > 0.82
            );
            const nextCrease = {
              dx: st.peelDirX,
              dy: st.peelDirY,
              fold: st.maxFoldReached,
              angle: creaseAngleRad,
              radius: Math.max(3.0, st.mat.radius * 0.9),
            };
            if (existingIdx !== -1) {
              st.creases[existingIdx] = nextCrease;
            } else {
              st.creases.push(nextCrease);
              if (st.creases.length > 5) st.creases.shift();
            }
          }
        }
        st.mode = 'settle';
      } else if (st.mode === 'held') {
        // Natural graceful drop: glides smoothly down to table with subtle inherited drift,
        // touching down smoothly without any jarring mid-air fold snap!
        st.mode = 'drop';
        st.dropTouchedDown = false;
        st.peelActive = false;
        st.zVel = -60;
      }
    };

    window.addEventListener('pointerup', onRelease);
    window.addEventListener('pointercancel', onRelease);
    window.addEventListener('pointerleave', () => {
      this.pointer.inside = false;
    });

    window.addEventListener('wheel', (e) => {
      if (this.active && this.active.mode === 'held') {
        e.preventDefault();
        this.active.omega += Math.sign(e.deltaY) * 1.8;
      }
    }, { passive: false });

    window.addEventListener('keydown', (e) => {
      this.keys.add(e.key.toLowerCase());
    });
    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.key.toLowerCase());
    });
  }

  /**
   * Frame-rate-independent active peel update using exact fingertip inverse kinematics.
   */
  _stepActivePeel(st, dt) {
    const ptrLocal = st.worldToLocal(this.pointer.x, this.pointer.y);
    const dragLx = ptrLocal.x - this.grabLocal.x;
    const dragLy = ptrLocal.y - this.grabLocal.y;
    const dragDist = Math.hypot(dragLx, dragLy);

    // Smoothly align peel direction with the user's actual drag direction
    if (dragDist > 3.5) {
      let wantDx = dragLx / dragDist;
      let wantDy = dragLy / dragDist;

      // Ensure pulling slightly outward away from the sticker center gently reflects inward
      // instead of stalling the peel at zero progress
      const tcLen = Math.hypot(-this.grabLocal.x, -this.grabLocal.y) || 1;
      const toCx = -this.grabLocal.x / tcLen;
      const toCy = -this.grabLocal.y / tcLen;
      const inwardDot = wantDx * toCx + wantDy * toCy;
      if (inwardDot < -0.2) {
        wantDx = wantDx * 0.35 + toCx * 0.65;
        wantDy = wantDy * 0.35 + toCy * 0.65;
        const wl = Math.hypot(wantDx, wantDy) || 1;
        wantDx /= wl;
        wantDy /= wl;
      }

      const peelFrac = clamp((st.fold - st.minS) / Math.max(1, st.maxS - st.minS), 0, 1);

      if (!this.peelDirLocked && dragDist > 5) {
        st.targetDirX = wantDx;
        st.targetDirY = wantDy;
        this.peelDirLocked = true;
      } else {
        const follow = 0.25 + 0.55 * (1 - peelFrac);
        st.targetDirX = st.targetDirX * (1 - follow) + wantDx * follow;
        st.targetDirY = st.targetDirY * (1 - follow) + wantDy * follow;
        const tl = Math.hypot(st.targetDirX, st.targetDirY) || 1;
        st.targetDirX /= tl;
        st.targetDirY /= tl;
      }
    }

    // Smoothly rotate peelDir toward targetDir (frame-rate independent)
    const dirLerp = 1 - Math.exp(-dt * 18);
    let ndx = st.peelDirX + (st.targetDirX - st.peelDirX) * dirLerp;
    let ndy = st.peelDirY + (st.targetDirY - st.peelDirY) * dirLerp;
    const nlen = Math.hypot(ndx, ndy) || 1;
    st.peelDirX = ndx / nlen;
    st.peelDirY = ndy / nlen;

    const ext = st.computeExtentAlong(st.peelDirX, st.peelDirY);
    st.minS = ext.minS;
    st.maxS = ext.maxS;

    // Exact inverse kinematics: solve `fold` so the grabbed point tracks directly under cursor!
    const grabS = this.grabLocal.x * st.peelDirX + this.grabLocal.y * st.peelDirY;
    const ptrS = ptrLocal.x * st.peelDirX + ptrLocal.y * st.peelDirY;
    const angleRad = (st.mat.angle * Math.PI) / 180;
    const effectiveTack = st.mat.tack * st.adhesive;

    // Subtle initial tack breakaway tension on the very first few pixels
    const rawPull = Math.max(0, ptrS - grabS);
    const breakaway = effectiveTack * 7.5;
    const adjustedPull = rawPull <= breakaway
      ? rawPull * 0.45
      : breakaway * 0.45 + (rawPull - breakaway);

    let desiredFold = solveFoldForFingertip(
      grabS,
      grabS + adjustedPull,
      st.minS,
      st.mat.radius,
      angleRad
    );

    // Overlap pinning check
    const pinLimitS = this._computePinLimitS(st);
    const isPinned = Number.isFinite(pinLimitS) && desiredFold > pinLimitS;
    st.isPinned = isPinned;
    if (isPinned) {
      const excess = desiredFold - pinLimitS;
      desiredFold = pinLimitS + Math.tanh(excess / 18) * 7.5;
    }

    // Tight, responsive critically-damped tracking (feels locked to finger, zero mushy lag)
    const trackRate = 34 - effectiveTack * 10; // ~24..34 /s
    const prevFold = st.fold;
    st.fold += (desiredFold - st.fold) * (1 - Math.exp(-dt * trackRate));
    st.foldVel = (st.fold - prevFold) / Math.max(0.004, dt);
    st.maxFoldReached = Math.max(st.maxFoldReached, st.fold);

    // Peeling past trapped bubbles pops them cleanly
    for (let i = st.bubbles.length - 1; i >= 0; i--) {
      const b = st.bubbles[i];
      const bs = b.x * st.peelDirX + b.y * st.peelDirY;
      if (bs < st.fold + b.r * 0.5) {
        st.bubbles.splice(i, 1);
        this.audio.playPuff();
      }
    }

    this.audio.updatePeel(Math.abs(st.foldVel), st.mat.gloss, effectiveTack);

    // Deposit faint adhesive residue streaks along peel front
    if (this.scene.residue && st.fold - this.lastResidueFold > 18) {
      this.lastResidueFold = st.fold;
      const perpX = -st.peelDirY;
      const perpY = st.peelDirX;
      const spread = (Math.random() - 0.5) * Math.min(st.w, st.h) * 0.36;
      const lx = st.peelDirX * st.fold + perpX * spread;
      const ly = st.peelDirY * st.fold + perpY * spread;
      const wp = st.localToWorld(lx, ly);
      this.residue.stamp(wp.x, wp.y, 16 + Math.random() * 14, effectiveTack, this._isDarkTheme());
    }

    // Paper fast-pull tearing
    const span = Math.max(20, st.maxS - st.minS);
    const peelFrac = (st.fold - st.minS) / span;
    const tearAbility = st.mat.tear || 0;
    if (tearAbility > 0.05 && peelFrac > 0.22 && peelFrac < 0.78) {
      const speedMag = Math.hypot(this.pointer.vx, this.pointer.vy);
      const tearThreshold = 1320 - tearAbility * 760;
      const yankWhilePinned = isPinned && (desiredFold - pinLimitS) > 6.2 && rawPull > 85;
      if (speedMag > tearThreshold || yankWhilePinned) {
        if (this._performTear(st, { x: this.pointer.x, y: this.pointer.y })) return;
      }
    }

    // Smooth buoyant detach into mid-air once peeled past 86%
    if (!isPinned && st.fold >= st.minS + span * 0.86) {
      this._bringToFront(st);
      st.mode = 'held';
      // Keep peelActive = true briefly so the sticker smoothly uncurls in mid-air over ~0.14s!
      st.peelActive = true;
      st.foldVel = -980;
      st.z = 16;
      st.zTarget = 64 + st.w * 0.08 + st.mat.thickness * 3.0;
      st.zVel = 260;

      st.pivotX = clamp(this.grabLocal.x, -st.w * 0.32, st.w * 0.32);
      st.pivotY = clamp(this.grabLocal.y, -st.h * 0.32, st.h * 0.32);
      st.bubbles = [];

      // Keep sticker anchored smoothly where the user is pulling (gentle shift toward cursor)
      this.grabOffset = { x: st.x - this.pointer.x, y: st.y - this.pointer.y };
      // Limit extreme offset so the detached sticker feels naturally held near the fingertips
      const maxOff = Math.min(st.w, st.h) * 0.36;
      const offLen = Math.hypot(this.grabOffset.x, this.grabOffset.y);
      if (offLen > maxOff) {
        this.grabOffset.x = (this.grabOffset.x / offLen) * maxOff;
        this.grabOffset.y = (this.grabOffset.y / offLen) * maxOff;
      }
      this.heldTargetPos = { x: this.pointer.x + this.grabOffset.x, y: this.pointer.y + this.grabOffset.y };

      st.adhesive = Math.max(0.25, st.adhesive - this.scene.fatigue);
      this.audio.stopPeel();
      this.audio.playPop(st.materialKey === 'foil' ? 1.18 : 0.96);
      haptic(12);
    }
  }

  _stepBubbles(st, dt) {
    if (st.bubbles.length === 0) return;

    const posFollow = 1 - Math.exp(-dt * 32);
    const shapeRelax = 1 - Math.exp(-dt * 12);

    for (let i = st.bubbles.length - 1; i >= 0; i--) {
      const b = st.bubbles[i];
      if (b.escaping) {
        b.axisX = b.escapeDirX;
        b.axisY = b.escapeDirY;
        b.squash = b.squash + (-0.68 - b.squash) * (1 - Math.exp(-dt * 18));
        b.x += b.escapeDirX * 78 * dt;
        b.y += b.escapeDirY * 78 * dt;
        b.h *= Math.exp(-dt * 13);
        b.r *= Math.exp(-dt * 9.5);
        if (b.h < 0.10 || b.r < 1.8) {
          st.bubbles.splice(i, 1);
        }
        continue;
      }

      b.x += (b.targetX - b.x) * posFollow;
      b.y += (b.targetY - b.y) * posFollow;

      const edge = st.queryEdgeInfo(b.x, b.y);
      const nearEdgeFactor = clamp(1 - (edge.edgeDistPx - b.baseR * 0.45) / (b.baseR * 0.85), 0, 1);

      if (!edge.inside || edge.edgeDistPx <= b.baseR * 0.48) {
        b.escaping = true;
        b.escapeDirX = edge.outDirX;
        b.escapeDirY = edge.outDirY;
        this.audio.playPuff();
        haptic(6);
        continue;
      }

      if (nearEdgeFactor > 0.05) {
        b.axisX = b.axisX * (1 - nearEdgeFactor * 0.5) + edge.outDirX * (nearEdgeFactor * 0.5);
        b.axisY = b.axisY * (1 - nearEdgeFactor * 0.5) + edge.outDirY * (nearEdgeFactor * 0.5);
        const al = Math.hypot(b.axisX, b.axisY) || 1;
        b.axisX /= al;
        b.axisY /= al;
        const neckSquash = -nearEdgeFactor * 0.44;
        b.squash += (neckSquash - b.squash) * shapeRelax;
      } else {
        b.squash += (0 - b.squash) * shapeRelax;
      }

      b.pressure *= Math.exp(-dt * 12);
      b.centerFlat *= Math.exp(-dt * 10);

      const targetR = b.baseR * (1 + b.centerFlat * 0.16 - b.pressure * 0.04);
      const targetH = b.baseH * (1 + b.pressure * 0.22 - b.centerFlat * 0.52) * (1 - nearEdgeFactor * 0.22);
      b.r += (targetR - b.r) * (1 - Math.exp(-dt * 18));
      b.h += (targetH - b.h) * (1 - Math.exp(-dt * 18));
    }

    // Coalesce colliding bubbles smoothly
    for (let i = 0; i < st.bubbles.length; i++) {
      const a = st.bubbles[i];
      if (a.escaping) continue;
      for (let j = st.bubbles.length - 1; j > i; j--) {
        const b = st.bubbles[j];
        if (b.escaping) continue;
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (d < (a.baseR + b.baseR) * 0.68) {
          const areaA = a.baseR * a.baseR;
          const areaB = b.baseR * b.baseR;
          const total = areaA + areaB;
          const mx = (a.x * areaA + b.x * areaB) / total;
          const my = (a.y * areaA + b.y * areaB) / total;
          a.x = mx;
          a.y = my;
          a.targetX = mx;
          a.targetY = my;
          a.baseR = Math.min(28, Math.sqrt(total) * 0.90);
          a.baseH = Math.min(6.4, Math.max(a.baseH, b.baseH) + 0.5);
          a.pressure = Math.min(1, Math.max(a.pressure, b.pressure) + 0.35);
          st.bubbles.splice(j, 1);
          this.audio.playPuff();
        }
      }
    }
  }

  step(dt) {
    const clampedDt = Math.min(dt, 0.033);
    this.elapsed += clampedDt;
    const halfW = window.innerWidth * 0.5 - 32;
    const halfH = window.innerHeight * 0.5 - 32;

    // Decay pointer velocity smoothly between move events
    const ptrDecay = Math.exp(-clampedDt * 14);
    this.pointer.vx *= ptrDecay;
    this.pointer.vy *= ptrDecay;

    // On touch devices with no hover cursor, gently drift virtual studio light (or follow gyro tilt!)
    // so Chrome Holo Foil & Glitter Vinyl come alive with subtle shimmering rainbows on phones!
    if (this.isTouchDevice && !this.pointer.down) {
      if (this.gyro.active) {
        this.pointer.x = this.gyro.gx * window.innerWidth * 0.45;
        this.pointer.y = this.gyro.gy * window.innerHeight * 0.45;
      } else {
        this.pointer.x = Math.sin(this.elapsed * 0.65) * window.innerWidth * 0.34;
        this.pointer.y = Math.cos(this.elapsed * 0.48) * window.innerHeight * 0.24;
      }
    }

    for (const st of this.stickers) {
      // Smooth virtual pointer light & holographic diffraction glint
      let targetLight;
      if (this.pointer.inside || this.pointer.down) {
        const dist = st.distToBounds(this.pointer.x, this.pointer.y);
        targetLight = 1.0 - smoothstep(25, 330, dist);
      } else if (this.isTouchDevice) {
        targetLight = this.gyro.active ? 0.85 : 0.62;
      } else {
        targetLight = 0.0;
      }
      const lightLerp = 1 - Math.exp(-clampedDt * 11);
      st.lightLevel += (targetLight - st.lightLevel) * lightLerp;

      const dx = this.pointer.x - st.x;
      const dy = this.pointer.y - st.y;
      const gyroGlint = this.gyro.active ? (this.gyro.gx * 1.15 + this.gyro.gy * 0.85) * st.holo.response : 0;
      const ptrGlint = (dx * 0.8 + dy * 0.5) * 0.0044 * st.holo.response * st.lightLevel;
      const tiltGlint = (st.tiltX * 1.7 + st.tiltY * 1.2);
      st.targetGlint = ptrGlint + tiltGlint + gyroGlint;
      st.glint += (st.targetGlint - st.glint) * (1 - Math.exp(-clampedDt * 13));

      this._stepBubbles(st, clampedDt);

      if (st.mode === 'peel' && st === this.active) {
        this._stepActivePeel(st, clampedDt);
      } else if (st.mode === 'settle') {
        // Material-tuned damped harmonic spring snap-back
        const stiffness = 62 + st.mat.spring * 400;
        const critical = 2 * Math.sqrt(stiffness);
        const damping = critical * (1.02 - st.mat.bounce * 0.66);
        const disp = st.fold - st.minS;
        const accel = -stiffness * disp - damping * st.foldVel;
        st.foldVel += accel * clampedDt;
        st.fold += st.foldVel * clampedDt;

        if (st.fold < st.minS) {
          st.fold = st.minS;
          if (Math.abs(st.foldVel) > 42 && st.mat.bounce > 0.04) {
            st.foldVel = -st.foldVel * st.mat.bounce * 0.56;
            this.audio.playTap(clamp(Math.abs(st.foldVel) / 400, 0.14, 0.72), st.mat.gloss);
          } else {
            st.foldVel = 0;
            st.peelActive = false;
            st.mode = 'stuck';
            this.audio.playTap(0.45, st.mat.gloss);
          }
        } else if (Math.abs(disp) < 0.6 && Math.abs(st.foldVel) < 8) {
          st.fold = st.minS;
          st.foldVel = 0;
          st.peelActive = false;
          st.mode = 'stuck';
        }
      } else if (st.mode === 'held') {
        if (this.scene.dust) {
          st.dust = Math.min(1.0, st.dust + clampedDt * 0.055);
        }

        // Smooth elastic uncurl right after detaching from desk!
        if (st.peelActive) {
          const uncurlStiff = 260 + st.mat.spring * 380;
          const uncurlDamp = 2 * Math.sqrt(uncurlStiff) * 0.86;
          const d = st.fold - st.minS;
          st.foldVel += (-uncurlStiff * d - uncurlDamp * st.foldVel) * clampedDt;
          st.fold += st.foldVel * clampedDt;
          if (st.fold <= st.minS + 0.8) {
            st.fold = st.minS;
            st.foldVel = 0;
            st.peelActive = false;
          }
        }

        // Smooth spring lift to floating height
        const zStiff = 220;
        const zDamp = 2 * Math.sqrt(zStiff) * 0.78;
        st.zVel += (zStiff * (st.zTarget - st.z) - zDamp * st.zVel) * clampedDt;
        st.z = Math.max(8, st.z + st.zVel * clampedDt);

        // Silky high-responsiveness position follow with subtle aerodynamic weight
        const follow = 1 - Math.exp(-clampedDt * 28);
        const prevX = st.x;
        const prevY = st.y;
        st.x = clamp(st.x + (this.heldTargetPos.x - st.x) * follow, -halfW, halfW);
        st.y = clamp(st.y + (this.heldTargetPos.y - st.y) * follow, -halfH, halfH);

        const instVx = (st.x - prevX) / Math.max(0.004, clampedDt);
        const instVy = (st.y - prevY) / Math.max(0.004, clampedDt);
        st.vx += (instVx - st.vx) * (1 - Math.exp(-clampedDt * 18));
        st.vy += (instVy - st.vy) * (1 - Math.exp(-clampedDt * 18));

        // Natural pendulum lever-arm torque when swinging held sticker
        const torque = (st.pivotX * (instVy - st.vy) - st.pivotY * (instVx - st.vx)) * 0.000018;
        st.omega = clamp(st.omega + torque, -4.5, 4.5);

        // Graceful aerodynamic 3D tilt driven by drag velocity
        const targetTiltX = clamp(st.vx * 0.00038, -0.32, 0.32);
        const targetTiltY = clamp(-st.vy * 0.00038, -0.32, 0.32);
        const tLerp = 1 - Math.exp(-clampedDt * 14);
        st.tiltX += (targetTiltX - st.tiltX) * tLerp;
        st.tiltY += (targetTiltY - st.tiltY) * tLerp;

        if (this.keys.has('q') || this.keys.has('arrowleft')) st.rot -= clampedDt * 2.3;
        if (this.keys.has('e') || this.keys.has('arrowright')) st.rot += clampedDt * 2.3;

        st.rot += st.omega * clampedDt;
        st.omega *= Math.exp(-clampedDt * 7.5);
      } else if (st.mode === 'drop') {
        // Gentle inherited glide & gravity touchdown (zero harsh fold flash!)
        const driftDrag = Math.exp(-clampedDt * 9.5);
        st.x = clamp(st.x + st.vx * clampedDt * 0.25, -halfW, halfW);
        st.y = clamp(st.y + st.vy * clampedDt * 0.25, -halfH, halfH);
        st.vx *= driftDrag;
        st.vy *= driftDrag;
        st.rot += st.omega * clampedDt * 0.5;
        st.omega *= Math.exp(-clampedDt * 10);

        st.zVel -= 1850 * clampedDt;
        st.z += st.zVel * clampedDt;

        const tLerp = 1 - Math.exp(-clampedDt * 18);
        st.tiltX += (0 - st.tiltX) * tLerp;
        st.tiltY += (0 - st.tiltY) * tLerp;

        if (st.z <= 0) {
          st.z = 0;
          st.zVel = 0;
          st.tiltX = 0;
          st.tiltY = 0;
          st.vx = 0;
          st.vy = 0;
          st.omega = 0;
          st.peelActive = false;
          st.mode = 'stuck';
          this.audio.playTap(0.72, st.mat.gloss);

          // Spawn trapped air bubbles cleanly upon real touchdown
          if (this.scene.bubbles && Math.random() < 0.85) {
            const count = 1 + (Math.random() < 0.5 ? 1 : 0);
            st.spawnBubbles(count);
          }
        }
      } else if (st.mode === 'stuck') {
        st.tiltX *= 0.82;
        st.tiltY *= 0.82;
        st.z = 0;
      }
    }

    this.residue.step(clampedDt);
  }
}
