// Skynet Abyssal Mercury Pool — Real-Time 2.5D Optical WebGL2 Engine
// Preserves 100% native 4K photographic sharpness while animating:
//   1. Perspective-projected 3D liquid-mercury ripples + slope-coupled silver specular sheen
//   2. Living 2.5D Optical Eye inside the locked smoked crystal sphere:
//        - True 3D spherical gaze tracking (cursor + autonomous saccades + ripple glance)
//        - Localized optical pupil/iris dilation, breathing, and crisp Core Pulse focus-snap
//        - Dual-phase seamless liquid-crystal iris filament circulation
//        - Gaze-coupled internal crimson dome bounce & synchronized mercury reflection column
//   3. Counter-rotating 3D brushed-chrome Vernier rings:
//        - Exact 4-harmonic analytical ring curves locked sub-pixel to both chrome hoops
//        - Counter-rotating engraved millimeter Vernier scales with adaptive light/dark metal contrast
//        - True depth occlusion behind smoked crystal orb + over/under weave at the 6 o'clock X-junction
//        - Rotating brushed-chrome rim speculars, cardinal index glints, and flywheel inertia
//   4. Interactive 3D perspective click ripples, eye-glance reaction, and Core Pulse shockwaves

export const SKYNET_MERCURY_META = Object.freeze({
  workspace: Object.freeze({
    orig_w: 3840,
    orig_h: 2160,
    orb_cx: 0.702021,
    orb_cy: 0.454926,
    orb_rx: 0.082083,
    orb_ry: 0.145926,
    ruby_cx: 0.701065,
    ruby_cy: 0.451876,
    pool_cx: 0.702021,
    pool_cy: 0.568,
    horizon_y: 0.235,
    rings: Object.freeze([
      Object.freeze({
        cx: 0.700563,
        cy: 0.457381,
        a: 0.239178,
        b: 0.096311,
        rad: 0.447153,
        h1: Object.freeze([0.0, 0.0, 0.0, 0.0]),
        h2: Object.freeze([0.002, 0.0, 0.0015, 0.006]),
      }),
      Object.freeze({
        cx: 0.700458,
        cy: 0.457104,
        a: 0.237326,
        b: 0.09307,
        rad: -0.416785,
        h1: Object.freeze([0.0, -0.008, 0.008, -0.02]),
        h2: Object.freeze([0.003, 0.0, 0.003, -0.0015]),
      }),
    ]),
  }),
  core: Object.freeze({
    orig_w: 3840,
    orig_h: 2160,
    orb_cx: 0.505021,
    orb_cy: 0.419926,
    orb_rx: 0.097271,
    orb_ry: 0.172926,
    ruby_cx: 0.504499,
    ruby_cy: 0.416063,
    pool_cx: 0.505021,
    pool_cy: 0.558,
    horizon_y: 0.185,
    rings: Object.freeze([
      Object.freeze({
        cx: 0.503562,
        cy: 0.421533,
        a: 0.28014,
        b: 0.114131,
        rad: 0.447153,
        h1: Object.freeze([0.0, 0.003, 0.0, 0.0025]),
        h2: Object.freeze([0.004, -0.002, 0.006, 0.0015]),
      }),
      Object.freeze({
        cx: 0.503979,
        cy: 0.42107,
        a: 0.281529,
        b: 0.108113,
        rad: -0.416785,
        h1: Object.freeze([0.0, 0.0, 0.0, -0.02]),
        h2: Object.freeze([0.0, -0.002, 0.006, 0.0]),
      }),
    ]),
  }),
});

export const SKYNET_MERCURY_PRESETS = Object.freeze({
  subtle: Object.freeze({
    speed: 0.72,
    rippleAmp: 0.58,
    sheenAmp: 0.62,
    rubyAmp: 0.72,
    glassAmp: 0.70,
    ringAmp: 0.80,
    eyeAmp: 0.68,
    parallaxAmp: 0.75,
  }),
  living: Object.freeze({
    speed: 1.0,
    rippleAmp: 1.0,
    sheenAmp: 1.0,
    rubyAmp: 1.0,
    glassAmp: 1.0,
    ringAmp: 1.0,
    eyeAmp: 1.0,
    parallaxAmp: 1.0,
  }),
  fluid: Object.freeze({
    speed: 1.32,
    rippleAmp: 1.48,
    sheenAmp: 1.42,
    rubyAmp: 1.28,
    glassAmp: 1.25,
    ringAmp: 1.32,
    eyeAmp: 1.35,
    parallaxAmp: 1.15,
  }),
});

const MAX_PIXELS = 3840 * 2160;

const VERT_SRC = `#version 300 es
precision highp float;
const vec2 POS[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
out vec2 vScreenUv;
void main() {
  vec2 p = POS[gl_VertexID];
  vScreenUv = vec2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

const FRAG_SRC = `#version 300 es
precision highp float;

in vec2 vScreenUv;
out vec4 outColor;

uniform sampler2D uCleanPlate; // Native 4K plate with static Vernier ticks surgically cleaned
uniform sampler2D uMask;       // Lossless opaque RGB mask: R=pool, G=orbGlass, B=ringChrome

uniform vec2 uViewport;
uniform vec2 uPlateSize;
uniform vec2 uAnchor;
uniform float uUltrawide;
uniform float uIsCore;

uniform float uTime;
uniform float uSpeed;
uniform float uRippleAmp;
uniform float uSheenAmp;
uniform float uRubyAmp;
uniform float uGlassAmp;
uniform float uRingAmp;
uniform float uEyeAmp;

uniform float uStateMode;      // 0 = idle, 1 = working, 2 = waiting
uniform vec2 uPointer;         // Normalized cursor (-1..1, -1..1)
uniform float uParallaxAmp;

// Live Optical Eye kinematics (integrated smoothly in JS with spring inertia & saccades)
uniform vec2 uEyeGaze;         // Spherical gaze vector (-1..1, -1..1), length <= 1
uniform float uEyeDilate;      // Optical iris/pupil dilation (-0.28..+0.28)
uniform float uEyeFlash;       // Focus-snap transient energy (0..1)
uniform float uFlowPhase;      // Continuously integrated crystal iris circulation phase

// Live Counter-Rotating Vernier Ring angles (integrated smoothly in JS with flywheel inertia)
uniform vec2 uRingAngles;      // (ring0_cw_rad, ring1_ccw_rad)

// Fitted exact plate optical geometry (in plate UV 0..1)
uniform vec2 uOrbCenter;
uniform vec2 uOrbRadius;       // (rx, ry)
uniform vec2 uRubyCenter;
uniform vec2 uPoolCenter;
uniform float uHorizonY;

// Exact 4-harmonic analytical curves for Ring 0 (NW-SE) and Ring 1 (NE-SW)
uniform vec4 uRingGeom0;
uniform vec4 uRingGeom1;
uniform vec2 uRingRot;
uniform vec4 uRingH1_0;
uniform vec4 uRingH2_0;
uniform vec4 uRingH1_1;
uniform vec4 uRingH2_1;

// Up to 6 interactive damped 3D pool ripples: xy = world (wx, wz), z = birthTime, w = strength
uniform vec4 uPulses[6];

const float TAU = 6.28318530718;

// Map screen UV (0..1, top-down) -> plate UV (0..1, top-down) + ultrawide edge alpha
vec3 mapScreenToPlate(vec2 suv) {
  float vpAspect = uViewport.x / max(1.0, uViewport.y);
  float plAspect = uPlateSize.x / max(1.0, uPlateSize.y);

  vec2 par = -uPointer * vec2(0.0055, 0.0038) * uParallaxAmp;
  vec2 uv;
  float edgeMask = 1.0;

  if (uUltrawide > 0.5) {
    float plateWFrac = plAspect / max(0.1, vpAspect);
    float x0 = uIsCore > 0.5 ? (0.5 - plateWFrac * 0.5) : (1.0 - plateWFrac);
    uv.x = (suv.x - x0) / max(0.001, plateWFrac);
    uv.y = suv.y;
    uv = (uv - 0.5) / 1.018 + 0.5 + par;
    if (uIsCore > 0.5) {
      edgeMask = smoothstep(0.0, 0.12, uv.x) * smoothstep(1.0, 0.88, uv.x);
    } else {
      edgeMask = smoothstep(0.0, 0.16, uv.x);
    }
  } else {
    vec2 scale = vec2(1.0);
    if (vpAspect > plAspect) {
      scale.y = plAspect / vpAspect;
    } else {
      scale.x = vpAspect / plAspect;
    }
    scale /= 1.018;
    uv = (suv - uAnchor) * scale + uAnchor + par;
  }

  return vec3(uv, edgeMask);
}

