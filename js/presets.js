/**
 * Material presets, sticker definitions, and exact 2D Euclidean Distance Field (EDT)
 * die-cut border & finish mask generator.
 */

export const MATERIALS = {
  vinyl: {
    label: '乙烯基 (Vinyl)',
    shortLabel: '乙烯基',
    radius: 14,
    angle: 150,
    tack: 0.55,
    spring: 0.62,
    bounce: 0.30,
    memory: 2,
    crease: 0.25,
    tear: 0.0,
    thickness: 1.2,
    gloss: 0.85,
    back: [0.94, 0.945, 0.96],
  },
  foil: {
    label: '金属箔 (Foil)',
    shortLabel: '金属箔',
    radius: 3.5,
    angle: 170,
    tack: 0.72,
    spring: 0.16,
    bounce: 0.05,
    memory: 22,
    crease: 0.92,
    tear: 0.0,
    thickness: 0.6,
    gloss: 1.0,
    back: [0.78, 0.80, 0.84],
  },
  paper: {
    label: '纸质 (Paper)',
    shortLabel: '纸质',
    radius: 5.5,
    angle: 166,
    tack: 0.28,
    spring: 0.24,
    bounce: 0.0,
    memory: 16,
    crease: 0.88,
    tear: 0.6,
    thickness: 0.8,
    gloss: 0.22,
    back: [0.95, 0.93, 0.89],
  },
  rigid: {
    label: '硬质亚克力 (Rigid)',
    shortLabel: '硬质',
    radius: 26,
    angle: 112,
    tack: 0.85,
    spring: 1.0,
    bounce: 0.55,
    memory: 0,
    crease: 0.05,
    tear: 0.0,
    thickness: 2.6,
    gloss: 0.72,
    back: [0.98, 0.98, 0.99],
  },
};

export const FINISHES = {
  glitter: { label: '星钻闪粉' },
  chrome: { label: '镭射全息' },
  clear: { label: '透明全息' },
  print: { label: '普通印刷' },
};

export const HOLO_PATTERNS = {
  classic: { label: '经典流光' },
  brushed: { label: '拉丝光栅' },
  cracked: { label: '碎冰镭射' },
};

export const BORDER_COLORS = {
  white: { label: '经典白' },
  dark: { label: '炭黑边' },
  clear: { label: '透明边' },
};

export const DEFAULT_HOLO = {
  strength: 0.92,
  bands: 1.35,
  dispersion: 0.58,
  response: 0.85,
  flake: 1.85,
  ink: 0.22,
};

export const STICKER_SPECS = [
  {
    id: 'woodcut',
    name: '木刻边牧',
    subtitle: '星钻闪粉 · 乙烯基',
    src: './assets/collie-woodcut.png',
    cut: 0.058,
    material: 'vinyl',
    finish: 'glitter',
    chromeArtworkMix: 0.42,
    artWidth: 196,
    at: [-0.19, 0.01],
    atMobile: [-0.04, -0.215],
    rot: -4.5,
    holo: {
      pattern: 'classic',
      strength: 0.95,
      bands: 1.2,
      dispersion: 0.62,
      response: 0.9,
      flake: 1.85,
      ink: 0.26,
    },
  },
  {
    id: 'graphic',
    name: '几何边牧',
    subtitle: '镭射全息 · 金属箔',
    src: './assets/collie-graphic.png',
    cut: 0.048,
    material: 'foil',
    finish: 'chrome',
    chromeArtworkMix: 0.84,
    artWidth: 192,
    at: [0.15, 0.015],
    atMobile: [0.05, 0.165],
    rot: 4.0,
    holo: {
      pattern: 'classic',
      strength: 0.94,
      bands: 1.45,
      dispersion: 0.52,
      response: 0.88,
      flake: 1.75,
      ink: 0.32,
    },
  },
];

// 1D squared Euclidean Distance Transform (Felzenszwalb & Huttenlocher)
function edt1d(f, d, v, z, n) {
  let k = 0;
  v[0] = 0;
  z[0] = -Infinity;
  z[1] = Infinity;
  for (let q = 1; q < n; q++) {
    let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) {
      k--;
      s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = Infinity;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const dx = q - v[k];
    d[q] = dx * dx + f[v[k]];
  }
}

