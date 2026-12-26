/**
 * WebGL2 Holographic Peelable Sticker Renderer (v2)
 *
 * Upgrades:
 * 1. Analytical ray-plane flap self-shadowing onto the stuck front face
 * 2. Dual-scale Voronoi Glitter (fine silver sand + chunky prismatic crystal flakes)
 *    & 3 selectable Chrome Holo optical patterns (Classic Flow, Brushed Grating, Cracked Ice)
 * 3. Elliptical squash/stretch air bubbles with milky air-pocket haze on dark ink
 * 4. Distinct material-specific adhesive backings (Vinyl matte, Foil brushed aluminum,
 *    Paper warm fibrous pulp, Rigid smooth acrylic)
 * 5. True perspective projection (w = zCam) + 2-pass face-culled depth ordering
 */

const VERT_SHARED = `#version 300 es
precision highp float;
precision highp int;

layout(location = 0) in vec2 aUv;

uniform vec2 uViewport;
uniform float uDistance;
uniform vec2 uSize;
uniform vec2 uPos;
uniform float uRot;
uniform float uZ;
uniform vec2 uTilt;
uniform vec2 uPivot;

// Active peel state
uniform float uPeelActive;
uniform vec2 uDir;
uniform float uFold;
uniform float uRadius;
uniform float uAngle;

// Permanent creases (up to 8): xy = dir, z = fold, w = angle(rad)
uniform int uCreaseCount;
uniform vec4 uCreases[8];
uniform float uCreaseRadius[8];
uniform float uShowWear;

// Air bubbles (up to 4):
// uBubbles[i] = (x, y, radius, height)
// uBubbleDeform[i] = (stretchDirX, stretchDirY, stretchAmount, escapeProgress)
uniform int uBubbleCount;
uniform vec4 uBubbles[4];
uniform vec4 uBubbleDeform[4];

void bendSheet(inout vec3 p, inout vec3 n, vec2 dir, float fold, float radius, float maxAngle, bool isCrease) {
  float s = dot(p.xy, dir);
  float d = fold - s;
  if (d <= 0.0 || maxAngle <= 0.0001) return;

  float R = max(1.5, radius);
  float theta = min(d / R, maxAngle);
  float rem = max(0.0, d - R * maxAngle);

  float sinT = sin(theta);
  float cosT = cos(theta);
  float sinA = sin(maxAngle);
  float cosA = cos(maxAngle);

  vec2 perp = vec2(-dir.y, dir.x);
  float t = dot(p.xy, perp);

  float zOff = p.z;
  // Preserve 100% exact in-plane arc length rem (never compress/shrink sticker geometry!)
  // while preventing prior crease elevation from inverting below z=0 when folded past 90 deg.
  float zCarry = isCrease
    ? zOff * cosT
    : (zOff * max(0.0, cosT) + abs(zOff) * max(0.0, -cosT) * 0.25);

  float sNew = fold - R * sinT - rem * cosA + zOff * sinT * (isCrease ? 1.0 : 0.35);
  float zNew = R * (1.0 - cosT) + rem * sinA + zCarry;

  p.xy = dir * sNew + perp * t;
  p.z = max(0.0, zNew);

  float nDir = dot(n.xy, dir);
  float nPerp = dot(n.xy, perp);
  float nZ = n.z;
  float nDirNew = nDir * cosT + nZ * sinT;
  float nZNew = -nDir * sinT + nZ * cosT;
  n = normalize(vec3(dir * nDirNew + perp * nPerp, nZNew));
}

void computeStickerVertex(
  vec2 uv,
  out vec3 worldPos,
  out vec3 worldNormal,
  out vec2 localPx,
  out float peelAmount,
  out float liftZ
) {
  localPx = (uv - 0.5) * uSize;
  vec3 p = vec3(localPx, 0.0);
  vec3 n = vec3(0.0, 0.0, 1.0);

  // Elliptical squash/stretch air bubble domes (signed squash: + = pressed flat perpendicular to thumb, - = elongated toward edge)
  for (int i = 0; i < 4; i++) {
    if (i >= uBubbleCount) break;
    vec4 b = uBubbles[i];
    if (b.w <= 0.02 || b.z <= 1.0) continue;
    vec4 bd = uBubbleDeform[i];
    vec2 diff = localPx - b.xy;
    vec2 sDir = length(bd.xy) > 0.01 ? normalize(bd.xy) : vec2(1.0, 0.0);
    vec2 sPerp = vec2(-sDir.y, sDir.x);

    float sq = clamp(bd.z, -0.75, 0.55);
    // When sq > 0 (thumb pressing from behind), bubble flattens along push axis & widens perpendicular
    // When sq < 0 (escaping at edge), bubble elongates along escape channel & narrows perpendicular
    float rx = b.z * (1.0 - sq * 0.55);
    float ry = b.z * (1.0 + sq * 0.50);

    float uAx = dot(diff, sDir) / max(1.0, rx);
    float vAx = dot(diff, sPerp) / max(1.0, ry);
    // Asymmetric thumb-pressure bulge: slightly steeper ridge pushed forward along +sDir when sq > 0
    float r2 = uAx * uAx + vAx * vAx;
    if (r2 < 1.0) {
      float q = 1.0 - r2;
      float asym = 1.0 + max(0.0, sq) * uAx * 0.35;
      float dome = q * q * b.w * asym;
      p.z += dome;
      vec2 gradAx = -4.0 * q * b.w * asym * vec2(uAx / max(1.0, rx), vAx / max(1.0, ry));
      vec2 gradLocal = sDir * gradAx.x + sPerp * gradAx.y;
      n = normalize(n + vec3(-gradLocal, 0.0));
    }
  }

  // Permanent wear / curl memory creases (continuous across the whole mesh, zero geometry shrinking)
  if (uShowWear > 0.5) {
    for (int i = 0; i < 8; i++) {
      if (i >= uCreaseCount) break;
      vec4 cr = uCreases[i];
      // When actively peeling, soften residual curl slightly so the new fold dominates cleanly
      float activeScale = uPeelActive > 0.5 ? 0.45 : 1.0;
      bendSheet(p, n, cr.xy, cr.z, uCreaseRadius[i], cr.w * activeScale, true);
    }
  }

  // Active peel bend
  peelAmount = 0.0;
  if (uPeelActive > 0.5) {
    float s = dot(p.xy, uDir);
    peelAmount = max(0.0, uFold - s);
    bendSheet(p, n, uDir, uFold, uRadius, uAngle, false);
  }

  // 3D aerodynamic tilt when held in mid-air
  if (length(uTilt) > 0.0001) {
    vec3 q = p - vec3(uPivot, 0.0);
    float cx = cos(uTilt.y), sx = sin(uTilt.y);
    float cy = cos(uTilt.x), sy = sin(uTilt.x);

    vec3 q1 = vec3(q.x * cy + q.z * sy, q.y, -q.x * sy + q.z * cy);
    vec3 n1 = vec3(n.x * cy + n.z * sy, n.y, -n.x * sy + n.z * cy);
    p = vec3(q1.x, q1.y * cx - q1.z * sx, q1.y * sx + q1.z * cx) + vec3(uPivot, 0.0);
    n = normalize(vec3(n1.x, n1.y * cx - n1.z * sx, n1.y * sx + n1.z * cx));
  }

  float cr = cos(uRot), sr = sin(uRot);
  vec2 rp = vec2(p.x * cr - p.y * sr, p.x * sr + p.y * cr);
  vec2 rn = vec2(n.x * cr - n.y * sr, n.x * sr + n.y * cr);

  worldPos = vec3(uPos + rp, p.z + uZ);
  worldNormal = normalize(vec3(rn, n.z));
  liftZ = max(0.0, worldPos.z);
}

vec4 projectToClip(vec3 worldPos) {
  float nearP = 40.0;
  float farP = uDistance * 4.0;
  float zCam = max(nearP + 1.0, uDistance - worldPos.z);
  float clipX = (worldPos.x * uDistance) / (uViewport.x * 0.5);
  float clipY = -(worldPos.y * uDistance) / (uViewport.y * 0.5);
  float clipZ = ((farP + nearP) * zCam - 2.0 * farP * nearP) / (farP - nearP);
  return vec4(clipX, clipY, clipZ, zCam);
}
`;