// Project plate UV onto the 3D horizontal mercury pool plane
vec2 plateToPoolWorld(vec2 uv, float plAspect) {
  float vEff = max(uv.y - uHorizonY, 0.032);
  float z = 1.0 / vEff;
  float z0 = 1.0 / max(uPoolCenter.y - uHorizonY, 0.05);
  float wx = (uv.x - uPoolCenter.x) * plAspect * z;
  float wz = (z - z0) * 1.08;
  return vec2(wx, wz);
}

// Multi-harmonic liquid-mercury wave height & slope at 3D world point p -> vec3(height, dH_dx, dH_dz)
vec3 evalMercuryWaves(vec2 p, float t, float speedMult, float stateEnergy) {
  float r = length(p) + 1e-4;
  float theta = atan(p.y, p.x);
  vec2 dir = p / r;

  float env = smoothstep(0.08, 0.44, r) * exp(-max(0.0, r - 0.55) * 0.24);

  float k1 = 13.8;
  float w1 = 1.18 * speedMult;
  float organicWarp = 0.34 * sin(3.0 * theta + r * 2.2 - t * 0.34 * speedMult)
                    + 0.22 * cos(5.0 * theta - r * 3.1 + t * 0.26 * speedMult);
  float ph1 = r * k1 - t * w1 + organicWarp;
  float h1 = sin(ph1);
  float dh1_dr = cos(ph1) * k1;

  float k2 = 21.5;
  float w2 = 1.82 * speedMult;
  float ph2 = r * k2 - t * w2 + 0.45 * cos(2.0 * theta + r * 1.7 + t * 0.21 * speedMult);
  float h2 = sin(ph2) * 0.42;
  float dh2_dr = cos(ph2) * k2 * 0.42;

  float k3 = 6.2;
  float w3 = 0.55 * speedMult;
  float ph3 = r * k3 - t * w3;
  float h3 = sin(ph3) * 0.55;
  float dh3_dr = cos(ph3) * k3 * 0.55;

  float dH_dtheta = (0.34 * 3.0 * cos(3.0 * theta + r * 2.2 - t * 0.34 * speedMult)
                   - 0.22 * 5.0 * sin(5.0 * theta - r * 3.1 + t * 0.26 * speedMult)) * cos(ph1) * 0.16;

  float energyBoost = 1.0 + 0.38 * stateEnergy;
  float hTotal = (h1 * 0.62 + h2 * 0.38 + h3 * 0.30) * env * energyBoost;
  float dH_dr = (dh1_dr * 0.62 + dh2_dr * 0.38 + dh3_dr * 0.30) * env * energyBoost * 0.072;

  vec2 perp = vec2(-dir.y, dir.x);
  vec2 grad = dir * dH_dr + perp * (dH_dtheta * env * energyBoost / max(0.35, r) * 0.14);

  for (int i = 0; i < 6; i++) {
    vec4 pulse = uPulses[i];
    if (pulse.w <= 0.001) continue;
    float age = t - pulse.z;
    if (age < 0.0 || age > 6.5) continue;

    vec2 dp = p - pulse.xy;
    float pr = length(dp) + 1e-4;
    vec2 pdir = dp / pr;

    float front = age * 0.72;
    float diff = pr - front;
    float packetWidth = 0.22 + age * 0.055;
    float envelope = exp(-(diff * diff) / (packetWidth * packetWidth))
                   * exp(-age * 0.52)
                   * smoothstep(0.0, 0.10, age)
                   * pulse.w;
    float pFreq = 22.0;
    float pWave = sin(diff * pFreq);
    float pSlope = cos(diff * pFreq) * envelope * 1.65;

    hTotal += pWave * envelope * 1.25;
    grad += pdir * pSlope;
  }

  return vec3(hTotal, grad.x, grad.y);
}

float evalRubyEnergy(vec3 rgb) {
  float redness = max(0.0, rgb.r - 0.5 * (rgb.g + rgb.b));
  return smoothstep(0.032, 0.30, redness);
}

void ringCurveAndDeriv(float phi, float a, float b, vec4 h1, vec4 h2, out vec2 pos, out vec2 deriv) {
  float cp = cos(phi), sp = sin(phi);
  float c2 = cos(2.0 * phi), s2 = sin(2.0 * phi);
  float c3 = cos(3.0 * phi), s3 = sin(3.0 * phi);
  float c4 = cos(4.0 * phi), s4 = sin(4.0 * phi);

  float m = 1.0 + h1.x * cp + h1.y * sp + h1.z * c2 + h1.w * s2
                + h2.x * c3 + h2.y * s3 + h2.z * c4 + h2.w * s4;
  float dm = -h1.x * sp + h1.y * cp
           + 2.0 * (-h1.z * s2 + h1.w * c2)
           + 3.0 * (-h2.x * s3 + h2.y * c3)
           + 4.0 * (-h2.z * s4 + h2.w * c4);

  pos = vec2(a * m * cp, b * m * sp);
  deriv = vec2(a * (dm * cp - m * sp), b * (dm * sp + m * cp));
}

// Returns vec4(signedDist_iso, phi_rad, arcSpeed_ds_dphi, validFlag)
vec4 evalRingSDF(vec2 uv, float plAspect, vec4 geom, float rotRad, vec4 h1, vec4 h2) {
  vec2 dIso = vec2((uv.x - geom.x) * plAspect, uv.y - geom.y);
  float cr = cos(rotRad), sr = sin(rotRad);
  vec2 l = vec2(dIso.x * cr + dIso.y * sr, -dIso.x * sr + dIso.y * cr);

  float rRough = length(l);
  if (rRough > geom.z * 1.24 || rRough < geom.w * 0.52) {
    return vec4(9.0, 0.0, 1.0, 0.0);
  }

  float a = geom.z, b = geom.w;
  float phi = atan(l.y / b, l.x / a);

  vec2 cPos, cDer;
  for (int it = 0; it < 2; it++) {
    ringCurveAndDeriv(phi, a, b, h1, h2, cPos, cDer);
    vec2 err = l - cPos;
    float dphi = dot(err, cDer) / max(1e-6, dot(cDer, cDer));
    phi += clamp(dphi, -0.35, 0.35);
  }
  ringCurveAndDeriv(phi, a, b, h1, h2, cPos, cDer);

  float ds = length(cDer) + 1e-6;
  vec2 nOut = vec2(cDer.y, -cDer.x) / ds;
  if (dot(nOut, cPos) < 0.0) nOut = -nOut;
  float sd = dot(l - cPos, nOut);
  return vec4(sd, phi, ds, 1.0);
}

vec3 sampleOrbSafe(vec2 origUv, vec2 targetUv) {
  vec2 clamped = clamp(targetUv, vec2(0.001), vec2(0.999));
  float safeG = texture(uMask, clamped).g;
  vec2 finalUv = mix(origUv, clamped, smoothstep(0.45, 0.94, safeG));
  return texture(uCleanPlate, finalUv).rgb;
}