/**
 * Computes exact 2D Euclidean Distance Field for a boolean grid (1 = inside, 0 = outside).
 * Returns Float32Array of Euclidean distance to nearest `1` pixel.
 */
function computeEDT(binary, w, h) {
  const INF = 1e12;
  const grid = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    grid[i] = binary[i] ? 0 : INF;
  }
  const maxDim = Math.max(w, h);
  const f = new Float32Array(maxDim);
  const d = new Float32Array(maxDim);
  const v = new Int32Array(maxDim);
  const z = new Float32Array(maxDim + 1);

  // Columns
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) f[y] = grid[y * w + x];
    edt1d(f, d, v, z, h);
    for (let y = 0; y < h; y++) grid[y * w + x] = d[y];
  }
  // Rows
  for (let y = 0; y < h; y++) {
    const off = y * w;
    for (let x = 0; x < w; x++) f[x] = grid[off + x];
    edt1d(f, d, v, z, w);
    for (let x = 0; x < w; x++) grid[off + x] = Math.sqrt(d[x]);
  }
  return grid;
}

function smoothstep(e0, e1, x) {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/**
 * Flood-fill exterior transparent pixels so interior cavities become filled inside the die-cut.
 */
function fillInteriorHoles(solidMask, w, h) {
  const visited = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let head = 0;
  let tail = 0;

  const push = (idx) => {
    if (!visited[idx] && !solidMask[idx]) {
      visited[idx] = 1;
      queue[tail++] = idx;
    }
  };

  for (let x = 0; x < w; x++) {
    push(x);
    push((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    push(y * w);
    push(y * w + (w - 1));
  }

  while (head < tail) {
    const idx = queue[head++];
    const x = idx % w;
    const y = (idx - x) / w;
    if (x > 0) push(idx - 1);
    if (x < w - 1) push(idx + 1);
    if (y > 0) push(idx - w);
    if (y < h - 1) push(idx + w);
  }

  const out = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    out[i] = visited[i] ? 0 : 1;
  }
  return out;
}

/**
 * Loads an image and builds high-resolution sticker canvases:
 * - `front`: Artwork composited over a smooth kiss-cut die-cut border
 * - `mask`: RGBA finish mask texture (R = chrome, G = glitter, B = clear, A = artwork alpha)
 * - `hitMask`: Downsampled alpha grid for fast accurate hit-testing & edge normal queries
 */
export function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = (err) => reject(err);
    img.src = src;
  });
}

// Cache rasterized artwork + base Euclidean distance field per image so live cut/finish
// adjustments stay silky fast AND keep the inner artwork at 100% constant screen size!
const ART_CACHE = new WeakMap();
const MAX_CUT = 0.12;

function getCachedArtMetrics(img) {
  let cached = ART_CACHE.get(img);
  if (cached) return cached;

  const maxDim = 660;
  const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
  const aw = Math.round(img.naturalWidth * scale);
  const ah = Math.round(img.naturalHeight * scale);

  // Fixed canvas padding sized for MAX_CUT so artwork never shifts or shrinks when tuning border width
  const maxBorderPx = Math.round(Math.max(aw, ah) * MAX_CUT);
  const maxClose = Math.max(4, Math.round(maxBorderPx * 0.55));
  const pad = maxBorderPx + maxClose + 16;
  const w = aw + pad * 2;
  const h = ah + pad * 2;

  const artCanvas = document.createElement('canvas');
  artCanvas.width = w;
  artCanvas.height = h;
  const artCtx = artCanvas.getContext('2d', { willReadFrequently: true });
  artCtx.drawImage(img, pad, pad, aw, ah);
  const artData = artCtx.getImageData(0, 0, w, h).data;

  const binary = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    binary[i] = artData[i * 4 + 3] > 32 ? 1 : 0;
  }
  const distFromArt = computeEDT(binary, w, h);

  cached = { aw, ah, w, h, artData, distFromArt };
  ART_CACHE.set(img, cached);
  return cached;
}

