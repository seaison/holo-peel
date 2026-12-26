/**
 * Sticker State, Hit-Testing, Cylindrical Peel Physics, Spring Settle,
 * Mid-Air 3D Hold/Spin, Crease Memory, Squash-Stretch Push-to-Edge Air Bubbles,
 * Overlap Pinning, and Fast-Pull Paper Tearing.
 */

import { MATERIALS, splitStickerTexturesForTear } from './presets.js';

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function smoothstep(e0, e1, x) {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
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

    // Keep inner artwork at constant on-screen width regardless of die-cut border padding
    const padRatio = texData.artWidth ? texData.width / texData.artWidth : 1;
    this.baseWidth = (spec.artWidth || spec.width || 200) * padRatio;
    this.aspect = texData.aspect;
    this.w = this.baseWidth * sceneSize;
    this.h = this.w * this.aspect;

    this.x = spec.at[0] * viewportW;
    this.y = spec.at[1] * viewportH;
    this.rot = (spec.rot * Math.PI) / 180;
    this.z = 0;

    this.tiltX = 0;
    this.tiltY = 0;
    this.pivotX = 0;
    this.pivotY = 0;

    this.vx = 0;
    this.vy = 0;
    this.omega = 0;

    this.mode = 'stuck';

    this.peelActive = false;
    this.peelDirX = 1;
    this.peelDirY = 0;
    this.fold = -this.w * 0.5;
    this.foldVel = 0;
    this.minS = -this.w * 0.5;
    this.maxS = this.w * 0.5;
    this.maxFoldReached = -this.w * 0.5;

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
    this.x = this.spec.at[0] * viewportW;
    this.y = this.spec.at[1] * viewportH;
    this.rot = (this.spec.rot * Math.PI) / 180;
    this.z = 0;
    this.tiltX = 0;
    this.tiltY = 0;
    this.vx = 0;
    this.vy = 0;
    this.omega = 0;
    this.mode = 'stuck';
    this.peelActive = false;
    this.fold = -this.w * 0.5;
    this.foldVel = 0;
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
      const lx = (Math.random() - 0.5) * this.w * 0.56;
      const ly = (Math.random() - 0.5) * this.h * 0.56;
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

      this.bubbles.push({
        x: lx,
        y: ly,
        targetX: lx,
        targetY: ly,
        r: 15 + Math.random() * 7,
        baseR: 15 + Math.random() * 7,
        h: 4.2 + Math.random() * 1.2,
        baseH: 4.2 + Math.random() * 1.2,
        // Squeeze frame: axisX/Y points along push direction; squash > 0 flattens along push & widens perpendicular
        axisX: 1,
        axisY: 0,
        squash: 0,        // positive = pressed flat against thumb (wider perpendicular); negative = elongated toward edge
        pressure: 0,      // 0..1 active thumb pressure (volume-conserving bulge or center flatten)
        centerFlat: 0,    // 0..1 flattened when thumb presses straight down on top of bubble
        escaping: false,
        escapeDirX: info.outDirX,
        escapeDirY: info.outDirY,
      });
      added++;
    }
  }

  hitTest(wx, wy) {
    const local = this.worldToLocal(wx, wy);
    const u = local.x / this.w + 0.5;
    const v = local.y / this.h + 0.5;
    if (u < 0 || u > 1 || v < 0 || v > 1) return null;

    const hit = this.texData.hit;
    const gx = clamp(Math.floor(u * hit.w), 0, hit.w - 1);
    const gy = clamp(Math.floor(v * hit.h), 0, hit.h - 1);
    const idx = gy * hit.w + gx;
    if (hit.alpha[idx] < 0.35) return null;

    const x0 = Math.max(0, gx - 1);
    const x1 = Math.min(hit.w - 1, gx + 1);
    const y0 = Math.max(0, gy - 1);
    const y1 = Math.min(hit.h - 1, gy + 1);
    let nx = hit.edgeDist[gy * hit.w + x1] - hit.edgeDist[gy * hit.w + x0];
    let ny = hit.edgeDist[y1 * hit.w + gx] - hit.edgeDist[y0 * hit.w + gx];
    const len = Math.hypot(nx, ny);
    if (len > 0.01) {
      nx /= len;
      ny /= len;
    } else {
      const cl = Math.hypot(-local.x, -local.y) || 1;
      nx = -local.x / cl;
      ny = -local.y / cl;
    }

    const edgeDistPx = (hit.edgeDist[idx] / hit.w) * this.w;
    return { local, edgeDistPx, inwardDirX: nx, inwardDirY: ny };
  }

  computeExtentAlong(dx, dy) {
    const hit = this.texData.hit;
    let minS = Infinity;
    let maxS = -Infinity;
    for (let y = 0; y < hit.h; y += 2) {
      const ly = ((y + 0.5) / hit.h - 0.5) * this.h;
      for (let x = 0; x < hit.w; x += 2) {
        if (hit.alpha[y * hit.w + x] > 0.35) {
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
    this.thumbLocal = { x: 0, y: 0, active: false };

    this.grabLocal = { x: 0, y: 0 };
    this.grabStartWorld = { x: 0, y: 0 };
    this.grabOffset = { x: 0, y: 0 };
    this.lastResidueFold = 0;
    this.hasPeeledOnce = false;
    this.tearCounter = 0;
    this.keys = new Set();

    this._bindEvents();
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

  _hitTopSticker(wx, wy) {
    for (let i = this.stickers.length - 1; i >= 0; i--) {
      const hit = this.stickers[i].hitTest(wx, wy);
      if (hit) return { sticker: this.stickers[i], hit };
    }
    return null;
  }

  /**
   * Computes overlap pinning limit along `st`'s current `peelDir`:
   * Any sticker higher in Z-order (`mode === 'stuck' || mode === 'settle'`) whose solid
   * silhouette overlaps `st` pins `st` down from that overlap line onward!
   */
  _computePinLimitS(st) {
    if (!this.scene.pinning) return Infinity;
    const myIdx = this.stickers.indexOf(st);
    if (myIdx === -1 || myIdx === this.stickers.length - 1) return Infinity;

    const above = [];
    for (let i = myIdx + 1; i < this.stickers.length; i++) {
      const other = this.stickers[i];
      if (other.mode === 'held') continue;
      // Quick bounding circle rejection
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

  /**
   * Checks whether sticker `st` currently has ANY overlapping sticker resting on top of it.
   */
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

  _findNearbyBubble(st, local, extraPad = 20) {
    let best = null;
    let bestDist = Infinity;
    for (const b of st.bubbles) {
      if (b.escaping) continue;
      const d = Math.hypot(local.x - b.x, local.y - b.y);
      if (d < b.r * 1.8 + extraPad && d < bestDist) {
        best = b;
        bestDist = d;
      }
    }
    return best;
  }

  /**
   * Realistic quasi-static thumb-squeegee displacement:
   * - Zero icy sliding inertia: bubbles move ONLY while physically displaced by the thumb
   *   and halt immediately when the thumb stops (adhesive seals around them).
   * - Pressing straight on a bubble center flattens & widens it slightly until you drag sideways.
   * - Pushing into a bubble's trailing edge compresses it perpendicular to the push axis
   *   (volume-conserving pressure ridge ahead of the thumb) and creeps it smoothly toward the edge.
   */
  _pushBubblesAt(st, local, dlx, dly) {
    const moveMag = Math.hypot(dlx, dly);
    const thumbR = 16;
    let pushedAny = false;

    for (const b of st.bubbles) {
      if (b.escaping) continue;

      const rx = b.targetX - local.x;
      const ry = b.targetY - local.y;
      const dist = Math.hypot(rx, ry);
      const contactR = thumbR + b.baseR * 0.92;

      if (dist >= contactR) continue;
      pushedAny = true;

      // Overlap penetration of thumb into the bubble's air pocket (0..1)
      const penetration = clamp(1 - dist / contactR, 0, 1);

      if (dist < 5.5 && moveMag < 1.2) {
        // Thumb pressing straight down on top of the bubble -> flattens & spreads slightly
        b.centerFlat = Math.min(1, b.centerFlat + 0.35);
        b.pressure = Math.max(b.pressure, 0.6);
        continue;
      }

      // Compute outward displacement normal (away from thumb, guided by drag vector)
      let pushDirX, pushDirY;
      if (dist > 1.5 && moveMag > 0.25) {
        const radX = rx / dist;
        const radY = ry / dist;
        const movX = dlx / moveMag;
        const movY = dly / moveMag;
        // Blend geometric radial exclusion with drag vector so the bubble always slips out ahead of thumb
        const bx = radX * 0.58 + movX * 0.42;
        const by = radY * 0.58 + movY * 0.42;
        const bl = Math.hypot(bx, by) || 1;
        pushDirX = bx / bl;
        pushDirY = by / bl;
      } else if (moveMag > 0.25) {
        pushDirX = dlx / moveMag;
        pushDirY = dly / moveMag;
      } else {
        pushDirX = rx / Math.max(0.5, dist);
        pushDirY = ry / Math.max(0.5, dist);
      }

      // Quasi-static adhesive creep: push out just enough to relieve thumb penetration
      // plus follow thumb travel directly (no momentum overshoot!)
      const neededOut = Math.max(0, (thumbR + b.baseR * 0.62) - dist);
      const dragAlong = Math.max(0, dlx * pushDirX + dly * pushDirY);
      const creepStep = (neededOut * 0.42 + dragAlong * 0.72) * (0.45 + 0.55 * penetration);

      b.targetX += pushDirX * creepStep;
      b.targetY += pushDirY * creepStep;

      // Update squeeze orientation: pressed flat along pushDir (wider perpendicular to thumb!)
      b.axisX = pushDirX;
      b.axisY = pushDirY;
      b.squash = clamp(b.squash * 0.55 + penetration * 0.46, -0.5, 0.48);
      b.pressure = clamp(Math.max(b.pressure, penetration * 0.95), 0, 1);
      b.centerFlat *= 0.65;
    }

    if (pushedAny && moveMag > 0.5) {
      this.audio.updateSqueegee(moveMag * 34);
    }
  }

  /**
   * Tears a Paper (or tear-enabled) sticker along a jagged fibrous curve at `st.fold`
   * into two independent StickerEntity pieces: the torn flap stays held in cursor,
   * and the remaining base stays stuck flat on the canvas!
   */
  _performTear(st, worldPtr) {
    if (this.stickers.length >= 10) return false; // cap total fragments cleanly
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

    // 1. Update original sticker in place as the remaining stuck piece
    st.texData = stuckData;
    st.mode = 'stuck';
    st.peelActive = false;
    st.foldVel = 0;
    st.bubbles = [];
    this.renderer.uploadStickerTextures(st.id, stuckData.frontCanvas, stuckData.maskPixels, stuckData.width, stuckData.height);

    // 2. Spawn torn-off half directly in held mode in the user's hand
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
    torn.z = 64 + torn.w * 0.1 + torn.mat.thickness * 3.5;
    torn.pivotX = clamp(this.grabLocal.x, -torn.w * 0.35, torn.w * 0.35);
    torn.pivotY = clamp(this.grabLocal.y, -torn.h * 0.35, torn.h * 0.35);

    this.renderer.uploadStickerTextures(torn.id, tornData.frontCanvas, tornData.maskPixels, tornData.width, tornData.height);
    this.stickers.push(torn);

    this.active = torn;
    this.grabOffset = { x: torn.x - worldPtr.x, y: torn.y - worldPtr.y };

    this.audio.stopPeel();
    this.audio.playTear();

    if (this.onStickersMutated) this.onStickersMutated(torn);
    return true;
  }

  _bindEvents() {
    const el = this.canvas;

    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      this.audio.unlock();
      const w = this._toWorld(e.clientX, e.clientY);
      this.pointer.x = w.x;
      this.pointer.y = w.y;
      this.pointer.clientX = e.clientX;
      this.pointer.clientY = e.clientY;
      this.pointer.down = true;
      this.pointer.inside = true;

      const found = this._hitTopSticker(w.x, w.y);
      if (!found) {
        this.active = null;
        this.bubbleTarget = null;
        return;
      }

      const { sticker: st, hit } = found;
      // Only bring to front immediately if NOT pinned underneath another overlapping sticker!
      if (!this._hasStickerAbove(st)) {
        this._bringToFront(st);
      }
      if (this.onSelectSticker) this.onSelectSticker(st);

      // Priority 1: Bubble push mode
      if (st.mode === 'stuck' && st.bubbles.some((b) => !b.escaping)) {
        const nearBubble = this._findNearbyBubble(st, hit.local, 22);
        const insideInterior = hit.edgeDistPx > 32;
        if (nearBubble || insideInterior) {
          el.setPointerCapture(e.pointerId);
          this.bubbleTarget = st;
          this.active = null;
          this.prevBubbleLocal = { ...hit.local };
          this.thumbLocal = { x: hit.local.x, y: hit.local.y, active: true };
          this._pushBubblesAt(st, hit.local, 0, 0);
          el.style.cursor = 'pointer';
          return;
        }
      }

      // Priority 2: Peel from edge
      el.setPointerCapture(e.pointerId);
      this.active = st;
      this.bubbleTarget = null;
      this.grabLocal = { ...hit.local };
      this.grabStartWorld = { ...w };

      st.mode = 'peel';
      st.peelActive = true;
      st.peelDirX = hit.inwardDirX;
      st.peelDirY = hit.inwardDirY;
      const ext = st.computeExtentAlong(st.peelDirX, st.peelDirY);
      st.minS = ext.minS;
      st.maxS = ext.maxS;
      st.fold = ext.minS + 2;
      st.foldVel = 0;
      st.maxFoldReached = st.fold;
      this.lastResidueFold = st.fold;

      this.audio.playTap(0.32, st.mat.gloss);
      el.style.cursor = 'grabbing';

      if (!this.hasPeeledOnce) {
        this.hasPeeledOnce = true;
        if (this.onFirstPeel) this.onFirstPeel();
      }
    });

    window.addEventListener('pointermove', (e) => {
      const w = this._toWorld(e.clientX, e.clientY);
      const dx = w.x - this.pointer.x;
      const dy = w.y - this.pointer.y;
      this.pointer.vx = this.pointer.vx * 0.55 + dx * 28;
      this.pointer.vy = this.pointer.vy * 0.55 + dy * 28;
      this.pointer.x = w.x;
      this.pointer.y = w.y;
      this.pointer.clientX = e.clientX;
      this.pointer.clientY = e.clientY;
      this.pointer.inside = true;

      if (this.bubbleTarget) {
        const st = this.bubbleTarget;
        const local = st.worldToLocal(w.x, w.y);
        const dlx = local.x - this.prevBubbleLocal.x;
        const dly = local.y - this.prevBubbleLocal.y;
        this.thumbLocal = { x: local.x, y: local.y, active: true };
        this._pushBubblesAt(st, local, dlx, dly);
        this.prevBubbleLocal = local;
        el.style.cursor = 'pointer';
        return;
      }

      if (!this.active) {
        if (this.pointer.down && this.scene.residue) {
          this.residue.rub(e.clientX, e.clientY, this.pointer.vx, this.pointer.vy, this._isDarkTheme());
        }
        const hover = this._hitTopSticker(w.x, w.y);
        if (hover) {
          const { sticker: st, hit } = hover;
          if (st.mode === 'stuck' && this._findNearbyBubble(st, hit.local, 14)) {
            el.style.cursor = 'pointer';
          } else {
            el.style.cursor = 'grab';
          }
        } else {
          el.style.cursor = 'default';
        }
        return;
      }

      const st = this.active;
      if (st.mode === 'peel') {
        const dragWx = w.x - this.grabStartWorld.x;
        const dragWy = w.y - this.grabStartWorld.y;
        const c = Math.cos(-st.rot);
        const s = Math.sin(-st.rot);
        const dragLx = dragWx * c - dragWy * s;
        const dragLy = dragWx * s + dragWy * c;
        const dragDist = Math.hypot(dragLx, dragLy);

        if (dragDist > 12) {
          const targetDx = dragLx / dragDist;
          const targetDy = dragLy / dragDist;
          const peelFrac = clamp((st.fold - st.minS) / Math.max(1, st.maxS - st.minS), 0, 1);
          const steer = (1 - peelFrac) * 0.22;
          let ndx = st.peelDirX * (1 - steer) + targetDx * steer;
          let ndy = st.peelDirY * (1 - steer) + targetDy * steer;
          const nlen = Math.hypot(ndx, ndy) || 1;
          st.peelDirX = ndx / nlen;
          st.peelDirY = ndy / nlen;
          const ext = st.computeExtentAlong(st.peelDirX, st.peelDirY);
          st.minS = ext.minS;
          st.maxS = ext.maxS;
        }

        const proj = dragLx * st.peelDirX + dragLy * st.peelDirY;
        const effectiveTack = st.mat.tack * st.adhesive;
        const pullGain = 0.56 - effectiveTack * 0.08;
        let targetFold = st.minS + Math.max(0, proj * pullGain + 4);

        // Overlap pinning: resist & snag if another sticker lies on top of `st`!
        const pinLimitS = this._computePinLimitS(st);
        const isPinned = Number.isFinite(pinLimitS) && targetFold > pinLimitS;
        if (isPinned) {
          const excess = targetFold - pinLimitS;
          // Elastic snag resistance: cannot peel past the pinned sticker overlap!
          targetFold = pinLimitS + Math.tanh(excess / 18) * 7.5;
        }

        const prevFold = st.fold;
        st.fold = st.fold + (targetFold - st.fold) * 0.52;
        st.foldVel = (st.fold - prevFold) * 60;
        st.maxFoldReached = Math.max(st.maxFoldReached, st.fold);

        // Peeling past trapped bubbles releases them
        for (let i = st.bubbles.length - 1; i >= 0; i--) {
          const b = st.bubbles[i];
          const bs = b.x * st.peelDirX + b.y * st.peelDirY;
          if (bs < st.fold + b.r * 0.5) {
            st.bubbles.splice(i, 1);
            this.audio.playPuff();
          }
        }

        this.audio.updatePeel(Math.abs(st.foldVel), st.mat.gloss, effectiveTack);

        if (this.scene.residue && st.fold - this.lastResidueFold > 18) {
          this.lastResidueFold = st.fold;
          const perpX = -st.peelDirY;
          const perpY = st.peelDirX;
          const spread = (Math.random() - 0.5) * Math.min(st.w, st.h) * 0.45;
          const lx = st.peelDirX * st.fold + perpX * spread;
          const ly = st.peelDirY * st.fold + perpY * spread;
          const wp = st.localToWorld(lx, ly);
          this.residue.stamp(wp.x, wp.y, 16 + Math.random() * 14, effectiveTack, this._isDarkTheme());
        }

        // Fast-pull Paper Tearing: pulling rapidly (or yanking hard while pinned!) rips Paper stickers
        const span = Math.max(20, st.maxS - st.minS);
        const peelFrac = (st.fold - st.minS) / span;
        const tearAbility = st.mat.tear || 0;
        if (tearAbility > 0.05 && peelFrac > 0.22 && peelFrac < 0.78) {
          const speedMag = Math.hypot(this.pointer.vx, this.pointer.vy);
          const tearThreshold = 1320 - tearAbility * 760; // ~860px/s at paper default tear=0.6
          const yankWhilePinned = isPinned && (proj * pullGain - (pinLimitS - st.minS)) > 65;
          if (speedMag > tearThreshold || yankWhilePinned) {
            if (this._performTear(st, w)) return;
          }
        }

        // Detach only if NOT pinned past the overlap boundary
        if (!isPinned && st.fold >= st.minS + span * 0.84) {
          this._bringToFront(st);
          st.mode = 'held';
          st.peelActive = false;
          st.z = 66 + st.w * 0.11 + st.mat.thickness * 3.5;
          st.pivotX = clamp(this.grabLocal.x, -st.w * 0.35, st.w * 0.35);
          st.pivotY = clamp(this.grabLocal.y, -st.h * 0.35, st.h * 0.35);
          st.bubbles = [];
          this.grabOffset = { x: st.x - w.x, y: st.y - w.y };
          st.adhesive = Math.max(0.25, st.adhesive - this.scene.fatigue);
          this.audio.stopPeel();
          this.audio.playPop(st.materialKey === 'foil' ? 1.2 : 0.95);
        }
      } else if (st.mode === 'held') {
        const targetX = w.x + this.grabOffset.x;
        const targetY = w.y + this.grabOffset.y;
        const mvx = targetX - st.x;
        const mvy = targetY - st.y;
        st.vx = st.vx * 0.5 + mvx * 36;
        st.vy = st.vy * 0.5 + mvy * 36;
        st.x = targetX;
        st.y = targetY;

        const torque = (this.grabLocal.x * mvy - this.grabLocal.y * mvx) * 0.000045;
        st.omega = clamp(st.omega + torque, -2.5, 2.5);
      }
    });

    const onRelease = (e) => {
      this.pointer.down = false;
      this.audio.stopPeel();

      if (this.bubbleTarget) {
        this.bubbleTarget = null;
        this.thumbLocal.active = false;
        try { el.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
        el.style.cursor = 'grab';
        return;
      }

      if (!this.active) return;

      const st = this.active;
      this.active = null;
      el.style.cursor = 'grab';
      try {
        el.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }

      if (st.mode === 'peel') {
        const span = Math.max(20, st.maxS - st.minS);
        const depthFrac = (st.maxFoldReached - st.minS) / span;
        if (depthFrac > 0.16 && st.mat.crease > 0.1) {
          // Cap per-crease residual curl cleanly so creases look tactile without over-folding
          const maxMemDeg = Math.min(24, st.mat.memory);
          const creaseAngleDeg = maxMemDeg * clamp(depthFrac * 1.05, 0.22, 1.0) * st.mat.crease;
          const creaseAngleRad = (creaseAngleDeg * Math.PI) / 180;
          if (creaseAngleRad > 0.015) {
            // Merge with an existing crease of similar direction instead of compounding angles infinitely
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
        st.mode = 'drop';
        const vLen = Math.hypot(st.vx, st.vy);
        if (vLen > 30) {
          const c = Math.cos(-st.rot);
          const s = Math.sin(-st.rot);
          const lvx = st.vx * c - st.vy * s;
          const lvy = st.vx * s + st.vy * c;
          const nl = Math.hypot(lvx, lvy) || 1;
          st.peelDirX = lvx / nl;
          st.peelDirY = lvy / nl;
        } else {
          st.peelDirX = 0.6;
          st.peelDirY = 0.8;
        }
        const ext = st.computeExtentAlong(st.peelDirX, st.peelDirY);
        st.minS = ext.minS;
        st.maxS = ext.maxS;
        st.fold = ext.minS + (ext.maxS - ext.minS) * 0.55;
        st.foldVel = -260;
        st.peelActive = true;

        if (this.scene.bubbles && Math.random() < 0.88) {
          const count = 1 + (Math.random() < 0.55 ? 1 : 0);
          st.spawnBubbles(count);
        }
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
        this.active.rot += Math.sign(e.deltaY) * 0.14;
      }
    }, { passive: false });

    window.addEventListener('keydown', (e) => {
      this.keys.add(e.key.toLowerCase());
    });
    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.key.toLowerCase());
    });
  }

  _stepBubbles(st, dt) {
    if (st.bubbles.length === 0) return;

    // Very stiff quasi-static viscous follow (zero floating glide; halts immediately when finger stops)
    const posFollow = 1 - Math.exp(-dt * 28);
    const shapeRelax = 1 - Math.exp(-dt * 11);

    for (let i = st.bubbles.length - 1; i >= 0; i--) {
      const b = st.bubbles[i];
      if (b.escaping) {
        // Air seal broken at die-cut edge: elongates into a narrow outward channel and hisses flat
        b.axisX = b.escapeDirX;
        b.axisY = b.escapeDirY;
        b.squash = b.squash + (-0.68 - b.squash) * (1 - Math.exp(-dt * 18));
        b.x += b.escapeDirX * 75 * dt;
        b.y += b.escapeDirY * 75 * dt;
        b.h *= Math.exp(-dt * 13);
        b.r *= Math.exp(-dt * 9.5);
        if (b.h < 0.10 || b.r < 1.8) {
          st.bubbles.splice(i, 1);
        }
        continue;
      }

      // Track target position cleanly without momentum overshoot
      b.x += (b.targetX - b.x) * posFollow;
      b.y += (b.targetY - b.y) * posFollow;

      // Query exact EDT edge distance to detect seal thinning near the outer die-cut contour
      const edge = st.queryEdgeInfo(b.x, b.y);
      const nearEdgeFactor = clamp(1 - (edge.edgeDistPx - b.baseR * 0.45) / (b.baseR * 0.85), 0, 1);

      if (!edge.inside || edge.edgeDistPx <= b.baseR * 0.46) {
        // Seal finally breaks right at the outer border -> air escapes!
        b.escaping = true;
        b.escapeDirX = edge.outDirX;
        b.escapeDirY = edge.outDirY;
        this.audio.playPuff();
        continue;
      }

      // Near the edge, the trapped air pocket begins necking/elongating toward the rim
      if (nearEdgeFactor > 0.05) {
        b.axisX = b.axisX * (1 - nearEdgeFactor * 0.5) + edge.outDirX * (nearEdgeFactor * 0.5);
        b.axisY = b.axisY * (1 - nearEdgeFactor * 0.5) + edge.outDirY * (nearEdgeFactor * 0.5);
        const al = Math.hypot(b.axisX, b.axisY) || 1;
        b.axisX /= al;
        b.axisY /= al;
        const neckSquash = -nearEdgeFactor * 0.44; // negative squash = elongated outward toward edge!
        b.squash += (neckSquash - b.squash) * shapeRelax;
      } else {
        b.squash += (0 - b.squash) * shapeRelax;
      }

      // Decay active thumb pressure & center-flattening smoothly when thumb moves away
      b.pressure *= Math.exp(-dt * 12);
      b.centerFlat *= Math.exp(-dt * 10);

      // Volume-conserving radius & height modulation:
      // - Pushing from side slightly raises pressure dome (+18%) while keeping area crisp
      // - Pressing straight on center flattens height (-48%) and widens radius (+16%)
      const targetR = b.baseR * (1 + b.centerFlat * 0.16 - b.pressure * 0.04);
      const targetH = b.baseH * (1 + b.pressure * 0.22 - b.centerFlat * 0.52) * (1 - nearEdgeFactor * 0.22);
      b.r += (targetR - b.r) * (1 - Math.exp(-dt * 18));
      b.h += (targetH - b.h) * (1 - Math.exp(-dt * 18));
    }

    // Coalesce colliding bubbles smoothly into one larger air pocket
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
    const halfW = window.innerWidth * 0.5 - 32;
    const halfH = window.innerHeight * 0.5 - 32;

    for (const st of this.stickers) {
      const dist = this.pointer.inside ? st.distToBounds(this.pointer.x, this.pointer.y) : 999;
      const targetLight = this.pointer.inside ? 1.0 - smoothstep(30, 320, dist) : 0.0;
      const lightLerp = 1 - Math.exp(-clampedDt * 10);
      st.lightLevel += (targetLight - st.lightLevel) * lightLerp;

      const dx = this.pointer.x - st.x;
      const dy = this.pointer.y - st.y;
      const ptrGlint = (dx * 0.8 + dy * 0.5) * 0.0042 * st.holo.response * st.lightLevel;
      const tiltGlint = (st.tiltX * 1.6 + st.tiltY * 1.1);
      st.targetGlint = ptrGlint + tiltGlint;
      st.glint += (st.targetGlint - st.glint) * (1 - Math.exp(-clampedDt * 12));

      this._stepBubbles(st, clampedDt);

      if (st.mode === 'settle') {
        const stiffness = 48 + st.mat.spring * 360;
        const critical = 2 * Math.sqrt(stiffness);
        const damping = critical * (1.05 - st.mat.bounce * 0.68);
        const disp = st.fold - st.minS;
        const accel = -stiffness * disp - damping * st.foldVel;
        st.foldVel += accel * clampedDt;
        st.fold += st.foldVel * clampedDt;

        if (st.fold < st.minS) {
          st.fold = st.minS;
          if (Math.abs(st.foldVel) > 45 && st.mat.bounce > 0.04) {
            st.foldVel = -st.foldVel * st.mat.bounce * 0.55;
            this.audio.playTap(clamp(Math.abs(st.foldVel) / 420, 0.15, 0.7), st.mat.gloss);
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
        const targetTiltX = clamp(st.vx * 0.00045, -0.34, 0.34);
        const targetTiltY = clamp(-st.vy * 0.00045, -0.34, 0.34);
        const tLerp = 1 - Math.exp(-clampedDt * 12);
        st.tiltX += (targetTiltX - st.tiltX) * tLerp;
        st.tiltY += (targetTiltY - st.tiltY) * tLerp;

        if (this.keys.has('q') || this.keys.has('arrowleft')) st.rot -= clampedDt * 2.1;
        if (this.keys.has('e') || this.keys.has('arrowright')) st.rot += clampedDt * 2.1;

        st.rot += st.omega * clampedDt;
        st.omega *= Math.exp(-clampedDt * 7);
        st.vx *= Math.exp(-clampedDt * 10);
        st.vy *= Math.exp(-clampedDt * 10);

        st.x = clamp(st.x, -halfW, halfW);
        st.y = clamp(st.y, -halfH, halfH);
      } else if (st.mode === 'drop') {
        const zLerp = 1 - Math.exp(-clampedDt * 16);
        st.z += (0 - st.z) * zLerp;
        st.tiltX += (0 - st.tiltX) * zLerp;
        st.tiltY += (0 - st.tiltY) * zLerp;
        st.fold += st.foldVel * clampedDt;
        st.foldVel -= 1400 * clampedDt;

        if (st.fold <= st.minS && st.z < 0.8) {
          st.z = 0;
          st.tiltX = 0;
          st.tiltY = 0;
          st.fold = st.minS;
          st.foldVel = 0;
          st.peelActive = false;
          st.mode = 'stuck';
          this.audio.playTap(0.75, st.mat.gloss);
        }
      } else if (st.mode === 'stuck') {
        st.tiltX *= 0.85;
        st.tiltY *= 0.85;
        st.z = 0;
      }
    }

    this.residue.step(clampedDt);
  }
}