void shadeVernierRing(
  inout vec3 col,
  vec3 bgCol,
  vec4 sdf,
  float frontVis,
  float rotAngle,
  float pxIso,
  float uTimeLocal,
  float speedMult,
  float isWorking,
  float isWaiting,
  float breath,
  float ringAmp,
  float rubyAmp,
  vec2 gazeShift,
  float uvX
) {
  if (sdf.w < 0.5 || frontVis <= 0.004) return;
  float sd = sdf.x;
  float phi = sdf.y;
  float ds = sdf.z;

  // 1. Engraved millimeter Vernier ticks (inner flange: sd in [-0.022, -0.0014])
  if (sd < -0.0010 && sd > -0.0235) {
    float inward = -sd;
    float rotPhi = phi + rotAngle;

    const float N_TICKS = 180.0;
    float tCoord = rotPhi * (N_TICKS / TAU);
    float tIdx = floor(tCoord + 0.5);
    float tFrac = tCoord - tIdx;

    float tangDist = abs(tFrac) * (TAU / N_TICKS) * ds;
    float tangSigned = tFrac * (TAU / N_TICKS) * ds;

    float m10 = mod(mod(tIdx, 10.0) + 10.0, 10.0);
    float m5  = mod(mod(tIdx, 5.0) + 5.0, 5.0);
    float m45 = mod(mod(tIdx, 45.0) + 45.0, 45.0);

    float isCardinal = step(m45, 0.5);
    float isMajor    = step(m10, 0.5);
    float isMedium   = step(m5, 0.5);

    float perspLen = 0.88 + 0.20 * abs(cos(phi));
    float tickLen = mix(0.0064, 0.0102, isMedium);
    tickLen = mix(tickLen, 0.0146, isMajor);
    tickLen = mix(tickLen, 0.0178, isCardinal);
    tickLen *= perspLen;

    float startMask = smoothstep(0.0013, 0.0024, inward);
    float tipMask   = 1.0 - smoothstep(tickLen - pxIso * 1.4, tickLen + pxIso * 0.9, inward);
    float radialProfile = startMask * tipMask;

    if (radialProfile > 0.002) {
      float halfW = max(pxIso * 0.52, mix(0.00048, 0.00072, isMajor));
      halfW = mix(halfW, max(pxIso * 0.72, 0.00095), isCardinal);
      float tipTaper = mix(1.0, 0.62, clamp((inward - 0.002) / max(0.003, tickLen), 0.0, 1.0));
      halfW *= tipTaper;

      float tickAlpha = 1.0 - smoothstep(halfW * 0.45, halfW + pxIso * 0.75, tangDist);

      float shadowDist = abs(tangSigned - halfW * 1.15);
      float shadowAlpha = (1.0 - smoothstep(halfW * 0.4, halfW + pxIso * 0.95, shadowDist)) * radialProfile;

      float frontArc = smoothstep(-0.25, 0.75, sin(phi));
      float wingHighlight = 0.55 + 0.45 * pow(abs(cos(phi)), 1.3);
      float studioCatch = (0.58 + 0.42 * max(frontArc, wingHighlight))
                        * (0.85 + 0.25 * cos(phi * 2.0 - uTimeLocal * 0.42 * speedMult + uPointer.x * 1.2));

      float hierarchy = mix(0.64, 0.84, isMedium);
      hierarchy = mix(hierarchy, 1.0, isMajor);
      hierarchy = mix(hierarchy, 1.12, isCardinal);

      float bgLum = dot(bgCol, vec3(0.299, 0.587, 0.114));
      float brightBg = smoothstep(0.26, 0.58, bgLum);

      float nearBottomCenter = smoothstep(0.35, 0.95, sin(phi))
                             * exp(-pow((uvX - (uOrbCenter.x + gazeShift.x * 0.4)) / max(0.03, uOrbRadius.x * 1.05), 2.0));
      vec3 accentTint = mix(vec3(1.0, 0.32, 0.36), vec3(1.0, 0.70, 0.30), isWaiting * 0.55);

      vec3 silverCol = vec3(0.86, 0.91, 0.97) * studioCatch * hierarchy;
      silverCol = mix(silverCol, mix(silverCol, accentTint * 1.15, 0.45), nearBottomCenter * (0.28 + 0.32 * breath) * rubyAmp);

      float darkEtch = shadowAlpha * mix(0.22, 0.54, brightBg) * frontVis * clamp(ringAmp, 0.0, 1.3);
      col *= (1.0 - darkEtch);

      float visStrength = tickAlpha * radialProfile * frontVis * clamp(ringAmp, 0.0, 1.35);
      vec3 brightMercuryTick = mix(vec3(0.16, 0.19, 0.24), vec3(0.96, 0.98, 1.0), 0.35 + 0.45 * isMajor);
      vec3 finalTickCol = mix(silverCol, brightMercuryTick, brightBg * 0.72);

      float tipFade = mix(1.0, 0.65, clamp((inward - 0.002) / max(0.003, tickLen), 0.0, 1.0));
      col = mix(col, finalTickCol, clamp(visStrength * (0.78 - 0.18 * brightBg) * tipFade, 0.0, 0.92));

      if (isCardinal > 0.5) {
        float pipR = length(vec2(tangDist, inward - 0.0032));
        float pip = 1.0 - smoothstep(pxIso * 0.85, pxIso * 2.1, pipR);
        vec3 pipCol = mix(vec3(0.95, 0.98, 1.0), accentTint, isWorking * 0.65 + isWaiting * 0.45);
        col += pipCol * pip * frontVis * (0.35 + 0.35 * isWorking) * clamp(ringAmp, 0.0, 1.4);
      }
    }
  }

  // 2. Rotating brushed-chrome specular sheen on the outer steel hoop
  if (abs(sd - 0.0004) < 0.0044) {
    float hoopMask = (1.0 - smoothstep(0.0018, 0.0042, abs(sd - 0.0004))) * frontVis;
    float rotPhi = phi + rotAngle;

    float brushed = 0.5 + 0.5 * sin(rotPhi * 18.0) * 0.35 + 0.5 * cos(rotPhi * 6.0) * 0.65;
    float glint1 = pow(0.5 + 0.5 * cos(rotPhi * 2.0 + uPointer.x * 1.1), 10.0);
    float glint2 = pow(0.5 + 0.5 * cos(phi * 2.0 - uTimeLocal * 0.48 * speedMult - uPointer.y * 0.9 + 1.0), 12.0);
    float cardinalBevel = pow(0.5 + 0.5 * cos(rotPhi * 4.0), 36.0);

    float ringLum = dot(bgCol, vec3(0.299, 0.587, 0.114));
    float specBase = 0.32 + 0.68 * smoothstep(0.10, 0.62, ringLum);

    float nearEyeFront = smoothstep(0.15, 0.92, sin(phi))
                       * exp(-pow((uvX - (uOrbCenter.x + gazeShift.x * 0.5)) / max(0.03, uOrbRadius.x * 1.05), 2.0));
    vec3 ringBounceTint = mix(vec3(1.0, 0.28, 0.32), vec3(1.0, 0.68, 0.28), isWaiting * 0.55);

    vec3 chromeSheen = vec3(0.92, 0.96, 1.0) * (glint1 * 0.22 + glint2 * 0.16 + cardinalBevel * (0.28 + 0.16 * isWorking) + brushed * 0.045) * specBase
                     + ringBounceTint * nearEyeFront * (0.065 + 0.085 * breath) * rubyAmp;

    col += chromeSheen * hoopMask * ringAmp;
  }
}