export function buildStickerTextures(img, spec, finish, cutOverride = null, borderColorOverride = null) {
  const { aw, ah, w, h, artData, distFromArt } = getCachedArtMetrics(img);
  const cutVal = Math.max(0, Math.min(MAX_CUT, cutOverride ?? spec.cut ?? 0.05));
  const borderColor = borderColorOverride || spec.borderColor || 'white';
  const borderPx = Math.round(Math.max(aw, ah) * cutVal);

  // Compute smooth die-cut alpha field (when borderPx == 0, tightly hug original artwork alpha!)
  let distToOutside = null;
  let closeRadius = 0;
  if (borderPx > 0) {
    closeRadius = Math.max(2, Math.round(borderPx * 0.55));
    const outerDilate = borderPx + closeRadius;
    const dilated = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) {
      dilated[i] = distFromArt[i] <= outerDilate ? 1 : 0;
    }
    const filled = fillInteriorHoles(dilated, w, h);

    const invFilled = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) invFilled[i] = filled[i] ? 0 : 1;
    distToOutside = computeEDT(invFilled, w, h);
  }

  // Build front canvas and raw RGBA finish mask
  const frontCanvas = document.createElement('canvas');
  frontCanvas.width = w;
  frontCanvas.height = h;
  const frontCtx = frontCanvas.getContext('2d');
  const frontImg = frontCtx.createImageData(w, h);
  const fd = frontImg.data;
  const md = new Uint8Array(w * h * 4);

  const isChrome = finish === 'chrome';
  const isGlitter = finish === 'glitter';
  const isClearFinish = finish === 'clear';
  const isDarkRim = borderColor === 'dark';
  const isClearRim = borderColor === 'clear';
  const chromeArtMix = spec.chromeArtworkMix ?? 0.65;

  // Rim substrate RGB adapts to both borderColor and finish
  let rimR = isGlitter ? 216 : isChrome ? 236 : 250;
  let rimG = isGlitter ? 220 : isChrome ? 238 : 250;
  let rimB = isGlitter ? 228 : isChrome ? 245 : 251;

  if (isDarkRim) {
    rimR = 26;
    rimG = 28;
    rimB = 35;
  } else if (isClearRim) {
    rimR = 232;
    rimG = 238;
    rimB = 248;
  }

  for (let i = 0; i < w * h; i++) {
    const p = i * 4;
    const aa = artData[p + 3] / 255;

    let cutAlpha;
    if (borderPx === 0) {
      cutAlpha = aa;
    } else {
      const insideDist = distToOutside[i] - closeRadius;
      cutAlpha = smoothstep(-0.85, 0.85, insideDist);
    }
    if (cutAlpha <= 0.002) continue;

    const ar = artData[p];
    const ag = artData[p + 1];
    const ab = artData[p + 2];

    const outR = borderPx === 0 ? ar : ar * aa + rimR * (1 - aa);
    const outG = borderPx === 0 ? ag : ag * aa + rimG * (1 - aa);
    const outB = borderPx === 0 ? ab : ab * aa + rimB * (1 - aa);

    fd[p] = Math.round(outR);
    fd[p + 1] = Math.round(outG);
    fd[p + 2] = Math.round(outB);
    fd[p + 3] = Math.round(cutAlpha * 255);

    const minC = Math.min(ar, ag, ab) / 255;
    const maxC = Math.max(ar, ag, ab) / 255;
    const sat = maxC > 0.01 ? (maxC - minC) / maxC : 0;
    const brightNeutral = smoothstep(0.58, 0.90, minC) * (1 - smoothstep(0.18, 0.45, sat));
    const orangeGlow = smoothstep(0.55, 0.88, ar / 255) * smoothstep(0.45, 0.85, sat);

    let rMask = 0;
    let gMask = 0;
    let bMask = 0;
    const hasRim = borderPx > 0 ? 1.0 : 0.0;

    if (isClearRim) {
      // Translucent iridescent acetate rim while keeping the sticker's main artwork finish intact
      bMask = Math.min(1, (1 - aa) * hasRim);
      if (isChrome) {
        rMask = Math.min(1, aa * (brightNeutral * chromeArtMix + orangeGlow * 0.22));
      } else if (isGlitter) {
        gMask = Math.min(1, (1 - aa) * hasRim * 0.35 + aa * brightNeutral * 0.22);
      }
    } else if (isChrome) {
      const artChrome = brightNeutral * chromeArtMix + orangeGlow * 0.22;
      rMask = Math.min(1, (1 - aa) * hasRim + aa * artChrome);
    } else if (isGlitter) {
      gMask = Math.min(1, (1 - aa) * hasRim + aa * brightNeutral * (borderPx > 0 ? 0.14 : 0.35));
    } else if (isClearFinish) {
      bMask = Math.min(1, (1 - aa) * hasRim);
    }

    md[p] = Math.round(rMask * 255);
    md[p + 1] = Math.round(gMask * 255);
    md[p + 2] = Math.round(bMask * 255);
    md[p + 3] = Math.round(aa * 255);
  }

  frontCtx.putImageData(frontImg, 0, 0);

  return {
    frontCanvas,
    maskPixels: md,
    width: w,
    height: h,
    artWidth: aw,
    aspect: h / w,
    hit: buildHitMaskFromCanvas(frontCanvas),
  };
}

