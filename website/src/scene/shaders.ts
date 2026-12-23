// The look of the assembly: machined metal under one large lamp, lit from below by the hearth in the foundation.
// Everything is computed, so that no textures or models have to be downloaded.

const COMMON = `#version 300 es
precision highp float;
precision highp sampler2DShadow;
const float PI = 3.14159265;
`;

/** Up to this many parts can shade each other. */
export const MAX_PARTS = 16;

export const PART_VERTEX = `${COMMON}
layout(location=0) in vec3 aPosition;
layout(location=1) in vec3 aNormal;
uniform mat4 uView;
uniform mat4 uLight;
uniform vec3 uOffset;
out vec3 vWorld;
out vec3 vLocal;
out vec3 vNormal;
out vec4 vShadow;
void main() {
  vLocal = aPosition;
  vWorld = aPosition + uOffset;
  vNormal = aNormal;
  vShadow = uLight * vec4(vWorld + aNormal * 0.02, 1.0);
  gl_Position = uView * vec4(vWorld, 1.0);
}`;

const LIGHT = `
uniform vec3 uEye;
uniform vec3 uKey;
uniform sampler2DShadow uShadowMap;
uniform vec4 uRects[${MAX_PARTS}];
uniform vec3 uSpans[${MAX_PARTS}];
uniform int uCount;
uniform vec3 uHearth;
uniform float uHeat;

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}

float shadow(vec4 coord) {
  vec3 p = coord.xyz / coord.w * 0.5 + 0.5;
  if (p.x < 0.0 || p.x > 1.0 || p.y < 0.0 || p.y > 1.0) return 1.0;
  float turn = hash(gl_FragCoord.xy) * 6.2831, sum = 0.0;
  for (int i = 0; i < 12; i++) {
    float r = sqrt((float(i) + 0.5) / 12.0) * 0.0052, a = float(i) * 2.39996 + turn;
    sum += texture(uShadowMap, vec3(p.xy + r * vec2(cos(a), sin(a)), p.z - 0.0016));
  }
  return sum / 12.0;
}

/** How much of the sky the parts above leave open. */
float open(vec3 p) {
  float light = 1.0;
  for (int i = 0; i < uCount; i++) {
    float gap = uSpans[i].x - p.y;
    if (gap < 0.02) continue;
    vec4 r = uRects[i];
    float soft = 0.25 + gap * 0.85;
    float cover = smoothstep(-soft, soft, p.x - r.x) * smoothstep(-soft, soft, r.z - p.x) * smoothstep(-soft, soft, p.z - r.y) * smoothstep(-soft, soft, r.w - p.z);
    light *= 1.0 - cover * 0.82 * uSpans[i].z / (1.0 + gap * 0.42);
  }
  return light;
}

/** The studio around the assembly, as metal reflects it. */
vec3 studio(vec3 d, float rough) {
  float s = 0.05 + rough * 0.5;
  vec3 c = mix(vec3(0.020, 0.018, 0.015), vec3(0.085, 0.079, 0.068), smoothstep(-0.2, 1.0, d.y));
  float panel = smoothstep(-s, s, 0.62 - abs(d.x + 0.32)) * smoothstep(-s, s, 0.40 - abs(d.z + 0.42)) * step(0.0, d.y);
  c += vec3(1.00, 0.95, 0.86) * panel * 0.42;
  float strip = smoothstep(-s, s, 0.10 - abs(d.y - 0.26)) * smoothstep(-s, s, 0.55 - abs(d.x - 0.75));
  c += vec3(1.00, 0.90, 0.76) * strip * 0.75;
  float low = smoothstep(0.25 + s, -0.35, d.y);
  return c + vec3(0.95, 0.42, 0.10) * low * 0.10 * uHeat;
}

vec3 film(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
/** Bright colours keep their hue, so that amber does not turn into yellow. */
vec3 encode(vec3 c) {
  float peak = max(max(c.r, c.g), max(c.b, 0.0001));
  return pow(mix(film(c), c / peak * film(vec3(peak)), 0.8), vec3(1.0 / 2.2));
}
`;