const VERT_STICKER = `${VERT_SHARED}
out vec2 vUv;
out vec2 vLocal;
out vec3 vWorldPos;
out vec3 vNormal;
out float vPeel;
out float vLift;

void main() {
  vec3 wp, wn;
  vec2 lp;
  float peel, lift;
  computeStickerVertex(aUv, wp, wn, lp, peel, lift);
  vUv = aUv;
  vLocal = lp;
  vWorldPos = wp;
  vNormal = wn;
  vPeel = peel;
  vLift = lift;
  gl_Position = projectToClip(wp);
}
`;

const FRAG_STICKER = `#version 300 es
precision highp float;
precision highp int;

in vec2 vUv;
in vec2 vLocal;
in vec3 vWorldPos;
in vec3 vNormal;
in float vPeel;
in float vLift;

uniform sampler2D uFront;
uniform sampler2D uMask;

uniform vec2 uViewport;
uniform float uDistance;
uniform vec2 uSize;
uniform float uRot;

// Material optical parameters
uniform int uMaterialType;  // 0=vinyl, 1=foil, 2=paper, 3=rigid
uniform int uHoloPattern;   // 0=classic flow, 1=brushed grating, 2=cracked ice
uniform float uGloss;
uniform float uThickness;
uniform vec3 uBackColor;
uniform float uHolo;
uniform float uBands;
uniform float uDisp;
uniform float uResponse;
uniform float uFlake;
uniform float uInk;
uniform float uDust;
uniform float uShadowStrength;

// Pointer light
uniform vec2 uPointer;
uniform float uPointerOn;
uniform float uGlint;

// Peel & crease state
uniform float uPeelActive;
uniform vec2 uDir;
uniform float uFold;
uniform float uRadius;
uniform float uAngle;
uniform int uCreaseCount;
uniform vec4 uCreases[8];
uniform float uShowWear;

// Air bubbles (up to 4)
uniform int uBubbleCount;
uniform vec4 uBubbles[4];
uniform vec4 uBubbleDeform[4];

out vec4 fragColor;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

float noise2d(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash12(i);
  float b = hash12(i + vec2(1.0, 0.0));
  float c = hash12(i + vec2(0.0, 1.0));
  float d = hash12(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float softRect(vec2 p, vec2 center, vec2 halfSize, float blur) {
  vec2 d = abs(p - center) - halfSize;
  float dist = length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
  return 1.0 - smoothstep(-blur, blur, dist);
}

float studioEnv(vec3 R) {
  float box = softRect(R.xy, vec2(-0.22, -0.24), vec2(0.32, 0.24), 0.24) * 0.95;
  float strip = softRect(R.xy, vec2(0.56, 0.04), vec2(0.10, 0.54), 0.18) * 0.65;
  float topGlow = smoothstep(-0.6, 0.8, -R.y) * 0.28 + 0.34;
  float env = box + strip + topGlow;
  return 1.0 - exp(-env * 1.65);
}

vec3 pastelSpectrum(float t) {
  float x = fract(t) * 6.0;
  vec3 c0 = vec3(0.84, 0.72, 1.00);
  vec3 c1 = vec3(0.66, 0.80, 1.00);
  vec3 c2 = vec3(0.62, 0.96, 0.94);
  vec3 c3 = vec3(0.99, 0.96, 0.76);
  vec3 c4 = vec3(1.00, 0.78, 0.68);
  vec3 c5 = vec3(0.99, 0.68, 0.88);
  if (x < 1.0) return mix(c0, c1, smoothstep(0.0, 1.0, x));
  if (x < 2.0) return mix(c1, c2, smoothstep(1.0, 2.0, x));
  if (x < 3.0) return mix(c2, c3, smoothstep(2.0, 3.0, x));
  if (x < 4.0) return mix(c3, c4, smoothstep(3.0, 4.0, x));
  if (x < 5.0) return mix(c4, c5, smoothstep(4.0, 5.0, x));
  return mix(c5, c0, smoothstep(5.0, 6.0, x));
}

vec3 diffractionColor(float t, float disp) {
  vec3 pastel = pastelSpectrum(t);
  vec3 vivid = 0.54 + 0.46 * cos(6.2831853 * (t + vec3(0.0, 0.33, 0.67)));
  return mix(pastel, vivid, disp);
}

// Single Voronoi glitter evaluation helper
vec3 voronoiLayer(vec2 localPx, float cellScale, float field, float disp, float seedOff, out float sparkOut) {
  vec2 p = localPx / max(0.65, cellScale);
  vec2 ip = floor(p);
  vec2 fp = fract(p);

  float minDist = 10.0;
  float secondDist = 10.0;
  vec2 bestId = ip;

  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 g = vec2(float(i), float(j));
      vec2 id = ip + g;
      vec2 rnd = hash22(id + seedOff);
      vec2 diff = g + (0.12 + 0.76 * rnd) - fp;
      float d = dot(diff, diff);
      if (d < minDist) {
        secondDist = minDist;
        minDist = d;
        bestId = id;
      } else if (d < secondDist) {
        secondDist = d;
      }
    }
  }

  vec2 h = hash22(bestId + 17.31 + seedOff);
  vec2 h2 = hash22(bestId + 91.73 + seedOff);
  float phase = h.x * 6.2831853;
  float tilt = h.y;
  float borderGap = smoothstep(0.0, 0.14, sqrt(secondDist) - sqrt(minDist));

  float baseLuma = mix(0.45, 0.88, pow(tilt, 0.85)) * (0.76 + 0.24 * borderGap);
  vec3 prismTint = diffractionColor(h.x * 1.45 + h2.x * 0.55 + field * 0.42, clamp(disp + 0.25, 0.0, 1.0));
  vec3 silverBase = vec3(baseLuma) * mix(vec3(0.96, 0.97, 1.0), prismTint, 0.35);

  vec3 ang = vec3(
    sin(field * 4.5 + phase),
    sin(field * 4.5 + phase + 1.05 + disp * 0.5),
    sin(field * 4.5 + phase + 2.10 + disp * 1.0)
  );
  vec3 rgbFlash = pow(max(vec3(0.0), ang), vec3(5.2)) * (0.85 + 0.45 * borderGap);
  float diamond = pow(max(0.0, sin(field * 7.4 + h2.y * 23.1 + h.x * 13.7)), 10.5);
  vec3 sparkle = rgbFlash * mix(prismTint, vec3(1.0), 0.36) * 1.38 + vec3(diamond * 1.55);

  sparkOut = clamp(max(max(sparkle.r, sparkle.g), sparkle.b), 0.0, 1.0);
  return silverBase + sparkle;
}

// Dual-scale holographic glitter (fine twinkling silver sand + chunky prismatic crystal flakes)
vec3 dualScaleGlitter(vec2 localPx, float flakeSize, float field, float disp, float envBoost, out float sparkIntensity) {
  float spFine = 0.0;
  float spChunk = 0.0;
  vec3 fine = voronoiLayer(localPx, flakeSize * 0.78, field * 1.25 + 1.7, disp, 13.4, spFine);
  vec3 chunky = voronoiLayer(localPx, flakeSize * 1.82, field, disp, 0.0, spChunk);

  // Blend fine micro-sand bed with prominent chunky crystal highlights + curl ridge surge
  float boost = 1.0 + envBoost * 1.25;
  vec3 combined = mix(fine * 0.92, chunky, 0.62) + (fine * spFine * 0.35 + chunky * spChunk * 0.55) * boost * 0.55;
  sparkIntensity = clamp(max(spChunk, spFine * 0.85) * boost, 0.0, 1.0);
  return combined;
}

// Cracked Ice / Shattered Glass large polygonal holographic shard facets
void crackedIceFacet(vec2 localPx, out float shardPhase, out float shardAngle, out float shardEdge) {
  vec2 p = localPx / 19.0;
  vec2 ip = floor(p);
  vec2 fp = fract(p);

  float minD = 10.0;
  float secD = 10.0;
  vec2 bestId = ip;

  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 g = vec2(float(i), float(j));
      vec2 id = ip + g;
      vec2 rnd = hash22(id + 41.2);
      vec2 diff = g + (0.08 + 0.84 * rnd) - fp;
      float d = dot(diff, diff);
      if (d < minD) {
        secD = minD;
        minD = d;
        bestId = id;
      } else if (d < secD) {
        secD = d;
      }
    }
  }
  vec2 h = hash22(bestId + 7.9);
  shardPhase = h.x;
  shardAngle = h.y;
  shardEdge = 1.0 - smoothstep(0.0, 0.06, sqrt(secD) - sqrt(minD));
}

// Analytical flap self-shadow projected onto the stuck front face along key light
float computeFlapSelfShadow(vec2 localPx, vec3 keyDirWorld) {
  if (uPeelActive < 0.5) return 0.0;
  float s = dot(localPx, uDir);
  if (s <= uFold + 0.5) return 0.0; // only pixels on the stuck side receive flap shadow

  // Transform key light XY into sticker local space
  float c = cos(-uRot), sn = sin(-uRot);
  vec2 Lxy = vec2(
    keyDirWorld.x * c - keyDirWorld.y * sn,
    keyDirWorld.x * sn + keyDirWorld.y * c
  );
  float Lz = max(0.25, keyDirWorld.z);

  vec2 perp = vec2(-uDir.y, uDir.x);
  float Ls = dot(Lxy, uDir);
  float Lp = dot(Lxy, perp);

  float R = max(1.5, uRadius);
  float sinA = sin(uAngle);
  float cosA = cos(uAngle);
  float s0 = uFold - R * sinA;
  float z0 = R * (1.0 - cosA);

  // Intersect ray (s + t*Ls, t*Lz) with lifted flap plane (s0 - rem*cosA, z0 + rem*sinA)
  // => rem * (Lz*cosA + Ls*sinA) = Lz*(s0 - s) + Ls*z0
  float denom = Lz * cosA + Ls * sinA;
  if (abs(denom) < 0.05) return 0.0;
  float rem = (Lz * (s0 - s) + Ls * z0) / denom;
  float tHit = (z0 + rem * sinA) / Lz;

  if (tHit <= 0.5 || rem < -R * uAngle * 0.85) return 0.0;

  // Map hit back to original unbent sticker coordinates on the flap
  float dOrig = max(0.0, R * uAngle + rem);
  float sOrig = uFold - dOrig;
  float pOrig = dot(localPx, perp) + tHit * Lp;
  vec2 origLocal = uDir * sOrig + perp * pOrig;
  vec2 flapUv = origLocal / uSize + 0.5;

  if (flapUv.x < -0.02 || flapUv.x > 1.02 || flapUv.y < -0.02 || flapUv.y > 1.02) return 0.0;

  // Soft 5-tap PCF blur radius increases proportionally with flap lift height tHit
  float blurPx = clamp(2.0 + tHit * 0.14, 2.0, 14.0);
  vec2 stepUv = blurPx / uSize;

  float occ = 0.0;
  occ += texture(uFront, clamp(flapUv, 0.0, 1.0)).a * 0.36;
  occ += texture(uFront, clamp(flapUv + vec2( stepUv.x, 0.0), 0.0, 1.0)).a * 0.16;
  occ += texture(uFront, clamp(flapUv + vec2(-stepUv.x, 0.0), 0.0, 1.0)).a * 0.16;
  occ += texture(uFront, clamp(flapUv + vec2(0.0,  stepUv.y), 0.0, 1.0)).a * 0.16;
  occ += texture(uFront, clamp(flapUv + vec2(0.0, -stepUv.y), 0.0, 1.0)).a * 0.16;

  // Fade gently as flap rises very high
  float heightFade = 1.0 / (1.0 + tHit * 0.0085);
  return clamp(occ * heightFade * 0.42 * uShadowStrength, 0.0, 0.48);
}

void main() {
  vec4 frontTex = texture(uFront, vUv);
  if (frontTex.a < 0.015) discard;

  vec4 maskTex = texture(uMask, vUv);
  float chromeM = maskTex.r;
  float glitterM = maskTex.g;
  float clearM = maskTex.b;
  float inkAlpha = maskTex.a;

  vec3 V = normalize(vec3(-vWorldPos.xy, uDistance - vWorldPos.z));
  vec3 N = normalize(vNormal);

  // Permanent crease ridge micro-normal perturbation (rotated into world space)
  float creaseLine = 0.0;
  float cosR = cos(uRot), sinR = sin(uRot);
  if (uShowWear > 0.5) {
    for (int i = 0; i < 8; i++) {
      if (i >= uCreaseCount) break;
      vec4 cr = uCreases[i];
      float d = abs(dot(vLocal, cr.xy) - cr.z);
      float ridge = exp(-(d * d) / 2.6) * clamp(cr.w * 2.5, 0.0, 1.0);
      creaseLine = max(creaseLine, ridge);
      float signSide = sign(dot(vLocal, cr.xy) - cr.z);
      vec2 crWorld = vec2(cr.x * cosR - cr.y * sinR, cr.x * sinR + cr.y * cosR);
      N = normalize(N + vec3(crWorld * signSide * ridge * 0.22, 0.0));
    }
  }

  bool isBack = !gl_FrontFacing;
  if (isBack) {
    N = -N;
  }

  vec3 keyDir = normalize(vec3(-0.34, -0.44, 0.83));
  vec3 ptrDir = normalize(vec3((uPointer - vWorldPos.xy) * 0.0022, 0.86));
  vec3 L = normalize(mix(keyDir, ptrDir, uPointerOn * 0.42 * uResponse));
  vec3 H = normalize(L + V);
  vec3 Hp = normalize(ptrDir + V);
  vec3 R = reflect(-V, N);

  float NdotL = dot(N, L);
  float NdotV = max(0.001, dot(N, V));
  float wrapDiff = clamp((NdotL + 0.45) / 1.45, 0.0, 1.0);
  float fresnel = pow(1.0 - NdotV, 2.2);
  float env = studioEnv(R);

  // Crease ambient occlusion along active peel fold
  float curlAO = 1.0;
  if (uPeelActive > 0.5) {
    float dFold = dot(vLocal, uDir) - uFold;
    float nearFold = exp(-(dFold * dFold) / max(18.0, uRadius * uRadius * 1.4));
    curlAO = 1.0 - nearFold * (isBack ? 0.14 : 0.22) * smoothstep(0.0, 0.4, uPeelActive);
  }

  // Outer die-cut bevel thickness edge factor (shared by front & back)
  vec2 texel = 1.0 / vec2(textureSize(uFront, 0));
  float aL = texture(uFront, vUv - vec2(texel.x * 1.6, 0.0)).a;
  float aR = texture(uFront, vUv + vec2(texel.x * 1.6, 0.0)).a;
  float aU = texture(uFront, vUv - vec2(0.0, texel.y * 1.6)).a;
  float aD = texture(uFront, vUv + vec2(0.0, texel.y * 1.6)).a;
  vec2 edgeGrad = vec2(aR - aL, aD - aU);
  float edgeRim = clamp(length(edgeGrad) * 0.55 * (0.4 + 0.35 * uThickness), 0.0, 0.35);
  float rimLight = max(0.0, dot(normalize(edgeGrad + 0.0001), normalize(vec2(-0.6, -0.8))));

  // BACK FACE: Material-specific adhesive backing textures
  if (isBack) {
    vec3 backBase = uBackColor;
    float backSpec = 0.0;
    float bleedStrength = 0.065;

    if (uMaterialType == 1) {
      // FOIL: Brushed aluminum metallic backing with directional micro-streaks & crisp luster
      float brush1 = noise2d(vec2(vLocal.x * 0.045, vLocal.y * 0.85));
      float brush2 = noise2d(vec2(vLocal.x * 0.12, vLocal.y * 2.1));
      float brushed = (brush1 * 0.65 + brush2 * 0.35 - 0.5) * 0.14;
      backBase = uBackColor * (0.90 + brushed + 0.22 * env);
      backSpec = pow(max(0.0, dot(N, H)), 38.0) * 0.42 + fresnel * 0.22 * env;
      bleedStrength = 0.015; // opaque metal foil barely bleeds through
    } else if (uMaterialType == 2) {
      // PAPER: Warm uncoated fibrous pulp texture, soft low gloss, higher print bleed-through
      float pulp = noise2d(vLocal * 0.55) * 0.085 + noise2d(vLocal * 1.9) * 0.045;
      float fibre1 = noise2d(vec2(vLocal.x * 0.9, vLocal.y * 0.18));
      float fibre2 = noise2d(vec2(vLocal.x * 0.22, vLocal.y * 0.95));
      float fibres = (fibre1 * fibre2 - 0.25) * 0.12;
      backBase = uBackColor * (0.93 + pulp + fibres);
      backSpec = pow(max(0.0, dot(N, H)), 9.0) * 0.05;
      bleedStrength = 0.13;
    } else if (uMaterialType == 3) {
      // RIGID: Clean smooth acrylic/PVC backing with tight specular highlight
      float fine = (noise2d(vLocal * 0.3) - 0.5) * 0.025;
      backBase = uBackColor * (0.98 + fine);
      backSpec = pow(max(0.0, dot(N, H)), 54.0) * 0.34 + fresnel * 0.14;
      bleedStrength = 0.03;
    } else {
      // VINYL: Soft matte-tacky adhesive film with subtle organic glue mottle & silky sheen
      float grain = noise2d(vLocal * 0.38) * 0.05 + noise2d(vLocal * 1.35) * 0.028;
      float mottle = noise2d(vLocal * 0.045) * 0.065;
      backBase = uBackColor * (0.94 + grain - mottle);
      backSpec = pow(max(0.0, dot(N, H)), 20.0) * (0.14 + 0.14 * uGloss) + fresnel * 0.09;
      bleedStrength = 0.065;
    }

    vec3 bleed = mix(backBase, frontTex.rgb, bleedStrength * inkAlpha);

    // Subtle dust specks stuck to adhesive after repeated peeling
    float dustTex = pow(noise2d(vLocal * 0.24 + 5.1), 5.0);
    vec3 dusty = mix(bleed, vec3(0.46, 0.44, 0.42), clamp(dustTex * uDust * 0.85, 0.0, 0.45));

    vec3 col = dusty * (0.60 + 0.42 * wrapDiff) * curlAO + vec3(backSpec);
    col += creaseLine * 0.07;
    col += vec3(edgeRim * (0.30 + 0.55 * rimLight));

    fragColor = vec4(col, frontTex.a);
    return;
  }

  // FRONT FACE
  vec2 g = vec2(0.76, 0.65);
  float microWave = (noise2d(vLocal * 0.014) - 0.5) * 0.16;
  float basePhase =
    dot(R.xy, g) * 2.15 * uBands +
    uPointerOn * dot(Hp.xy, g) * 2.1 * uBands * uResponse +
    uGlint * 1.35 * uBands +
    dot(vLocal, g) * 0.00145 * uBands +
    microWave;

  // Selectable Chrome Holo diffraction patterns
  float tPhase = basePhase;
  float patternLuma = 1.0;
  float patternSpecBoost = 0.0;

  if (uHoloPattern == 1) {
    // Brushed optical grating: fine directional metal lines + radial diffraction rings
    float radial = length(vLocal) * 0.014 * uBands;
    float streak = (noise2d(vec2(vLocal.x * 0.025, vLocal.y * 0.65)) - 0.5) * 0.35;
    tPhase = basePhase * 0.72 + radial + streak * 0.45;
    patternLuma = 0.90 + 0.22 * noise2d(vec2(vLocal.x * 0.04, vLocal.y * 0.9));
    patternSpecBoost = 0.18;
  } else if (uHoloPattern == 2) {
    // Cracked Ice: crisp angular polygonal holographic crystal shards
    float sPhase, sAng, sEdge;
    crackedIceFacet(vLocal, sPhase, sAng, sEdge);
    tPhase = basePhase * 0.85 + sPhase * 1.65 + sin(uGlint * 2.4 + sAng * 6.283) * 0.32;
    float shardFlash = pow(max(0.0, sin(uGlint * 3.8 + sAng * 6.283 + dot(R.xy, vec2(1.4, -1.1)))), 4.0);
    patternLuma = 0.84 + 0.28 * sAng + shardFlash * 0.38 - sEdge * 0.14;
    patternSpecBoost = shardFlash * 0.35;
  }

  vec3 rainbow = diffractionColor(tPhase, uDisp);

  // 1. Base Print shading
  float specPow = mix(14.0, 56.0, uGloss);
  float spec = pow(max(0.0, dot(N, H)), specPow) * (0.06 + 0.34 * uGloss);
  float coat = fresnel * (0.04 + 0.22 * uGloss) * env;
  float inkSheenAmt = uInk * (0.18 + 0.82 * fresnel + 0.35 * uPointerOn * uResponse) * uHolo;
  vec3 printCol = frontTex.rgb * (0.76 + 0.28 * wrapDiff) + vec3(spec + coat) + rainbow * inkSheenAmt * 0.28;

  vec3 finalCol = printCol;
  float outAlpha = frontTex.a;

  // 2. Chrome Holo Foil finish (mask.r)
  if (chromeM > 0.005) {
    // Support both bright silver chrome and smoked gunmetal chrome (when borderColor == 'dark')
    float baseLum = dot(frontTex.rgb, vec3(0.299, 0.587, 0.114));
    float darkSub = 1.0 - smoothstep(0.12, 0.55, baseLum);
    float lum = (0.64 + 0.32 * env + spec * 0.65 + patternSpecBoost) * patternLuma;
    vec3 foilBase = mix(vec3(0.90, 0.92, 0.96), vec3(0.24, 0.27, 0.34), darkSub * (1.0 - inkAlpha));
    vec3 foilMetal = mix(foilBase, rainbow * mix(1.0, 0.58, darkSub * (1.0 - inkAlpha)), uHolo * (0.78 + 0.22 * (0.35 + 0.65 * fresnel)));
    vec3 tintedFoil = mix(foilMetal, foilMetal * mix(vec3(1.0), frontTex.rgb * 1.15, 0.62), inkAlpha * 0.65);
    vec3 chromeCol = tintedFoil * lum + rainbow * pow(env, 2.0) * (0.20 + 0.14 * darkSub) * uHolo;
    finalCol = mix(finalCol, chromeCol, chromeM);
  }

  // 3. Dual-Scale Glitter Vinyl finish (mask.g)
  if (glitterM > 0.005) {
    float field = uGlint * 1.2 + dot(N.xy, vec2(0.85, 0.52)) * 1.35 + dot(R.xy, vec2(-0.42, 0.78)) * 0.72;
    float spark = 0.0;
    float curlEnvBoost = pow(env, 1.8) + fresnel * 0.75 + smoothstep(0.0, 30.0, vPeel) * 0.35;
    vec3 glit = dualScaleGlitter(vLocal, uFlake, field, uDisp, curlEnvBoost, spark);
    // Support true deep-obsidian Black Holo Glitter when border substrate is dark charcoal
    float baseLum = dot(frontTex.rgb, vec3(0.299, 0.587, 0.114));
    float darkSub = (1.0 - smoothstep(0.12, 0.55, baseLum)) * (1.0 - inkAlpha);
    float pinpoint = pow(spark, 2.8);
    vec3 darkGlit = vec3(0.08, 0.09, 0.12) + glit * 0.14 + rainbow * pinpoint * 1.45 + vec3(pinpoint * 0.75);
    vec3 glitBase = mix(glit, darkGlit, darkSub);
    vec3 glitLit = glitBase * (0.76 + 0.28 * wrapDiff + 0.14 * env) + rainbow * mix(spark * 0.32, pinpoint * 0.55, darkSub) * uHolo;
    glitLit = mix(printCol, glitLit, 0.45 + 0.55 * uHolo);
    finalCol = mix(finalCol, glitLit, glitterM);
  }

  // 4. Clear Holo Acetate finish (mask.b)
  if (clearM > 0.005) {
    vec3 filmCol = mix(vec3(0.88, 0.92, 0.98), rainbow, uHolo * 0.85) * (0.78 + 0.42 * env) + vec3(spec * 1.1);
    finalCol = mix(finalCol, filmCol, clearM);
    outAlpha = frontTex.a * (1.0 - clearM * (0.70 - 0.26 * env * uHolo));
  }

  // 5. Realistic compressed air-bubble shading: subtle milky air-pocket haze + crisp normal-driven dome sheen
  float bubbleRim = 0.0;
  float bubbleSpec = 0.0;
  float bubbleHaze = 0.0;
  for (int i = 0; i < 4; i++) {
    if (i >= uBubbleCount) break;
    vec4 b = uBubbles[i];
    if (b.w < 0.05 || b.z < 1.0) continue;
    vec4 bd = uBubbleDeform[i];
    vec2 diff = vLocal - b.xy;
    vec2 sDir = length(bd.xy) > 0.01 ? normalize(bd.xy) : vec2(1.0, 0.0);
    vec2 sPerp = vec2(-sDir.y, sDir.x);

    float sq = clamp(bd.z, -0.75, 0.55);
    float rx = max(1.0, b.z * (1.0 - sq * 0.55));
    float ry = max(1.0, b.z * (1.0 + sq * 0.50));

    vec2 normDiff = vec2(dot(diff, sDir) / rx, dot(diff, sPerp) / ry);
    float d = length(normDiff);
    if (d < 1.08) {
      float strength = clamp(b.w / 4.2, 0.0, 1.0);
      float domeMask = 1.0 - smoothstep(0.0, 1.0, d);
      // Soft ambient-occlusion ring right where vinyl lifts off adhesive
      float ring = exp(-pow((d - 0.88) / 0.13, 2.0));
      // Crescent specular catchlight along upper-left slope of dome
      vec2 slope = vec2(dot(diff, vec2(1.0, 0.0)) / b.z, dot(diff, vec2(0.0, 1.0)) / b.z);
      vec2 hlOff = slope + vec2(0.32, 0.34);
      float catchlight = exp(-dot(hlOff, hlOff) * 10.5) * domeMask;
      // Secondary opposing rim bounce light on bottom-right inner wall of air pocket
      vec2 bounceOff = slope - vec2(0.45, 0.45);
      float rimBounce = exp(-dot(bounceOff, bounceOff) * 8.0) * domeMask * 0.22;

      bubbleRim = max(bubbleRim, ring * strength);
      bubbleSpec = max(bubbleSpec, (catchlight * 0.56 + rimBounce + domeMask * 0.06) * strength);
      bubbleHaze = max(bubbleHaze, pow(domeMask, 0.78) * 0.30 * strength);
    }
  }
  float pixelLuma = dot(finalCol, vec3(0.299, 0.587, 0.114));
  float darkBoost = mix(1.0, 0.32, smoothstep(0.15, 0.85, pixelLuma));
  finalCol = mix(finalCol, vec3(0.84, 0.87, 0.92), bubbleHaze * darkBoost);
  finalCol = mix(finalCol, finalCol * 0.82, bubbleRim * 0.36);
  finalCol += vec3(bubbleSpec + bubbleRim * 0.14);

  // Crease highlight & outer die-cut edge rim
  finalCol += creaseLine * (0.14 + 0.18 * uGloss);
  finalCol += vec3(edgeRim * (0.35 + 0.65 * rimLight));

  // Analytical flap self-shadow cast onto the stuck front face + crease AO
  float selfShadow = computeFlapSelfShadow(vLocal, keyDir);
  finalCol *= curlAO * (1.0 - selfShadow);

  fragColor = vec4(finalCol, outAlpha);
}
`;