export function buildHitMaskFromCanvas(frontCanvas) {
  const w = frontCanvas.width;
  const h = frontCanvas.height;
  const hitScale = 96 / Math.max(w, h);
  const hw = Math.max(16, Math.round(w * hitScale));
  const hh = Math.max(16, Math.round(h * hitScale));
  const hitCanvas = document.createElement('canvas');
  hitCanvas.width = hw;
  hitCanvas.height = hh;
  const hitCtx = hitCanvas.getContext('2d', { willReadFrequently: true });
  hitCtx.drawImage(frontCanvas, 0, 0, hw, hh);
  const hitRgba = hitCtx.getImageData(0, 0, hw, hh).data;
  const hitAlpha = new Float32Array(hw * hh);

  const solidBin = new Uint8Array(hw * hh);
  const outsideBin = new Uint8Array(hw * hh);
  let solidCount = 0;
  let minX = hw, maxX = 0, minY = hh, maxY = 0;

  for (let y = 0; y < hh; y++) {
    for (let x = 0; x < hw; x++) {
      const i = y * hw + x;
      const a = hitRgba[i * 4 + 3] / 255;
      hitAlpha[i] = a;
      if (a > 0.28) {
        solidBin[i] = 1;
        outsideBin[i] = 0;
        solidCount++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      } else {
        solidBin[i] = 0;
        outsideBin[i] = 1;
      }
    }
  }

  // Dual EDT: distance inside silhouette to nearest edge (`edgeDist`) AND
  // distance outside silhouette to nearest solid pixel (`outDist`) for forgiving edge grabs!
  const hitEdgeDist = computeEDT(outsideBin, hw, hh);
  const hitOutDist = computeEDT(solidBin, hw, hh);

  const solidSpanW = maxX >= minX ? (maxX - minX + 1) / hw : 0.6;
  const solidSpanH = maxY >= minY ? (maxY - minY + 1) / hh : 0.6;

  return {
    w: hw,
    h: hh,
    alpha: hitAlpha,
    edgeDist: hitEdgeDist,
    outDist: hitOutDist,
    solidSpanW,
    solidSpanH,
    solidRatio: solidCount / (hw * hh),
  };
}

/**
 * Splits an existing sticker's frontCanvas and raw maskPixels along a jagged fibrous paper
 * tear curve passing through `foldPx` perpendicular to `(dirX, dirY)`.
 * Returns `{ tornData, stuckData }` (or `null` if either half would be too tiny).
 */