export const PART_FRAGMENT = `${COMMON}${LIGHT}
in vec3 vWorld;
in vec3 vLocal;
in vec3 vNormal;
in vec4 vShadow;
uniform vec4 uFoot;      // half width, half depth, height, corner
uniform vec2 uCell;      // where the sign is in the sheet
uniform float uSign;     // size of the sign
uniform sampler2D uSheet;
uniform vec4 uState;     // chosen, needed, uses it, pointed at
uniform float uDim;
uniform float uThere;
uniform float uCore;     // the foundation has the hearth
uniform vec3 uTint;
out vec4 outColor;

float box(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
float octagon(vec2 p, float r) { p = abs(p); return max(max(p.x, p.y), (p.x + p.y) * 0.7071) - r; }

vec2 sheet(vec2 p) {
  vec2 uv = p / uSign + 0.5;
  vec2 inside = step(vec2(0.02), uv) * step(uv, vec2(0.98));
  return texture(uSheet, (uCell + clamp(uv, 0.02, 0.98)) * 0.25).rg * inside.x * inside.y;
}

void main() {
  if (uThere < 0.995 && hash(floor(gl_FragCoord.xy)) > uThere) discard;
  vec3 n = normalize(vNormal), v = normalize(uEye - vWorld);
  vec2 p = vLocal.xz;
  float lid = smoothstep(0.9, 0.999, n.y);
  float px = max(fwidth(p.x) + fwidth(p.y), 0.0005);
  float edge = -box(p, uFoot.xy, uFoot.w);

  vec3 base = vec3(0.092, 0.083, 0.068) * uTint;
  float rough = 0.34, metal = 0.80;
  vec3 glow = vec3(0.0);
  float ink = 0.0;

  // Machining: fine lines along the lid, a groove around it, and a fastener in every corner.
  float grain = noise(vec2(p.x * 7.0, p.y * 150.0)) - 0.5;
  if (lid > 0.0) {
    n = normalize(n + vec3(0.0, 0.0, grain * 0.055 * lid));
    base *= 1.0 + grain * 0.22;
    float groove = abs(edge - 0.150) - 0.010;
    float cut = (1.0 - smoothstep(0.0, px * 1.2 + 0.004, groove)) * lid;
    base *= 1.0 - cut * 0.78; rough += cut * 0.3;
    vec2 c = abs(p) - uFoot.xy + 0.285;
    float bolt = length(c);
    float ring = (1.0 - smoothstep(0.0, px + 0.004, abs(bolt - 0.055) - 0.007)) * lid;
    base *= 1.0 - ring * 0.75;
    float head = (1.0 - smoothstep(0.048, 0.048 + px, bolt)) * lid;
    base = mix(base, base * 1.55, head);
    float slot = head * (1.0 - smoothstep(0.0, px, abs(c.x + c.y) * 0.7071 - 0.007));
    base *= 1.0 - slot * 0.7;

    // The sign is milled into the lid and filled with ceramic.
    float e = 0.012;
    vec2 s = sheet(p);
    vec2 slope = vec2(sheet(p + vec2(e, 0)).r - sheet(p - vec2(e, 0)).r, sheet(p + vec2(0, e)).r - sheet(p - vec2(0, e)).r);
    n = normalize(n + vec3(slope.x, 0.0, slope.y) * 0.16 * lid);
    ink = s.r * lid;
    base = mix(base, vec3(0.95, 0.89, 0.77), ink);
    glow += vec3(0.20, 0.185, 0.155) * ink;
    metal = mix(metal, 0.05, ink); rough = mix(rough, 0.5, ink);
  }

  // The light strip in the side: off, needed or chosen.
  float mid = abs(vLocal.y + uFoot.z * 0.5) - 0.026;
  float strip = (1.0 - smoothstep(0.0, fwidth(vLocal.y) + 0.004, mid)) * (1.0 - smoothstep(0.25, 0.5, abs(n.y)));
  base *= 1.0 - strip * 0.85;

  float chosen = uState.x, needed = uState.y, user = uState.z, pointed = uState.w;
  vec3 amber = vec3(1.0, 0.43, 0.075);
  glow += amber * strip * (chosen * 3.4 + needed * 2.0 + pointed * 1.0) + vec3(0.95, 0.88, 0.76) * strip * user * 0.9;
  base = mix(base, vec3(1.0, 0.40, 0.055), chosen * (1.0 - ink) * mix(0.55, 0.95, lid));
  metal = mix(metal, 0.35, chosen * (1.0 - ink));
  rough = mix(rough, 0.42, chosen * (1.0 - ink));
  base = mix(base, vec3(0.030, 0.026, 0.020), chosen * ink);
  base = mix(base, vec3(0.36, 0.135, 0.022), needed * (1.0 - ink) * 0.9);
  glow += vec3(1.0, 0.40, 0.055) * chosen * lid * (1.0 - ink) * 0.42;
  glow *= 1.0 - chosen * ink;
  glow += amber * ink * needed * 0.7 + vec3(1.0, 0.8, 0.55) * ink * pointed * 0.22 * (1.0 - chosen);
  base *= 1.0 + pointed * 0.8 * (1.0 - chosen) * (1.0 - ink);

  // The hearth.
  if (uCore > 0.5) {
    float o = octagon(p, 0.62);
    float inside = (1.0 - smoothstep(0.0, px, o)) * lid;
    float rim = (1.0 - smoothstep(0.0, px + 0.006, abs(o - 0.10) - 0.045)) * lid;
    base = mix(base, vec3(0.05, 0.045, 0.04), max(inside, rim * 0.6));
    float melt = 0.82 + 0.18 * noise(p * 5.0);
    glow += (vec3(1.0, 0.34, 0.035) * 1.9 * melt + vec3(1.0, 0.62, 0.20) * 1.5 * (1.0 - smoothstep(0.0, 0.55, length(p)))) * inside * uHeat;
    glow += vec3(1.0, 0.36, 0.04) * rim * 0.5 * uHeat;
  }

  float sky = open(vWorld);
  float sun = shadow(vShadow);
  vec3 f0 = mix(vec3(0.045), base, metal);
  vec3 diffuse = base * (1.0 - metal * 0.82);
  float nv = max(dot(n, v), 0.02);

  vec3 h = normalize(uKey + v);
  float nl = max(dot(n, uKey), 0.0), nh = max(dot(n, h), 0.0), a2 = pow(rough, 4.0);
  float d = a2 / (PI * pow(nh * nh * (a2 - 1.0) + 1.0, 2.0));
  float k = pow(rough + 1.0, 2.0) / 8.0;
  float g = 1.0 / ((nv * (1.0 - k) + k) * (nl * (1.0 - k) + k) * 4.0);
  vec3 fresnel = f0 + (1.0 - f0) * pow(1.0 - max(dot(h, v), 0.0), 5.0);
  vec3 color = (diffuse / PI + d * g * fresnel) * nl * sun * vec3(1.0, 0.945, 0.86) * 1.75;

  vec3 rim = f0 + (max(vec3(1.0 - rough), f0) - f0) * pow(1.0 - nv, 5.0);
  color += studio(reflect(-v, n), rough) * rim * mix(0.35, 1.0, sky) * 1.55;
  color += diffuse * mix(vec3(0.05, 0.045, 0.038), vec3(0.30, 0.285, 0.26), n.y * 0.5 + 0.5) * sky;

  // The hearth lights whatever faces it, less with every storey.
  vec3 toHearth = uHearth - vWorld;
  float far = length(toHearth);
  float warm = max(dot(n, toHearth / far) * 0.85 + 0.15, 0.0) / (0.55 + far * far * 0.30);
  color += amber * (diffuse * 2.2 + f0 * 1.9 + 0.035) * warm * uHeat * 3.1;

  color = color * mix(1.0, 0.42, uDim) + glow * mix(1.0, 0.45, uDim);
  outColor = vec4(encode(color), 1.0);
}`;