const VERT_SHADOW = `${VERT_SHARED}
uniform float uShadowMode; // 0 = dark lifted shadow, 1 = contact shadow, 2 = lifted caustic bounce glow
out vec2 vUv;
out float vLift;
out vec2 vLocalOut;

void main() {
  vec3 wp, wn;
  vec2 lp;
  float peel, lift;
  computeStickerVertex(aUv, wp, wn, lp, peel, lift);

  vec3 proj = wp;
  if (uShadowMode > 1.5) {
    // Soft caustic reflection shifts subtly opposite/downward beneath lifted parts
    proj.x += lift * 0.24;
    proj.y += lift * 0.34 + 2.0;
  } else if (uShadowMode < 0.5) {
    proj.x += lift * 0.34 + 2.5;
    proj.y += lift * 0.48 + 3.5;
  } else {
    proj.x += 0.8;
    proj.y += 1.4;
  }
  proj.z = 0.0;

  vUv = aUv;
  vLift = lift;
  vLocalOut = lp;
  gl_Position = projectToClip(proj);
}
`;

const FRAG_SHADOW = `#version 300 es
precision highp float;
precision highp int;

in vec2 vUv;
in float vLift;
in vec2 vLocalOut;

uniform sampler2D uFront;
uniform float uShadowMode;
uniform float uShadowStrength;
uniform vec3 uGlowTint;
uniform float uGlint;

out vec4 fragColor;

void main() {
  float a = texture(uFront, vUv).a;
  if (a < 0.02) discard;

  if (uShadowMode > 1.5) {
    // Subtle iridescent / silver ambient caustic bounce on the pure black mat ONLY when lifted!
    float liftMask = smoothstep(3.0, 28.0, vLift) / (1.0 + vLift * 0.0075);
    if (liftMask < 0.005) discard;
    float phase = dot(vLocalOut, vec2(0.006, 0.005)) + uGlint * 1.1;
    vec3 prism = 0.58 + 0.42 * cos(6.2831853 * (phase + vec3(0.0, 0.33, 0.67)));
    vec3 col = mix(uGlowTint, prism * uGlowTint * 1.25, 0.55);
    float alpha = a * liftMask * 0.22 * uShadowStrength;
    fragColor = vec4(col, clamp(alpha, 0.0, 0.28));
    return;
  }

  float alpha;
  if (uShadowMode > 0.5) {
    float contact = exp(-vLift * 0.16);
    alpha = a * contact * 0.24 * uShadowStrength;
  } else {
    float liftFactor = smoothstep(0.0, 12.0, vLift) * (0.28 / (1.0 + vLift * 0.0045)) + 0.07;
    alpha = a * liftFactor * uShadowStrength;
  }
  fragColor = vec4(0.0, 0.0, 0.0, clamp(alpha, 0.0, 0.65));
}
`;