void main() {
  vec3 mapped = mapScreenToPlate(vScreenUv);
  vec2 uv = mapped.xy;
  float edgeMask = mapped.z;

  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0 || edgeMask <= 0.001) {
    outColor = vec4(0.008, 0.010, 0.014, 1.0);
    return;
  }

  vec3 mask = texture(uMask, uv).rgb;
  float poolMask = mask.r;
  float orbMask  = mask.g;

  vec3 baseCol = texture(uCleanPlate, uv).rgb;
  float rubyMask = evalRubyEnergy(baseCol);
  float plAspect = uPlateSize.x / max(1.0, uPlateSize.y);
  float t = uTime;

  float isWorking = smoothstep(0.2, 0.8, uStateMode) * (1.0 - smoothstep(1.2, 1.8, uStateMode));
  float isWaiting = smoothstep(1.2, 1.8, uStateMode);
  float speedMult = uSpeed * (1.0 + 0.55 * isWorking - 0.18 * isWaiting);

  float breathRate = mix(0.92, 2.35, isWorking);
  breathRate = mix(breathRate, 0.72, isWaiting);
  float breathRaw = 0.5 + 0.5 * sin(t * breathRate)
                  + 0.14 * sin(t * breathRate * 2.17 + 0.8)
                  + 0.06 * cos(t * breathRate * 0.43);
  float breath = clamp(breathRaw / 1.16, 0.0, 1.0);
  float breathSigned = (breath - 0.45) * 2.0;

  vec2 gazeOrb = uEyeGaze * 0.155 * uEyeAmp;
  vec2 gazeUv  = gazeOrb * uOrbRadius;

  vec3 col = baseCol;

  // 1. Liquid mercury pool — 3D perspective ripples + slope specular sheen
  if (poolMask > 0.004 && (uRippleAmp > 0.001 || uSheenAmp > 0.001 || uRubyAmp > 0.001)) {
    vec2 pWorld = plateToPoolWorld(uv, plAspect);
    vec3 wave = evalMercuryWaves(pWorld, t, speedMult, isWorking);
    vec2 wGrad = wave.yz;

    float depthScale = clamp((uv.y - uHorizonY) / 0.58, 0.18, 1.35);
    vec2 disp = vec2(wGrad.x * 0.00145, wGrad.y * 0.00335) * depthScale * poolMask * uRippleAmp;
    disp = clamp(disp, vec2(-0.0095), vec2(0.0095));

    vec2 uvDisp = clamp(uv + disp, vec2(0.001), vec2(0.999));
    float targetPool = texture(uMask, uvDisp).r;
    float safeFactor = smoothstep(0.35, 0.92, targetPool);
    vec2 finalUv = mix(uv, uvDisp, safeFactor);

    vec3 poolSample = texture(uCleanPlate, finalUv).rgb;
    float sampleRuby = evalRubyEnergy(poolSample);
    float lum = dot(poolSample, vec3(0.299, 0.587, 0.114));

    vec2 lightDir2D = normalize(vec2(-0.28 + uPointer.x * 0.22, -0.94 + uPointer.y * 0.14));
    float slopeLight = dot(wGrad, lightDir2D);

    float metalReflect = smoothstep(0.025, 0.38, lum);
    float brightCrest  = smoothstep(0.18, 0.78, lum);

    float sheenFactor = 1.0 + slopeLight * 0.24 * uSheenAmp * poolMask * metalReflect;
    poolSample *= clamp(sheenFactor, 0.74, 1.34);

    float crestGlint = pow(max(0.0, slopeLight), 2.1) * (0.095 + 0.12 * brightCrest) * uSheenAmp * poolMask * metalReflect;
    poolSample += vec3(0.88, 0.93, 1.0) * crestGlint;

    float poolRuby = max(rubyMask, sampleRuby) * poolMask;
    if ((poolRuby > 0.01 || brightCrest > 0.05) && uRubyAmp > 0.001) {
      float reflX = uPoolCenter.x + gazeUv.x * 0.45;
      float colDist = abs(uv.x - reflX) / max(0.04, uOrbRadius.x * 1.45);
      float columnWeight = exp(-colDist * colDist * 0.65);
      float travelPhase = 0.5 + 0.5 * sin(pWorld.y * 9.5 - t * (1.35 * speedMult));
      float rubyMod = (breathSigned * 0.30 + (travelPhase - 0.45) * 0.24 + max(0.0, slopeLight) * 0.28 + uEyeFlash * 0.48) * uRubyAmp;

      vec3 accentTint = mix(vec3(1.0, 0.18, 0.26), vec3(1.0, 0.62, 0.18), isWaiting * 0.55);
      poolSample += accentTint * poolRuby * columnWeight * clamp(rubyMod, -0.18, 0.85) * 0.55;
      poolSample += accentTint * brightCrest * columnWeight * (0.045 + 0.055 * isWorking + 0.10 * uEyeFlash) * (0.4 + 0.6 * breath) * uRubyAmp * smoothstep(0.05, 0.35, uv.y - uPoolCenter.y + 0.08);
    }

    col = mix(col, poolSample, poolMask);
  }

  // 2. Living 2.5D Optical Eye — spherical gaze, iris dilation & liquid-crystal flow
  if (orbMask > 0.004) {
    vec2 rel = (uv - uOrbCenter) / max(vec2(0.001), uOrbRadius);
    float rOrb = length(rel);
    float zSphere = sqrt(max(0.0, 1.0 - min(1.0, rOrb * rOrb)));
    vec3 N = normalize(vec3(rel.x, -rel.y, max(0.05, zSphere)));
    vec2 rubyRel0 = (uRubyCenter - uOrbCenter) / max(vec2(0.001), uOrbRadius);

    float gazeFalloff = pow(1.0 - smoothstep(0.0, 0.84, rOrb), 1.38);
    vec2 relUnwarped = rel - gazeOrb * gazeFalloff;

    float gMag = length(gazeOrb);
    if (gMag > 0.001) {
      vec2 gDir = gazeOrb / gMag;
      vec2 dEye = relUnwarped - rubyRel0;
      float fMask = 1.0 - smoothstep(0.0, 0.62, length(dEye));
      relUnwarped += gDir * (dot(dEye, gDir) * gMag * 0.38 * fMask);
    }

    vec2 eRel = relUnwarped - rubyRel0;
    float rEye = length(eRel);
    float irisZone = 1.0 - smoothstep(0.0, 0.56, rEye);
    float irisBell = irisZone * irisZone * (3.0 - 2.0 * irisZone);
    float dilateClamped = clamp(uEyeDilate * uEyeAmp, -0.34, 0.30);
    float dilateScale = 1.0 - dilateClamped * 0.64 * irisBell;
    vec2 eRelDilated = eRel * dilateScale;

    vec2 baseEyeRel = rubyRel0 + eRelDilated;
    vec2 eyeSampleUv = uOrbCenter + baseEyeRel * uOrbRadius;

    vec3 orbCol;
    if (uGlassAmp > 0.001 && rEye < 0.56) {
      float swirlRing = smoothstep(0.03, 0.15, rEye) * (1.0 - smoothstep(0.36, 0.54, rEye));
      if (swirlRing > 0.002) {
        float ph0 = fract(uFlowPhase);
        float ph1 = fract(uFlowPhase + 0.5);
        float blendW = abs(2.0 * ph0 - 1.0);

        float maxTwist = 0.24 * uGlassAmp * (0.65 + 0.35 * uEyeAmp) * swirlRing;
        float a0 = (ph0 - 0.5) * maxTwist;
        float a1 = (ph1 - 0.5) * maxTwist;

        float c0 = cos(a0), s0 = sin(a0);
        float c1 = cos(a1), s1 = sin(a1);
        vec2 r0 = vec2(eRelDilated.x * c0 - eRelDilated.y * s0, eRelDilated.x * s0 + eRelDilated.y * c0);
        vec2 r1 = vec2(eRelDilated.x * c1 - eRelDilated.y * s1, eRelDilated.x * s1 + eRelDilated.y * c1);

        float microBreath = sin(t * (1.4 + 0.8 * isWorking) + rEye * 11.0) * 0.008 * swirlRing * uGlassAmp;
        vec2 uv0 = uOrbCenter + (rubyRel0 + r0 * (1.0 + microBreath)) * uOrbRadius;
        vec2 uv1 = uOrbCenter + (rubyRel0 + r1 * (1.0 - microBreath)) * uOrbRadius;

        orbCol = mix(sampleOrbSafe(uv, uv0), sampleOrbSafe(uv, uv1), blendW);
      } else {
        orbCol = sampleOrbSafe(uv, eyeSampleUv);
      }
    } else {
      orbCol = sampleOrbSafe(uv, eyeSampleUv);
    }

    float outerShellMask = smoothstep(0.56, 0.82, rOrb);
    orbCol = mix(orbCol, baseCol, outerShellMask * 0.72);

    if (uGlassAmp > 0.001) {
      vec3 V = vec3(0.0, 0.0, 1.0);
      vec3 L = normalize(vec3(-0.32 + uPointer.x * 0.45, 0.68 - uPointer.y * 0.35, 0.65));
      vec3 H = normalize(L + V);
      float spec = pow(max(0.0, dot(N, H)), 42.0);
      float fresnel = pow(1.0 - zSphere, 2.8);
      vec3 L2 = normalize(vec3(sin(t * 0.38) * 0.52, 0.78, 0.55));
      float spec2 = pow(max(0.0, dot(N, normalize(L2 + V))), 28.0);

      float upperArc = smoothstep(-0.35, 0.65, -rel.y);
      vec3 glassSheen = vec3(0.86, 0.92, 1.0) * ((spec * 0.14 + spec2 * 0.085) * upperArc + fresnel * 0.055 * (0.5 + 0.5 * upperArc));
      orbCol += glassSheen * orbMask * uGlassAmp;
    }

    if (uRubyAmp > 0.001) {
      vec2 liveEyeUv = uRubyCenter + gazeUv;
      vec2 rRel = (uv - liveEyeUv) / max(vec2(0.001), uOrbRadius);
      float rCore = length(rRel);

      vec3 coreTint = mix(vec3(1.0, 0.20, 0.27), vec3(1.0, 0.62, 0.20), isWaiting * 0.55);
      vec3 hotTint  = mix(vec3(1.0, 0.78, 0.76), vec3(1.0, 0.90, 0.66), isWaiting * 0.55);

      float focusSharp = 1.0 - dilateClamped * 0.75;
      float coreHalo = exp(-rCore * rCore * 5.2 * focusSharp);
      float innerSpark = exp(-rCore * rCore * 28.0 * focusSharp);
      float sampleEyeRuby = evalRubyEnergy(orbCol);

      float rimBand = smoothstep(0.76, 0.97, rOrb) * (1.0 - smoothstep(0.97, 1.005, rOrb));
      float gazeSide = gMag > 0.001 ? pow(max(0.0, dot(normalize(rel + 1e-4), gazeOrb / gMag)), 1.8) : 0.0;
      float topRubyRim = rubyMask * smoothstep(0.65, 0.98, -rel.y) * (1.0 + max(0.0, -uEyeGaze.y) * 0.42 * uEyeAmp);

      float pulseBoost = (breathSigned * 0.22 + isWorking * 0.16 * breath + uEyeFlash * 0.55) * uRubyAmp;
      vec3 headroom = 1.0 - orbCol * 0.78;
      orbCol += headroom * coreTint * (coreHalo * 0.26 + sampleEyeRuby * 0.24 + topRubyRim * 0.35) * pulseBoost;
      orbCol += headroom * coreTint * rimBand * gazeSide * gMag * (0.34 + 0.18 * breath) * uRubyAmp;
      orbCol += headroom * hotTint * innerSpark * max(0.0, breathSigned * 0.18 + isWorking * 0.14 + uEyeFlash * 0.62) * uRubyAmp;
    }

    col = mix(col, orbCol, orbMask);
  }

  // 3. Counter-rotating 3D chrome Vernier rings
  if (uRingAmp > 0.001) {
    vec4 sdf0 = evalRingSDF(uv, plAspect, uRingGeom0, uRingRot.x, uRingH1_0, uRingH2_0);
    vec4 sdf1 = evalRingSDF(uv, plAspect, uRingGeom1, uRingRot.y, uRingH1_1, uRingH2_1);

    if (sdf0.w > 0.5 || sdf1.w > 0.5) {
      float dOrbIso = length(vec2((uv.x - uOrbCenter.x) * plAspect, uv.y - uOrbCenter.y));
      float orbR = uOrbRadius.y;
      float pxIso = 1.0 / max(720.0, uViewport.y);

      float behind0 = smoothstep(orbR * 1.005, orbR * 0.968, dOrbIso) * smoothstep(0.06, -0.05, sin(sdf0.y));
      float behind1 = smoothstep(orbR * 1.005, orbR * 0.968, dOrbIso) * smoothstep(0.06, -0.05, sin(sdf1.y));
      float vis0 = 1.0 - behind0;
      float vis1 = 1.0 - behind1;

      float wire0Block = (sdf0.w > 0.5 && vis0 > 0.5) ? (1.0 - smoothstep(0.0020, 0.0038, abs(sdf0.x - 0.0003))) : 0.0;
      float wire1Block = (sdf1.w > 0.5 && vis1 > 0.5) ? (1.0 - smoothstep(0.0020, 0.0038, abs(sdf1.x - 0.0003))) : 0.0;

      float vis1Final = vis1 * (1.0 - wire0Block);
      float vis0Final = vis0 * (sdf0.x < -0.0022 ? (1.0 - wire1Block) : 1.0);

      vec3 bgBeforeRings = col;
      shadeVernierRing(col, bgBeforeRings, sdf1, vis1Final, -uRingAngles.y, pxIso, t, speedMult, isWorking, isWaiting, breath, uRingAmp, uRubyAmp, gazeUv, uv.x);
      shadeVernierRing(col, bgBeforeRings, sdf0, vis0Final, +uRingAngles.x, pxIso, t, speedMult, isWorking, isWaiting, breath, uRingAmp, uRubyAmp, gazeUv, uv.x);
    }
  }

  col = mix(vec3(0.008, 0.010, 0.014), clamp(col, 0.0, 1.0), edgeMask);
  outColor = vec4(col, 1.0);
}
`;

const UNIFORM_NAMES = [
  'uCleanPlate', 'uMask', 'uViewport', 'uPlateSize', 'uAnchor', 'uUltrawide', 'uIsCore',
  'uTime', 'uSpeed', 'uRippleAmp', 'uSheenAmp', 'uRubyAmp', 'uGlassAmp', 'uRingAmp', 'uEyeAmp',
  'uStateMode', 'uPointer', 'uParallaxAmp',
  'uEyeGaze', 'uEyeDilate', 'uEyeFlash', 'uFlowPhase', 'uRingAngles',
  'uOrbCenter', 'uOrbRadius', 'uRubyCenter', 'uPoolCenter', 'uHorizonY',
  'uRingGeom0', 'uRingGeom1', 'uRingRot', 'uRingH1_0', 'uRingH2_0', 'uRingH1_1', 'uRingH2_1',
  'uPulses',
];

function hash1(n) {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

/** Computes the responsive backdrop anchor matching static CSS object-position across narrow/standard/core views. */
export function skynetMercuryAnchor(isCore, width) {
  if (isCore) return [0.50, 0.48];
  return width < 920 ? [0.74, 0.46] : [0.70, 0.50];
}

/** Projects normalized viewport coordinates (0..1) into plate UV coordinates (0..1). */
export function computeScreenToPlateUv({
  sx,
  sy,
  width,
  height,
  plateSize = [3840, 2160],
  isCore = false,
  pointer = [0, 0],
  parallaxAmp = 1.0,
}) {
  const vpAspect = width / Math.max(1, height);
  const plAspect = plateSize[0] / Math.max(1, plateSize[1]);
  const ultrawide = vpAspect >= 2.0;
  const anchor = skynetMercuryAnchor(isCore, width);
  const parX = -pointer[0] * 0.0055 * parallaxAmp;
  const parY = -pointer[1] * 0.0038 * parallaxAmp;

  let u;
  let v;
  if (ultrawide) {
    const plateWFrac = plAspect / Math.max(0.1, vpAspect);
    const x0 = isCore ? (0.5 - plateWFrac * 0.5) : (1.0 - plateWFrac);
    u = ((sx - x0) / Math.max(0.001, plateWFrac) - 0.5) / 1.018 + 0.5 + parX;
    v = (sy - 0.5) / 1.018 + 0.5 + parY;
  } else {
    let scaleX = 1.0;
    let scaleY = 1.0;
    if (vpAspect > plAspect) scaleY = plAspect / vpAspect;
    else scaleX = vpAspect / plAspect;
    scaleX /= 1.018;
    scaleY /= 1.018;
    u = (sx - anchor[0]) * scaleX + anchor[0] + parX;
    v = (sy - anchor[1]) * scaleY + anchor[1] + parY;
  }
  return [u, v];
}

/** Converts a plate UV coordinate into a smoothly clamped unit 3D gaze vector relative to the orb center. */
export function computePlateUvToGaze(u, v, meta, plateSize = [3840, 2160]) {
  const plAspect = plateSize[0] / Math.max(1, plateSize[1]);
  const dx = (u - meta.orb_cx) * plAspect;
  const dy = v - meta.orb_cy;
  const dist = Math.hypot(dx, dy);
  if (dist < 1e-4) return [0, 0];
  const mag = Math.tanh(dist / 0.42);
  return [(dx / dist) * mag, (dy / dist) * mag];
}

function compileShader(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(sh) || 'Shader compile error';
    gl.deleteShader(sh);
    throw new Error(info);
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
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(prog) || 'Program link error';
    gl.deleteProgram(prog);
    throw new Error(info);
  }
  return prog;
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load Skynet optical plate: ${String(src).slice(0, 96)}`));
    img.src = src;
  });
}