/** The bench: shadows, warm light and fine lines, fading into the page. */
export const BENCH_VERTEX = `${COMMON}
layout(location=0) in vec3 aPosition;
uniform mat4 uView;
uniform mat4 uLight;
out vec3 vWorld;
out vec4 vShadow;
void main() { vWorld = aPosition; vShadow = uLight * vec4(aPosition, 1.0); gl_Position = uView * vec4(aPosition, 1.0); }`;

export const BENCH_FRAGMENT = `${COMMON}${LIGHT}
in vec3 vWorld;
in vec4 vShadow;
uniform float uLines;
out vec4 outColor;
void main() {
  vec2 p = vWorld.xz;
  float r = length(p) / 9.0;
  float fade = 1.0 - smoothstep(0.35, 1.0, r);
  float sky = open(vWorld + vec3(0.0, 0.001, 0.0));
  float sun = mix(1.0, shadow(vShadow), 0.8);
  vec2 g = abs(fract(p - 0.5) - 0.5) / fwidth(p);
  float line = (1.0 - min(min(g.x, g.y), 1.0)) * uLines;
  float lamp = exp(-dot(p, p) * 0.030);
  vec3 lit = vec3(0.105, 0.097, 0.082) * lamp * sun * sky;
  lit += vec3(0.30, 0.275, 0.23) * line * 0.30 * (0.35 + 0.65 * sun * sky);
  float dark = (1.0 - sky * sun) * 0.62;
  float warm = uHeat * 0.42 * exp(-pow(max(length(max(abs(p) - 3.0, 0.0)), 0.0), 1.2) * 1.7) * step(3.0, max(abs(p.x), abs(p.y)));
  lit += vec3(1.0, 0.40, 0.07) * warm * 0.085;
  vec3 light = lit * fade * 2.0;
  // A colour above its alpha is light alone. WebKit does not keep it when it copies the picture.
  outColor = vec4(light, max(dark * fade, max(light.r, max(light.g, light.b))));
}`;

