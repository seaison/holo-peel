/**
 * Entry point: loads the two Border Collie sticker artworks, builds cached EDT die-cut
 * & holographic finish masks (with live adjustable border width), initializes WebGL2
 * renderer, peel physics, residue, procedural Web Audio, and the dark Studio Console.
 */

import { STICKER_SPECS, loadImage, buildStickerTextures } from './presets.js';
import { StickerRenderer } from './renderer.js';
import { StickerEntity, StickerController } from './physics.js';
import { ResidueLayer } from './residue.js';
import { StickerAudio } from './audio.js';
import { ConfigPanel } from './ui.js';

function isPortraitMobile(w = window.innerWidth, h = window.innerHeight) {
  return w <= 680 || (h > w * 1.15 && w < 860);
}

function computeResponsiveSize() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  if (isPortraitMobile(w, h)) {
    // Generous, crisp non-overlapping vertical pair on portrait phones
    const fitW = (w * 0.56) / 196;
    const fitH = (h * 0.28) / 252;
    return Math.max(0.68, Math.min(1.06, Math.min(fitW, fitH)));
  }
  const ref = Math.min(w, h * 1.35);
  return Math.max(0.75, Math.min(1.22, ref / 940));
}

async function init() {
  const glCanvas = document.getElementById('hs-canvas');
  const resCanvas = document.getElementById('hs-residue');
  const crumbCanvas = document.getElementById('hs-crumbs');
  const hintEl = document.getElementById('hs-hint');
  const panelEl = document.getElementById('studio-panel');

  const scene = {
    size: computeResponsiveSize(),
    pointerLight: true,
    shadow: 0.95,
    showWear: true,
    fatigue: 0.12,
    pinning: true,
    residue: true,
    bubbles: true,
    dust: true,
  };

  const renderer = new StickerRenderer(glCanvas);
  const residue = new ResidueLayer(resCanvas, crumbCanvas);
  const audio = new StickerAudio();

  const sourceImages = new Map();
  const stickers = [];

  for (const spec of STICKER_SPECS) {
    const img = await loadImage(spec.src);
    sourceImages.set(spec.id, img);
    const texData = buildStickerTextures(img, spec, spec.finish, spec.cut, spec.borderColor || 'white');
    renderer.uploadStickerTextures(spec.id, texData.frontCanvas, texData.maskPixels, texData.width, texData.height);

    const entity = new StickerEntity(spec, texData, window.innerWidth, window.innerHeight, scene.size);
    stickers.push(entity);
  }

  // Throttle live border width rebuilds to keep slider dragging silky smooth
  const rebuildTimers = new Map();
  function rebuildStickerTexture(st, immediate = false) {
    const exec = () => {
      rebuildTimers.delete(st.id);
      if (st.isTornPiece) {
        const { maskPixels, width, height, frontCanvas } = st.texData;
        const n = width * height;
        for (let i = 0; i < n; i++) {
          const p = i * 4;
          const intensity = Math.max(maskPixels[p], maskPixels[p + 1], maskPixels[p + 2]);
          const fallback = intensity > 0 ? intensity : (255 - maskPixels[p + 3]);
          maskPixels[p] = st.finishKey === 'chrome' ? fallback : 0;
          maskPixels[p + 1] = st.finishKey === 'glitter' ? fallback : 0;
          maskPixels[p + 2] = st.finishKey === 'clear' ? (255 - maskPixels[p + 3]) : 0;
        }
        renderer.uploadStickerTextures(st.id, frontCanvas, maskPixels, width, height);
        return;
      }
      const img = sourceImages.get(st.baseId);
      if (!img) return;
      const texData = buildStickerTextures(img, st.spec, st.finishKey, st.cut, st.borderColor);
      st.texData = texData;
      renderer.uploadStickerTextures(st.id, texData.frontCanvas, texData.maskPixels, texData.width, texData.height);
    };

    if (immediate) {
      if (rebuildTimers.has(st.id)) {
        clearTimeout(rebuildTimers.get(st.id));
        rebuildTimers.delete(st.id);
      }
      exec();
    } else if (!rebuildTimers.has(st.id)) {
      rebuildTimers.set(st.id, setTimeout(exec, 36));
    }
  }

  let panel = null;

  const controller = new StickerController(
    glCanvas,
    stickers,
    scene,
    audio,
    residue,
    renderer,
    {
      onSelectSticker: (st) => {
        if (panel) panel.selectSticker(st);
      },
      onFirstPeel: () => {
        hintEl?.classList.add('is-gone');
      },
      onStickersMutated: (focusSticker) => {
        if (panel) panel.rebuildStickerOptions(focusSticker);
      },
    }
  );

  panel = new ConfigPanel(panelEl, {
    stickers,
    scene,
    audio,
    residue,
    onFinishChange: (st, finishKey) => {
      st.finishKey = finishKey;
      rebuildStickerTexture(st, true);
    },
    onCutChange: (st, cutVal) => {
      st.cut = cutVal;
      rebuildStickerTexture(st, false);
    },
    onBorderColorChange: (st, colorKey) => {
      st.borderColor = colorKey;
      rebuildStickerTexture(st, true);
    },
    onSizeChange: (newSize) => {
      for (const st of stickers) st.applyScale(newSize);
    },
    onReset: () => {
      scene.size = computeResponsiveSize();
      residue.clear();

      for (const st of stickers) {
        if (st.isTornPiece) renderer.deleteStickerTextures(st.id);
      }
      stickers.length = 0;

      for (const spec of STICKER_SPECS) {
        const img = sourceImages.get(spec.id);
        const texData = buildStickerTextures(img, spec, spec.finish, spec.cut, spec.borderColor || 'white');
        renderer.uploadStickerTextures(spec.id, texData.frontCanvas, texData.maskPixels, texData.width, texData.height);
        const entity = new StickerEntity(spec, texData, window.innerWidth, window.innerHeight, scene.size);
        stickers.push(entity);
      }

      panel.rebuildStickerOptions(stickers[0]);
      hintEl?.classList.remove('is-gone');
      controller.hasPeeledOnce = false;
      controller.tearCounter = 0;
    },
  });

  // Adapt bottom hint wording cleanly for touch vs desktop
  const isTouchEnv = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
  if (hintEl && isTouchEnv) {
    hintEl.textContent = '按住贴纸边缘撕起 · 悬空时双指可旋转 · 推气泡至边缘排出';
  }

  let prevW = window.innerWidth;
  let prevH = window.innerHeight;
  let prevPortrait = isPortraitMobile(prevW, prevH);
  window.addEventListener('resize', () => {
    const nw = window.innerWidth;
    const nh = window.innerHeight;
    const nowPortrait = isPortraitMobile(nw, nh);
    const sx = nw / Math.max(1, prevW);
    const sy = nh / Math.max(1, prevH);
    prevW = nw;
    prevH = nh;
    renderer.resize();
    residue.resize();

    if (nowPortrait !== prevPortrait) {
      prevPortrait = nowPortrait;
      scene.size = computeResponsiveSize();
      for (const st of stickers) {
        st.applyScale(scene.size);
        if (!st.isTornPiece && st.mode === 'stuck') {
          const coords = nowPortrait && st.spec.atMobile ? st.spec.atMobile : st.spec.at;
          st.x = coords[0] * nw;
          st.y = coords[1] * nh;
        }
      }
      panel.syncFromSticker();
    } else {
      for (const st of stickers) {
        st.x *= sx;
        st.y *= sy;
      }
    }
  });

  let lastTime = performance.now();
  function frame(now) {
    const dt = (now - lastTime) / 1000;
    lastTime = now;
    controller.step(dt);
    renderer.render(stickers, scene, controller.pointer);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

init().catch((err) => {
  console.error('Failed to initialize Holo Stickers:', err);
});