export function splitStickerTexturesForTear(texData, dirX, dirY, foldPx, stickerW, stickerH) {
  const { frontCanvas, maskPixels, width: w, height: h, aspect } = texData;
  const srcCtx = frontCanvas.getContext('2d', { willReadFrequently: true });
  const srcData = srcCtx.getImageData(0, 0, w, h).data;

  // Prepare output canvases & raw masks (keep same UV bounds so positions align 1:1 with zero jump!)
  const tornCanvas = document.createElement('canvas');
  tornCanvas.width = w;
  tornCanvas.height = h;
  const tornCtx = tornCanvas.getContext('2d');
  const tornImg = tornCtx.createImageData(w, h);
  const td = tornImg.data;
  const tornMask = new Uint8Array(w * h * 4);

  const stuckCanvas = document.createElement('canvas');
  stuckCanvas.width = w;
  stuckCanvas.height = h;
  const stuckCtx = stuckCanvas.getContext('2d');
  const stuckImg = stuckCtx.createImageData(w, h);
  const sd = stuckImg.data;
  const stuckMask = new Uint8Array(w * h * 4);

  // Build deterministic jagged multi-octave noise profile along perpendicular axis
  const perpX = -dirY;
  const perpY = dirX;
  const seed = Math.random() * 100;
  const tearOffset = (tNorm) => {
    const a = Math.sin(tNorm * 9.5 + seed) * 6.5;
    const b = Math.sin(tNorm * 23.0 + seed * 2.1) * 3.4;
    const c = Math.sin(tNorm * 57.0 + seed * 3.7) * 1.6;
    const d = Math.sin(tNorm * 124.0 + seed * 5.3) * 0.8;
    return a + b + c + d;
  };

  let tornSolid = 0;
  let stuckSolid = 0;

  for (let y = 0; y < h; y++) {
    const ly = ((y + 0.5) / h - 0.5) * stickerH;
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      const p = idx * 4;
      const alpha = srcData[p + 3];
      if (alpha < 4) continue;

      const lx = ((x + 0.5) / w - 0.5) * stickerW;
      const s = lx * dirX + ly * dirY;
      const perp = lx * perpX + ly * perpY;
      const tNorm = perp / Math.max(stickerW, stickerH);

      // Signed distance from jagged tear line: < 0 is peeled/torn side, > 0 is stuck side
      const jitter = tearOffset(tNorm);
      // Micro fibrous noise right at the torn paper edge
      const microFibre = (Math.sin(x * 1.7 + y * 2.3 + seed) * Math.cos(x * 0.9 - y * 1.4)) * 2.2;
      const signed = (s - (foldPx + jitter)) + microFibre * 0.35;

      // White exposed paper-pulp deckle edge within ~3.8px of tear
      const absD = Math.abs(signed);
      const fibreMix = absD < 4.2 ? Math.max(0, 1 - absD / 4.2) * (0.65 + 0.35 * Math.abs(microFibre / 2.2)) : 0;

      const r = Math.round(srcData[p] * (1 - fibreMix) + 244 * fibreMix);
      const g = Math.round(srcData[p + 1] * (1 - fibreMix) + 240 * fibreMix);
      const b = Math.round(srcData[p + 2] * (1 - fibreMix) + 232 * fibreMix);

      if (signed <= 0.6) {
        // Torn-off piece (stays in hand)
        const edgeFade = signed > -1.0 ? Math.max(0, Math.min(1, (0.6 - signed) / 1.6)) : 1;
        const aOut = Math.round(alpha * edgeFade);
        if (aOut > 3) {
          td[p] = r; td[p + 1] = g; td[p + 2] = b; td[p + 3] = aOut;
          tornMask[p] = maskPixels[p];
          tornMask[p + 1] = maskPixels[p + 1];
          tornMask[p + 2] = maskPixels[p + 2];
          tornMask[p + 3] = Math.round(maskPixels[p + 3] * (1 - fibreMix));
          if (aOut > 90) tornSolid++;
        }
      }
      if (signed >= -0.6) {
        // Remaining stuck piece
        const edgeFade = signed < 1.0 ? Math.max(0, Math.min(1, (signed + 0.6) / 1.6)) : 1;
        const aOut = Math.round(alpha * edgeFade);
        if (aOut > 3) {
          sd[p] = r; sd[p + 1] = g; sd[p + 2] = b; sd[p + 3] = aOut;
          stuckMask[p] = maskPixels[p];
          stuckMask[p + 1] = maskPixels[p + 1];
          stuckMask[p + 2] = maskPixels[p + 2];
          stuckMask[p + 3] = Math.round(maskPixels[p + 3] * (1 - fibreMix));
          if (aOut > 90) stuckSolid++;
        }
      }
    }
  }

  const total = tornSolid + stuckSolid;
  if (total < 400 || tornSolid < total * 0.14 || stuckSolid < total * 0.14) {
    return null; // Tear too close to edge; skip splitting
  }

  tornCtx.putImageData(tornImg, 0, 0);
  stuckCtx.putImageData(stuckImg, 0, 0);

  return {
    tornData: {
      frontCanvas: tornCanvas,
      maskPixels: tornMask,
      width: w,
      height: h,
      artWidth: texData.artWidth,
      aspect,
      hit: buildHitMaskFromCanvas(tornCanvas),
    },
    stuckData: {
      frontCanvas: stuckCanvas,
      maskPixels: stuckMask,
      width: w,
      height: h,
      artWidth: texData.artWidth,
      aspect,
      hit: buildHitMaskFromCanvas(stuckCanvas),
    },
  };
}