const VERT_QUAD = `#version 300 es
precision highp float;
precision highp int;
layout(location = 0) in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const FRAG_BLUR = `#version 300 es
precision highp float;
precision highp int;
in vec2 vUv;
uniform sampler2D uTex;
uniform vec2 uStep;
out vec4 fragColor;

void main() {
  const float w[7] = float[7](0.19648255, 0.17571363, 0.12170275, 0.06559061, 0.02749037, 0.00895781, 0.0022657);
  vec4 acc = texture(uTex, vUv) * w[0];
  for (int i = 1; i < 7; i++) {
    vec2 off = uStep * float(i);
    acc += texture(uTex, vUv + off) * w[i];
    acc += texture(uTex, vUv - off) * w[i];
  }
  fragColor = acc;
}
`;

const FRAG_COPY = `#version 300 es
precision highp float;
precision highp int;
in vec2 vUv;
uniform sampler2D uTex;
out vec4 fragColor;
void main() {
  fragColor = texture(uTex, vUv);
}
`;

const MATERIAL_TYPE_ID = {
  vinyl: 0,
  foil: 1,
  paper: 2,
  rigid: 3,
};

const HOLO_PATTERN_ID = {
  classic: 0,
  brushed: 1,
  cracked: 2,
};

function compileShader(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error(`Shader compile error: ${info}`);
  }
  return sh;
}

function createProgram(gl, vsSrc, fsSrc) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(prog);
    throw new Error(`Program link error: ${info}`);
  }
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  return prog;
}

function getUniforms(gl, prog, names) {
  const map = {};
  for (const name of names) map[name] = gl.getUniformLocation(prog, name);
  return map;
}

function createSubdividedMesh(gl, segX, segY) {
  const verts = [];
  const indices = [];
  for (let y = 0; y <= segY; y++) {
    const v = y / segY;
    for (let x = 0; x <= segX; x++) {
      const u = x / segX;
      verts.push(u, v);
    }
  }
  const stride = segX + 1;
  for (let y = 0; y < segY; y++) {
    for (let x = 0; x < segX; x++) {
      const a = y * stride + x;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);

  const vbo = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  const ibo = gl.createBuffer();
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(indices), gl.STATIC_DRAW);

  gl.bindVertexArray(null);
  return { vao, count: indices.length };
}

function createQuadMesh(gl) {
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  const vbo = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);
  return { vao };
}

export class StickerRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      antialias: true,
      premultipliedAlpha: false,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('WebGL2 is not supported in this browser.');
    this.gl = gl;

    this.stickerProg = createProgram(gl, VERT_STICKER, FRAG_STICKER);
    this.shadowProg = createProgram(gl, VERT_SHADOW, FRAG_SHADOW);
    this.blurProg = createProgram(gl, VERT_QUAD, FRAG_BLUR);
    this.copyProg = createProgram(gl, VERT_QUAD, FRAG_COPY);

    const sharedUniforms = [
      'uViewport', 'uDistance', 'uSize', 'uPos', 'uRot', 'uZ', 'uTilt', 'uPivot',
      'uPeelActive', 'uDir', 'uFold', 'uRadius', 'uAngle',
      'uCreaseCount', 'uCreases', 'uCreaseRadius', 'uShowWear',
      'uBubbleCount', 'uBubbles', 'uBubbleDeform',
    ];

    this.uSticker = getUniforms(gl, this.stickerProg, [
      ...sharedUniforms,
      'uFront', 'uMask', 'uMaterialType', 'uHoloPattern',
      'uGloss', 'uThickness', 'uBackColor',
      'uHolo', 'uBands', 'uDisp', 'uResponse', 'uFlake', 'uInk', 'uDust',
      'uShadowStrength', 'uPointer', 'uPointerOn', 'uGlint',
    ]);
    this.uShadow = getUniforms(gl, this.shadowProg, [
      ...sharedUniforms, 'uFront', 'uShadowMode', 'uShadowStrength', 'uGlowTint', 'uGlint',
    ]);
    this.uBlur = getUniforms(gl, this.blurProg, ['uTex', 'uStep']);
    this.uCopy = getUniforms(gl, this.copyProg, ['uTex']);

    this.mesh = createSubdividedMesh(gl, 140, 176);
    this.quad = createQuadMesh(gl);

    this.textures = new Map();
    this.fboA = null;
    this.fboB = null;
    this.width = 1;
    this.height = 1;
    this.dpr = 1;

    this.resize();
  }

  resize() {
    const gl = this.gl;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = window.innerWidth;
    this.height = window.innerHeight;
    this.canvas.width = Math.max(1, Math.round(this.width * this.dpr));
    this.canvas.height = Math.max(1, Math.round(this.height * this.dpr));

    const sw = Math.max(1, Math.round(this.width * 0.5 * this.dpr));
    const sh = Math.max(1, Math.round(this.height * 0.5 * this.dpr));
    this._destroyFBO(this.fboA);
    this._destroyFBO(this.fboB);
    this.fboA = this._createFBO(sw, sh);
    this.fboB = this._createFBO(sw, sh);
  }

  _createFBO(w, h) {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { fb, tex, w, h };
  }

  _destroyFBO(fbo) {
    if (!fbo) return;
    const gl = this.gl;
    gl.deleteFramebuffer(fbo.fb);
    gl.deleteTexture(fbo.tex);
  }

  deleteStickerTextures(id) {
    const gl = this.gl;
    const existing = this.textures.get(id);
    if (existing) {
      gl.deleteTexture(existing.front);
      gl.deleteTexture(existing.mask);
      this.textures.delete(id);
    }
  }

  uploadStickerTextures(id, frontCanvas, maskPixels, width, height) {
    const gl = this.gl;
    this.deleteStickerTextures(id);

    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);

    const frontTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, frontTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frontCanvas);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    const maskTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, maskTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, maskPixels);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    this.textures.set(id, { front: frontTex, mask: maskTex });
  }

  _setSharedUniforms(u, st, scene, distance) {
    const gl = this.gl;
    gl.uniform2f(u.uViewport, this.width, this.height);
    gl.uniform1f(u.uDistance, distance);
    gl.uniform2f(u.uSize, st.w, st.h);
    gl.uniform2f(u.uPos, st.x, st.y);
    gl.uniform1f(u.uRot, st.rot);
    gl.uniform1f(u.uZ, st.z);
    gl.uniform2f(u.uTilt, st.tiltX, st.tiltY);
    gl.uniform2f(u.uPivot, st.pivotX, st.pivotY);

    gl.uniform1f(u.uPeelActive, st.peelActive ? 1.0 : 0.0);
    gl.uniform2f(u.uDir, st.peelDirX, st.peelDirY);
    gl.uniform1f(u.uFold, st.fold);
    gl.uniform1f(u.uRadius, st.mat.radius);
    gl.uniform1f(u.uAngle, (st.mat.angle * Math.PI) / 180);

    const creaseCount = Math.min(8, st.creases.length);
    gl.uniform1i(u.uCreaseCount, creaseCount);
    if (creaseCount > 0) {
      const crData = new Float32Array(32);
      const crR = new Float32Array(8);
      for (let i = 0; i < creaseCount; i++) {
        const c = st.creases[i];
        crData[i * 4 + 0] = c.dx;
        crData[i * 4 + 1] = c.dy;
        crData[i * 4 + 2] = c.fold;
        crData[i * 4 + 3] = c.angle;
        crR[i] = c.radius;
      }
      gl.uniform4fv(u.uCreases, crData);
      gl.uniform1fv(u.uCreaseRadius, crR);
    }
    gl.uniform1f(u.uShowWear, scene.showWear ? 1.0 : 0.0);

    const bubbleCount = Math.min(4, st.bubbles.length);
    gl.uniform1i(u.uBubbleCount, bubbleCount);
    if (bubbleCount > 0) {
      const bData = new Float32Array(16);
      const bdData = new Float32Array(16);
      for (let i = 0; i < bubbleCount; i++) {
        const b = st.bubbles[i];
        bData[i * 4 + 0] = b.x;
        bData[i * 4 + 1] = b.y;
        bData[i * 4 + 2] = b.r;
        bData[i * 4 + 3] = b.h;
        bdData[i * 4 + 0] = b.axisX ?? 1;
        bdData[i * 4 + 1] = b.axisY ?? 0;
        bdData[i * 4 + 2] = b.squash ?? 0;
        bdData[i * 4 + 3] = b.escaping ? 1 : 0;
      }
      gl.uniform4fv(u.uBubbles, bData);
      gl.uniform4fv(u.uBubbleDeform, bdData);
    }
  }

  render(stickers, scene, pointer) {
    const gl = this.gl;
    const distance = this.height / (2 * Math.tan((12 * Math.PI) / 180));

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);

    for (const st of stickers) {
      const tex = this.textures.get(st.id);
      if (!tex) continue;

      if (scene.shadow > 0.01) {
        // 0. Subtle caustic floor bounce glow on pure black mat when sticker is peeling or lifted!
        const isLifted = st.peelActive || st.z > 2.5 || (scene.showWear && st.creases.length > 0);
        if (isLifted) {
          gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboA.fb);
          gl.viewport(0, 0, this.fboA.w, this.fboA.h);
          gl.clearColor(0, 0, 0, 0);
          gl.clear(gl.COLOR_BUFFER_BIT);

          gl.useProgram(this.shadowProg);
          this._setSharedUniforms(this.uShadow, st, scene, distance);
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, tex.front);
          gl.uniform1i(this.uShadow.uFront, 0);
          gl.uniform1f(this.uShadow.uShadowMode, 2.0);
          gl.uniform1f(this.uShadow.uShadowStrength, scene.shadow * (0.55 + 0.45 * st.holo.strength));
          gl.uniform1f(this.uShadow.uGlint, st.glint);

          // Choose subtle bounce tint matching finish
          const glowTint =
            st.finishKey === 'chrome' || st.finishKey === 'clear'
              ? [0.76, 0.80, 0.98]
              : st.finishKey === 'glitter'
                ? [0.74, 0.80, 0.90]
                : [0.56, 0.58, 0.64];
          gl.uniform3fv(this.uShadow.uGlowTint, glowTint);

          gl.bindVertexArray(this.mesh.vao);
          gl.drawElements(gl.TRIANGLES, this.mesh.count, gl.UNSIGNED_INT, 0);

          // Wide silky blur for atmospheric floor bounce light
          const glowBlurPx = (10.0 + Math.min(24.0, st.z * 0.28 + (st.peelActive ? 7.0 : 0.0))) * this.dpr * 0.5;
          gl.disable(gl.BLEND);

          gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboB.fb);
          gl.useProgram(this.blurProg);
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, this.fboA.tex);
          gl.uniform1i(this.uBlur.uTex, 0);
          gl.uniform2f(this.uBlur.uStep, glowBlurPx / this.fboA.w, 0);
          gl.bindVertexArray(this.quad.vao);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

          gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboA.fb);
          gl.bindTexture(gl.TEXTURE_2D, this.fboB.tex);
          gl.uniform2f(this.uBlur.uStep, 0, glowBlurPx / this.fboA.h);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

          // Composite glow additively onto pure black canvas
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
          gl.viewport(0, 0, this.canvas.width, this.canvas.height);
          gl.enable(gl.BLEND);
          gl.blendFunc(gl.SRC_ALPHA, gl.ONE);

          gl.useProgram(this.copyProg);
          gl.bindTexture(gl.TEXTURE_2D, this.fboA.tex);
          gl.uniform1i(this.uCopy.uTex, 0);
          gl.bindVertexArray(this.quad.vao);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

          gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        }

        // 1. Lifted projected shadow
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboA.fb);
        gl.viewport(0, 0, this.fboA.w, this.fboA.h);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);

        gl.useProgram(this.shadowProg);
        this._setSharedUniforms(this.uShadow, st, scene, distance);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, tex.front);
        gl.uniform1i(this.uShadow.uFront, 0);
        gl.uniform1f(this.uShadow.uShadowMode, 0.0);
        gl.uniform1f(this.uShadow.uShadowStrength, scene.shadow);

        gl.bindVertexArray(this.mesh.vao);
        gl.drawElements(gl.TRIANGLES, this.mesh.count, gl.UNSIGNED_INT, 0);

        // 2. Separable Gaussian blur
        const blurPx = (3.0 + Math.min(20.0, st.z * 0.25 + (st.peelActive ? 5.5 : 0.0))) * this.dpr * 0.5;
        gl.disable(gl.BLEND);

        gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboB.fb);
        gl.useProgram(this.blurProg);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.fboA.tex);
        gl.uniform1i(this.uBlur.uTex, 0);
        gl.uniform2f(this.uBlur.uStep, blurPx / this.fboA.w, 0);
        gl.bindVertexArray(this.quad.vao);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

        gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboA.fb);
        gl.bindTexture(gl.TEXTURE_2D, this.fboB.tex);
        gl.uniform2f(this.uBlur.uStep, 0, blurPx / this.fboA.h);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

        // 3. Composite blurred shadow
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, this.canvas.width, this.canvas.height);
        gl.enable(gl.BLEND);
        gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

        gl.useProgram(this.copyProg);
        gl.bindTexture(gl.TEXTURE_2D, this.fboA.tex);
        gl.uniform1i(this.uCopy.uTex, 0);
        gl.bindVertexArray(this.quad.vao);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

        // 4. Tight contact shadow
        gl.useProgram(this.shadowProg);
        this._setSharedUniforms(this.uShadow, st, scene, distance);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, tex.front);
        gl.uniform1i(this.uShadow.uFront, 0);
        gl.uniform1f(this.uShadow.uShadowMode, 1.0);
        gl.uniform1f(this.uShadow.uShadowStrength, scene.shadow);
        gl.bindVertexArray(this.mesh.vao);
        gl.drawElements(gl.TRIANGLES, this.mesh.count, gl.UNSIGNED_INT, 0);
      }

      // 5. Render sticker in 2 face-culled depth-ordered passes
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.CULL_FACE);

      gl.useProgram(this.stickerProg);
      this._setSharedUniforms(this.uSticker, st, scene, distance);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex.front);
      gl.uniform1i(this.uSticker.uFront, 0);

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, tex.mask);
      gl.uniform1i(this.uSticker.uMask, 1);

      gl.uniform1i(this.uSticker.uMaterialType, MATERIAL_TYPE_ID[st.materialKey] ?? 0);
      gl.uniform1i(this.uSticker.uHoloPattern, HOLO_PATTERN_ID[st.holo.pattern] ?? 0);

      gl.uniform1f(this.uSticker.uGloss, st.mat.gloss);
      gl.uniform1f(this.uSticker.uThickness, st.mat.thickness);
      gl.uniform3fv(this.uSticker.uBackColor, st.mat.back);

      gl.uniform1f(this.uSticker.uHolo, st.holo.strength);
      gl.uniform1f(this.uSticker.uBands, st.holo.bands);
      gl.uniform1f(this.uSticker.uDisp, st.holo.dispersion);
      gl.uniform1f(this.uSticker.uResponse, st.holo.response);
      gl.uniform1f(this.uSticker.uFlake, st.holo.flake);
      gl.uniform1f(this.uSticker.uInk, st.holo.ink);
      gl.uniform1f(this.uSticker.uDust, st.dust);
      gl.uniform1f(this.uSticker.uShadowStrength, scene.shadow);

      const pOn = scene.pointerLight ? st.lightLevel : 0.0;
      gl.uniform2f(this.uSticker.uPointer, pointer.x, pointer.y);
      gl.uniform1f(this.uSticker.uPointerOn, pOn);
      gl.uniform1f(this.uSticker.uGlint, st.glint);

      gl.bindVertexArray(this.mesh.vao);

      // Pass A: Front face (stuck portion & rising curl, receiving flap self-shadow)
      gl.cullFace(gl.BACK);
      gl.drawElements(gl.TRIANGLES, this.mesh.count, gl.UNSIGNED_INT, 0);

      // Reset depth buffer before Pass B so the flipped-over back flap ALWAYS renders cleanly
      // above any curled creases on the stuck front sheet underneath (zero interpenetration!)
      gl.clear(gl.DEPTH_BUFFER_BIT);

      // Pass B: Back face (flipped material-specific adhesive flap)
      gl.cullFace(gl.FRONT);
      gl.drawElements(gl.TRIANGLES, this.mesh.count, gl.UNSIGNED_INT, 0);

      gl.disable(gl.CULL_FACE);
      gl.disable(gl.DEPTH_TEST);
    }
  }
}