export const SHADOW_VERTEX = `${COMMON}
layout(location=0) in vec3 aPosition;
uniform mat4 uLight;
uniform vec3 uOffset;
void main() { gl_Position = uLight * vec4(aPosition + uOffset, 1.0); }`;
export const SHADOW_FRAGMENT = `${COMMON}
uniform float uThere;
void main() { if (uThere < 0.995 && fract(sin(dot(floor(gl_FragCoord.xy), vec2(12.9898, 78.233))) * 43758.5453) > uThere) discard; }`;

export const ROD_FRAGMENT = `${COMMON}${LIGHT}
in vec3 vWorld;
in vec3 vLocal;
in vec3 vNormal;
in vec4 vShadow;
uniform float uLit;
uniform float uPulse;
uniform float uDim;
uniform float uThere;
out vec4 outColor;
void main() {
  if (uThere < 0.995 && hash(floor(gl_FragCoord.xy)) > uThere) discard;
  vec3 n = normalize(vNormal), v = normalize(uEye - vWorld);
  vec3 metal = vec3(0.62, 0.57, 0.48);
  vec3 c = studio(reflect(-v, n), 0.25) * metal * 1.6 + metal * 0.10 * max(dot(n, uKey), 0.0) * shadow(vShadow) * 3.0;
  vec3 toHearth = uHearth - vWorld;
  c += vec3(1.0, 0.43, 0.075) * max(dot(n, normalize(toHearth)), 0.0) / (0.5 + dot(toHearth, toHearth) * 0.3) * uHeat * 1.2;
  c *= mix(1.0, 0.3, uDim);
  // A lit rod carries light upwards, from what is needed to what needs it.
  float run = 0.65 + 0.35 * smoothstep(0.75, 1.0, fract(vWorld.y * 0.55 - uPulse));
  c = mix(c, vec3(1.0, 0.40, 0.06) * 1.9 * run, uLit);
  outColor = vec4(encode(c), 1.0);
}`;

/** The dashed outline of a part that could be added. */
export const GHOST_VERTEX = `${COMMON}
layout(location=0) in vec3 aPosition;
layout(location=1) in float aAlong;
uniform mat4 uView;
uniform vec3 uOffset;
out float vAlong;
void main() { vAlong = aAlong; gl_Position = uView * vec4(aPosition + uOffset, 1.0); }`;
export const GHOST_FRAGMENT = `${COMMON}
in float vAlong;
uniform vec4 uColor;
out vec4 outColor;
void main() { if (fract(vAlong * 5.0) > 0.55) discard; outColor = vec4(uColor.rgb * uColor.a, uColor.a); }`;