function makeTexture(gl, image) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
  return tex;
}

function noopHandle() {
  return {
    setView() {},
    setMode() {},
    setPointer() {},
    setPointerLeave() {},
    spawnRippleAtScreen() { return false; },
    triggerCorePulse() {},
    getState() { return { ready: false, webgl2: false }; },
    stop() {},
  };
}

/**
 * Starts the live Skynet 2.5D WebGL2 optical stage on a canvas.
 * Falls back cleanly to static 4K plates under reduced motion, WebGL2 absence, or context loss.
 */
export function startSkynetMercury25D(
  canvas,
  {
    urls,
    motion = 'system',
    preset = 'living',
    initialView = 'workspace',
    initialMode = 'idle',
    subscribeVisibility,
    onReady,
    onFallback,
    loadImageFn = loadImage,
    preserveDrawingBuffer = false,
  } = {},
) {
  if (!canvas || !urls) {
    onFallback?.();
    return noopHandle();
  }

  const mediaQuery = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : null;
  const isReducedMotion = () =>
    motion === 'reduced' || (motion !== 'full' && Boolean(mediaQuery?.matches));

  if (isReducedMotion()) {
    onFallback?.();
    return noopHandle();
  }

  let gl = null;
  try {
    gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: Boolean(preserveDrawingBuffer),
    });
  } catch {
    gl = null;
  }
  if (!gl) {
    onFallback?.();
    return noopHandle();
  }

  let program = null;
  let vao = null;
  const U = {};
  try {
    program = createProgram(gl, VERT_SRC, FRAG_SRC);
    vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    for (const name of UNIFORM_NAMES) {
      U[name] = gl.getUniformLocation(program, name);
    }
  } catch (error) {
    if (vao) gl.deleteVertexArray(vao);
    if (program) gl.deleteProgram(program);
    onFallback?.(error);
    return noopHandle();
  }

  const presetValues = SKYNET_MERCURY_PRESETS[preset] || SKYNET_MERCURY_PRESETS.living;
  const state = {
    view: initialView === 'core' ? 'core' : 'workspace',
    mode: ['idle', 'working', 'waiting'].includes(initialMode) ? initialMode : 'idle',
    stateNumeric: initialMode === 'waiting' ? 2.0 : initialMode === 'working' ? 1.0 : 0.0,
    ...presetValues,
    eyeTrackCursor: true,
    targetPointer: [0, 0],
    smoothPointer: [0, 0],
    pointerScreen: [0.5, 0.5],
    pointerActiveUntil: 0,

    // Living Optical Eye kinematics
    eyeGaze: [0, 0],
    eyeGazeVel: [0, 0],
    eyeDilate: 0,
    eyeFlash: 0,
    focusSnapUntil: 0,
    glanceTarget: [0, 0],
    glanceUntil: 0,
    saccadeTarget: [0, 0],
    saccadeNextAt: 2.2,
    saccadeStep: 1,
    flowPhase: 0,

    // Counter-Rotating Vernier Ring kinematics
    ringAngles: [0, 0],
    ringImpulse: 0,

    pulses: new Float32Array(6 * 4),
    pulseCursor: 0,
    elapsed: 0,
    lastTs: 0,
    fpsFrames: 0,
    fpsLast: 0,
    fps: 60,
    width: 1280,
    height: 720,
    dpr: 1,
    ready: false,
    dead: false,
    hostVisible: true,
    contextLost: false,
    raf: 0,
  };

  let scenes = null;

  const isRunningAllowed = () =>
    !state.dead && state.ready && state.hostVisible && !state.contextLost && !isReducedMotion() && !globalThis.document?.hidden;

  function resize() {
    if (state.dead || !gl) return;
    const rect = canvas.getBoundingClientRect?.() || { width: 1280, height: 720 };
    const cssW = Math.max(1, Math.round(rect.width || globalThis.window?.innerWidth || 1280));
    const cssH = Math.max(1, Math.round(rect.height || globalThis.window?.innerHeight || 720));
    const rawDpr = Math.min(2, globalThis.window?.devicePixelRatio || 1);
    const dpr = Math.min(rawDpr, Math.sqrt(MAX_PIXELS / Math.max(1, cssW * cssH)));
    const bw = Math.max(1, Math.round(cssW * dpr));
    const bh = Math.max(1, Math.round(cssH * dpr));
    if (canvas.width !== bw || canvas.height !== bh) {
      canvas.width = bw;
      canvas.height = bh;
    }
    state.width = cssW;
    state.height = cssH;
    state.dpr = dpr;
    gl.viewport(0, 0, bw, bh);
  }

  function screenToPlateUv(sx, sy) {
    const sc = scenes?.[state.view];
    return computeScreenToPlateUv({
      sx,
      sy,
      width: state.width,
      height: state.height,
      plateSize: sc ? sc.plateSize : [3840, 2160],
      isCore: state.view === 'core',
      pointer: state.smoothPointer,
      parallaxAmp: state.parallaxAmp,
    });
  }

  function screenToPoolWorld(sx, sy) {
    const sc = scenes?.[state.view];
    if (!sc) return null;
    const plAspect = sc.plateSize[0] / Math.max(1, sc.plateSize[1]);
    const [u, v] = screenToPlateUv(sx, sy);
    const hor = sc.meta.horizon_y;
    if (v <= hor + 0.04) return null;
    const z = 1.0 / Math.max(0.032, v - hor);
    const z0 = 1.0 / Math.max(0.05, sc.meta.pool_cy - hor);
    const wx = (u - sc.meta.pool_cx) * plAspect * z;
    const wz = (z - z0) * 1.08;
    return [wx, wz];
  }

  function spawnRippleWorld(wx, wz, strength = 1.0) {
    const idx = (state.pulseCursor % 6) * 4;
    state.pulseCursor++;
    state.pulses[idx] = wx;
    state.pulses[idx + 1] = wz;
    state.pulses[idx + 2] = state.elapsed;
    state.pulses[idx + 3] = strength;
  }

  function triggerCorePulse(strength = 1.25) {
    spawnRippleWorld(0.0, 0.0, strength);
    state.focusSnapUntil = state.elapsed + 0.24;
    state.eyeFlash = Math.min(1.0, state.eyeFlash + 0.95);
    state.ringImpulse = Math.min(1.8, state.ringImpulse + 1.15);
  }

  function spawnRippleAtScreen(clientX, clientY, strength = 1.05) {
    if (!state.ready || !scenes) return false;
    const rect = canvas.getBoundingClientRect?.();
    if (!rect || rect.width <= 0 || rect.height <= 0) return false;
    const sx = (clientX - rect.left) / rect.width;
    const sy = (clientY - rect.top) / rect.height;
    if (sx < 0 || sx > 1 || sy < 0 || sy > 1) return false;
    const [u, v] = screenToPlateUv(sx, sy);
    const sc = scenes[state.view];
    const m = sc.meta;
    const orbDist = Math.hypot((u - m.orb_cx) / m.orb_rx, (v - m.orb_cy) / m.orb_ry);

    if (orbDist <= 1.05) {
      triggerCorePulse(1.35);
      return true;
    }

    const g = computePlateUvToGaze(u, v, m, sc.plateSize);
    state.glanceTarget[0] = g[0] * 0.92;
    state.glanceTarget[1] = g[1] * 0.92;
    state.glanceUntil = state.elapsed + 1.25;
    state.ringImpulse = Math.min(1.4, state.ringImpulse + 0.35);

    const world = screenToPoolWorld(sx, sy);
    if (!world) return false;
    spawnRippleWorld(world[0], world[1], strength);
    return true;
  }

  function stepKinematics(dt) {
    const isWorking = Math.max(0, Math.min(1, 1 - Math.abs(state.stateNumeric - 1.0)));
    const isWaiting = Math.max(0, Math.min(1, state.stateNumeric - 1.0));
    const speed = state.speed;

    // 1. Counter-Rotating Vernier Ring flywheel integration (non-harmonic 1.0 : 0.76 ratio)
    const stateRingMult = 1.0 + 1.65 * isWorking - 0.62 * isWaiting;
    const impulseBoost = state.ringImpulse * 0.85;
    const omega0 = (0.115 * speed * stateRingMult + impulseBoost) * (state.ringAmp > 0.001 ? 1.0 : 0.0);
    const omega1 = (0.088 * speed * stateRingMult + impulseBoost * 0.82) * (state.ringAmp > 0.001 ? 1.0 : 0.0);
    state.ringAngles[0] = (state.ringAngles[0] + omega0 * dt) % (Math.PI * 200);
    state.ringAngles[1] = (state.ringAngles[1] + omega1 * dt) % (Math.PI * 200);
    state.ringImpulse *= Math.exp(-dt * 2.4);

    // 2. Continuous crystal iris circulation phase
    state.flowPhase += dt * (0.18 + 0.16 * isWorking - 0.05 * isWaiting) * speed;

    // 3. Autonomous ocular micro-saccade schedule
    if (state.elapsed >= state.saccadeNextAt) {
      state.saccadeStep++;
      const n = state.saccadeStep;
      const ang = hash1(n * 1.37) * Math.PI * 2.0;
      const magRange = isWorking > 0.5 ? 0.62 : 0.38;
      const mag = 0.14 + hash1(n * 2.91 + 7.0) * magRange;
      state.saccadeTarget[0] = Math.cos(ang) * mag;
      state.saccadeTarget[1] = Math.sin(ang) * mag * 0.72;
      const interval = isWorking > 0.5
        ? 0.85 + hash1(n * 4.13) * 1.15
        : 2.6 + hash1(n * 4.13) * 2.4;
      state.saccadeNextAt = state.elapsed + interval;
    }

    const sc = scenes?.[state.view];
    let targetGx = 0;
    let targetGy = 0;
    if (state.elapsed < state.glanceUntil) {
      targetGx = state.glanceTarget[0];
      targetGy = state.glanceTarget[1];
    } else if (isWaiting > 0.65 && sc) {
      const [pu, pv] = screenToPlateUv(state.pointerScreen[0], state.pointerScreen[1]);
      const pg = computePlateUvToGaze(pu, pv, sc.meta, sc.plateSize);
      const ptrW = (state.eyeTrackCursor && state.elapsed < state.pointerActiveUntil) ? 0.25 : 0.0;
      targetGx = pg[0] * ptrW + Math.sin(state.elapsed * 0.45) * 0.04;
      targetGy = pg[1] * ptrW + Math.cos(state.elapsed * 0.37) * 0.03;
    } else if (state.eyeTrackCursor && state.elapsed < state.pointerActiveUntil && sc) {
      const [pu, pv] = screenToPlateUv(state.pointerScreen[0], state.pointerScreen[1]);
      const pg = computePlateUvToGaze(pu, pv, sc.meta, sc.plateSize);
      const microAmt = isWorking > 0.5 ? 0.22 : 0.08;
      targetGx = pg[0] * 0.88 + state.saccadeTarget[0] * microAmt;
      targetGy = pg[1] * 0.88 + state.saccadeTarget[1] * microAmt;
    } else {
      targetGx = state.saccadeTarget[0] + Math.sin(state.elapsed * 0.52) * 0.06;
      targetGy = state.saccadeTarget[1] + Math.cos(state.elapsed * 0.41) * 0.045;
    }

    const gLen = Math.hypot(targetGx, targetGy);
    if (gLen > 1.0) {
      targetGx /= gLen;
      targetGy /= gLen;
    }

    const stiffness = (state.elapsed < state.glanceUntil || isWorking > 0.5) ? 62.0 : 32.0;
    const damping = Math.sqrt(stiffness) * 1.92;
    for (let i = 0; i < 2; i++) {
      const target = i === 0 ? targetGx : targetGy;
      const force = (target - state.eyeGaze[i]) * stiffness - state.eyeGazeVel[i] * damping;
      state.eyeGazeVel[i] += force * dt;
      state.eyeGaze[i] += state.eyeGazeVel[i] * dt;
    }

    // 4. Optical Iris / Pupil Dilation & Focus-Snap
    let targetDilate;
    if (state.elapsed < state.focusSnapUntil) {
      targetDilate = -0.26;
    } else if (isWorking > 0.5) {
      targetDilate = -0.075 + Math.sin(state.elapsed * 3.1 * speed) * 0.065 + Math.cos(state.elapsed * 5.4 * speed) * 0.025;
    } else if (isWaiting > 0.5) {
      targetDilate = 0.13 + Math.sin(state.elapsed * 0.85) * 0.04;
    } else {
      targetDilate = 0.015 + Math.sin(state.elapsed * 0.95 * speed) * 0.09 + Math.sin(state.elapsed * 2.05 * speed + 0.7) * 0.025;
    }
    const dilateRate = state.elapsed < state.focusSnapUntil ? 24.0 : 6.5;
    state.eyeDilate += (targetDilate - state.eyeDilate) * (1 - Math.exp(-dt * dilateRate));
    state.eyeFlash *= Math.exp(-dt * 4.2);
  }

  function renderFrame() {
    if (state.dead || !state.ready || !scenes || state.contextLost) return;
    const sc = scenes[state.view];
    const m = sc.meta;
    const vpAspect = state.width / Math.max(1, state.height);
    const anchor = skynetMercuryAnchor(sc.isCore > 0.5, state.width);

    gl.useProgram(program);
    gl.bindVertexArray(vao);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, sc.cleanTex);
    gl.uniform1i(U.uCleanPlate, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, sc.maskTex);
    gl.uniform1i(U.uMask, 1);

    gl.uniform2f(U.uViewport, state.width, state.height);
    gl.uniform2f(U.uPlateSize, sc.plateSize[0], sc.plateSize[1]);
    gl.uniform2f(U.uAnchor, anchor[0], anchor[1]);
    gl.uniform1f(U.uUltrawide, vpAspect >= 2.0 ? 1.0 : 0.0);
    gl.uniform1f(U.uIsCore, sc.isCore);

    gl.uniform1f(U.uTime, state.elapsed);
    gl.uniform1f(U.uSpeed, state.speed);
    gl.uniform1f(U.uRippleAmp, state.rippleAmp);
    gl.uniform1f(U.uSheenAmp, state.sheenAmp);
    gl.uniform1f(U.uRubyAmp, state.rubyAmp);
    gl.uniform1f(U.uGlassAmp, state.glassAmp);
    gl.uniform1f(U.uRingAmp, state.ringAmp);
    gl.uniform1f(U.uEyeAmp, state.eyeAmp);

    gl.uniform1f(U.uStateMode, state.stateNumeric);
    gl.uniform2f(U.uPointer, state.smoothPointer[0], state.smoothPointer[1]);
    gl.uniform1f(U.uParallaxAmp, state.parallaxAmp);

    gl.uniform2f(U.uEyeGaze, state.eyeGaze[0], state.eyeGaze[1]);
    gl.uniform1f(U.uEyeDilate, state.eyeDilate);
    gl.uniform1f(U.uEyeFlash, state.eyeFlash);
    gl.uniform1f(U.uFlowPhase, state.flowPhase);
    gl.uniform2f(U.uRingAngles, state.ringAngles[0], state.ringAngles[1]);

    gl.uniform2f(U.uOrbCenter, m.orb_cx, m.orb_cy);
    gl.uniform2f(U.uOrbRadius, m.orb_rx, m.orb_ry);
    gl.uniform2f(U.uRubyCenter, m.ruby_cx, m.ruby_cy);
    gl.uniform2f(U.uPoolCenter, m.pool_cx, m.pool_cy);
    gl.uniform1f(U.uHorizonY, m.horizon_y);

    const r0 = m.rings[0];
    const r1 = m.rings[1];
    gl.uniform4f(U.uRingGeom0, r0.cx, r0.cy, r0.a, r0.b);
    gl.uniform4f(U.uRingGeom1, r1.cx, r1.cy, r1.a, r1.b);
    gl.uniform2f(U.uRingRot, r0.rad, r1.rad);
    gl.uniform4f(U.uRingH1_0, r0.h1[0], r0.h1[1], r0.h1[2], r0.h1[3]);
    gl.uniform4f(U.uRingH2_0, r0.h2[0], r0.h2[1], r0.h2[2], r0.h2[3]);
    gl.uniform4f(U.uRingH1_1, r1.h1[0], r1.h1[1], r1.h1[2], r1.h1[3]);
    gl.uniform4f(U.uRingH2_1, r1.h2[0], r1.h2[1], r1.h2[2], r1.h2[3]);

    gl.uniform4fv(U.uPulses, state.pulses);

    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  function stopLoop() {
    if (state.raf) {
      globalThis.cancelAnimationFrame?.(state.raf);
      state.raf = 0;
    }
  }

  function tick(ts) {
    state.raf = 0;
    if (!isRunningAllowed()) return;
    if (!state.lastTs) state.lastTs = ts;
    const dt = Math.min(0.08, Math.max(0.0, (ts - state.lastTs) / 1000));
    state.lastTs = ts;

    const ease = 1 - Math.exp(-dt * 8.5);
    state.smoothPointer[0] += (state.targetPointer[0] - state.smoothPointer[0]) * ease;
    state.smoothPointer[1] += (state.targetPointer[1] - state.smoothPointer[1]) * ease;

    const targetState = state.mode === 'waiting' ? 2.0 : state.mode === 'working' ? 1.0 : 0.0;
    state.stateNumeric += (targetState - state.stateNumeric) * (1 - Math.exp(-dt * 5.0));

    state.elapsed += dt;
    stepKinematics(dt);
    renderFrame();

    state.fpsFrames++;
    if (!state.fpsLast) state.fpsLast = ts;
    if (ts - state.fpsLast >= 500) {
      state.fps = Math.round((state.fpsFrames * 1000) / Math.max(1, ts - state.fpsLast));
      state.fpsFrames = 0;
      state.fpsLast = ts;
    }

    if (isRunningAllowed()) {
      state.raf = globalThis.requestAnimationFrame?.(tick) || 0;
    }
  }

  function syncLoop() {
    if (isRunningAllowed()) {
      if (!state.raf) {
        state.lastTs = 0;
        state.raf = globalThis.requestAnimationFrame?.(tick) || 0;
      }
    } else {
      stopLoop();
    }
  }

  const onVisibility = () => syncLoop();
  const onResize = () => { resize(); renderFrame(); };
  const onMotionChange = () => {
    if (isReducedMotion()) {
      stopLoop();
      onFallback?.();
    } else if (state.ready && !state.contextLost) {
      onReady?.();
      syncLoop();
    }
  };
  const onContextLost = event => {
    event?.preventDefault?.();
    state.contextLost = true;
    stopLoop();
    onFallback?.();
  };

  const ro = typeof globalThis.ResizeObserver === 'function'
    ? new globalThis.ResizeObserver(onResize)
    : null;
  ro?.observe(canvas);
  globalThis.window?.addEventListener?.('resize', onResize);
  globalThis.document?.addEventListener?.('visibilitychange', onVisibility);
  mediaQuery?.addEventListener?.('change', onMotionChange);
  canvas.addEventListener?.('webglcontextlost', onContextLost, false);

  const unsubHost = subscribeVisibility?.(visible => {
    state.hostVisible = visible !== false;
    syncLoop();
  });

  Promise.all([
    loadImageFn(urls.workspaceClean),
    loadImageFn(urls.workspaceMask),
    loadImageFn(urls.coreClean),
    loadImageFn(urls.coreMask),
  ]).then(([wsCleanImg, wsMaskImg, coreCleanImg, coreMaskImg]) => {
    if (state.dead || state.contextLost) return;
    scenes = {
      workspace: {
        cleanTex: makeTexture(gl, wsCleanImg),
        maskTex: makeTexture(gl, wsMaskImg),
        plateSize: [wsCleanImg.naturalWidth || 3840, wsCleanImg.naturalHeight || 2160],
        isCore: 0.0,
        meta: SKYNET_MERCURY_META.workspace,
      },
      core: {
        cleanTex: makeTexture(gl, coreCleanImg),
        maskTex: makeTexture(gl, coreMaskImg),
        plateSize: [coreCleanImg.naturalWidth || 3840, coreCleanImg.naturalHeight || 2160],
        isCore: 1.0,
        meta: SKYNET_MERCURY_META.core,
      },
    };
    state.ready = true;
    resize();
    renderFrame();
    onReady?.();
    syncLoop();
  }).catch(error => {
    if (!state.dead) onFallback?.(error);
  });

  return {
    setView(v) {
      const next = v === 'core' ? 'core' : 'workspace';
      if (state.view === next) return;
      state.view = next;
      if (state.ready) {
        spawnRippleWorld(0.0, 0.0, 0.45);
        renderFrame();
      }
    },
    setMode(m) {
      const next = ['idle', 'working', 'waiting'].includes(m) ? m : 'idle';
      const prev = state.mode;
      state.mode = next;
      if (state.ready && prev !== 'working' && next === 'working') {
        triggerCorePulse(0.95);
      }
    },
    setPointer(nx, ny, sx, sy) {
      state.targetPointer[0] = Math.max(-1, Math.min(1, nx));
      state.targetPointer[1] = Math.max(-1, Math.min(1, ny));
      if (typeof sx === 'number' && typeof sy === 'number') {
        state.pointerScreen[0] = Math.max(0, Math.min(1, sx));
        state.pointerScreen[1] = Math.max(0, Math.min(1, sy));
        state.pointerActiveUntil = state.elapsed + 3.2;
      }
    },
    setPointerLeave() {
      state.targetPointer[0] = 0;
      state.targetPointer[1] = 0;
      state.pointerActiveUntil = 0;
    },
    spawnRippleAtScreen,
    triggerCorePulse,
    getState() {
      return {
        ready: state.ready,
        webgl2: !state.contextLost,
        view: state.view,
        mode: state.mode,
        fps: state.fps,
        elapsed: state.elapsed,
        backingW: canvas.width,
        backingH: canvas.height,
        eyeGaze: [...state.eyeGaze],
        eyeDilate: state.eyeDilate,
        ringAngles: [...state.ringAngles],
      };
    },
    stop() {
      if (state.dead) return;
      state.dead = true;
      stopLoop();
      ro?.disconnect();
      globalThis.window?.removeEventListener?.('resize', onResize);
      globalThis.document?.removeEventListener?.('visibilitychange', onVisibility);
      mediaQuery?.removeEventListener?.('change', onMotionChange);
      canvas.removeEventListener?.('webglcontextlost', onContextLost, false);
      unsubHost?.();
      if (scenes && gl && !state.contextLost) {
        for (const s of Object.values(scenes)) {
          gl.deleteTexture(s.cleanTex);
          gl.deleteTexture(s.maskTex);
        }
      }
      if (gl && !state.contextLost) {
        if (vao) gl.deleteVertexArray(vao);
        if (program) gl.deleteProgram(program);
      }
      scenes = null;
    },
  };
}
