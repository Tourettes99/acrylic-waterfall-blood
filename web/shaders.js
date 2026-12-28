export const VERTEX_SHADER = `#version 300 es
precision highp float;

const vec2 VERTS[3] = vec2[3](
  vec2(-1.0, -1.0),
  vec2( 3.0, -1.0),
  vec2(-1.0,  3.0)
);

out vec2 vUv;

void main() {
  vec2 p = VERTS[gl_VertexID];
  vUv = p * 0.5 + 0.5;
  vUv.y = 1.0 - vUv.y;
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

export const FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uColorTex;
uniform sampler2D uMetaTex;
uniform vec2 uGridSize;
uniform vec2 uResolution;
uniform vec2 uCursor;
uniform float uTime;
uniform float uGloss;
uniform float uRelief;
uniform float uMica;

vec4 cubicWeights(float v) {
  vec4 n = vec4(1.0, 2.0, 3.0, 4.0) - v;
  vec4 s = n * n * n;
  float x = s.x;
  float y = s.y - 4.0 * s.x;
  float z = s.z - 4.0 * s.y + 6.0 * s.x;
  float w = 6.0 - x - y - z;
  return vec4(x, y, z, w) * (1.0 / 6.0);
}

vec4 sampleBicubic(sampler2D tex, vec2 uv) {
  vec2 texSize = uGridSize;
  vec2 invTexSize = 1.0 / texSize;
  vec2 tc = uv * texSize - 0.5;
  vec2 fxy = fract(tc);
  tc -= fxy;

  vec4 xcubic = cubicWeights(fxy.x);
  vec4 ycubic = cubicWeights(fxy.y);

  vec4 c = tc.xxyy + vec2(-0.5, 1.5).xyxy;
  vec4 s = vec4(xcubic.xz + xcubic.yw, ycubic.xz + ycubic.yw);
  vec4 offset = c + vec4(xcubic.yw, ycubic.yw) / s;
  offset *= invTexSize.xxyy;

  vec4 s0 = texture(tex, clamp(offset.xz, 0.001, 0.999));
  vec4 s1 = texture(tex, clamp(offset.yz, 0.001, 0.999));
  vec4 s2 = texture(tex, clamp(offset.xw, 0.001, 0.999));
  vec4 s3 = texture(tex, clamp(offset.yw, 0.001, 0.999));

  float sx = s.x / (s.x + s.y);
  float sy = s.z / (s.z + s.w);
  return mix(mix(s3, s2, sx), mix(s1, s0, sx), sy);
}

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

// Fine vertical acrylic pour striations & organic paint sheen micro-relief
float paintMicroRelief(vec2 uv, float speed, float t) {
  vec2 p = vec2(uv.x * 36.0, uv.y * 7.5 - t * (0.28 + speed * 0.45));
  float n1 = vnoise(p);
  float n2 = vnoise(vec2(uv.x * 86.0 + n1 * 0.9, uv.y * 18.0 - t * (0.42 + speed * 0.65)));
  float streak = sin((uv.x * 88.0 + n1 * 3.1) + sin(uv.y * 8.5 - t * 0.5) * 1.6);
  return n1 * 0.42 + n2 * 0.34 + (streak * 0.5 + 0.5) * 0.24;
}

vec3 acesToneMap(vec3 x) {
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

void main() {
  vec2 uv = clamp(vUv, 0.0, 1.0);
  float aspect = uResolution.x / max(uResolution.y, 1.0);

  vec3 albedo = sampleBicubic(uColorTex, uv).rgb;
  vec4 metaC = sampleBicubic(uMetaTex, uv);

  float height = metaC.r;
  float cellRim = metaC.g;
  float sheen = metaC.b;
  float speed = metaC.a;

  float micro = paintMicroRelief(uv, speed, uTime);
  vec2 texel = 1.0 / uGridSize;

  float hL = sampleBicubic(uMetaTex, uv - vec2(texel.x * 1.25, 0.0)).r;
  float hR = sampleBicubic(uMetaTex, uv + vec2(texel.x * 1.25, 0.0)).r;
  float hU = sampleBicubic(uMetaTex, uv - vec2(0.0, texel.y * 1.25)).r;
  float hD = sampleBicubic(uMetaTex, uv + vec2(0.0, texel.y * 1.25)).r;

  float eps = 0.0024;
  float mL = paintMicroRelief(uv - vec2(eps, 0.0), speed, uTime);
  float mR = paintMicroRelief(uv + vec2(eps, 0.0), speed, uTime);
  float mU = paintMicroRelief(uv - vec2(0.0, eps), speed, uTime);
  float mD = paintMicroRelief(uv + vec2(0.0, eps), speed, uTime);

  float rimL = sampleBicubic(uMetaTex, uv - vec2(texel.x * 0.9, 0.0)).g;
  float rimR = sampleBicubic(uMetaTex, uv + vec2(texel.x * 0.9, 0.0)).g;
  float rimU = sampleBicubic(uMetaTex, uv - vec2(0.0, texel.y * 0.9)).g;
  float rimD = sampleBicubic(uMetaTex, uv + vec2(0.0, texel.y * 0.9)).g;

  // Also lift subtle normal edges along pigment color transitions so ribbons pop in 3D
  vec3 cL = sampleBicubic(uColorTex, uv - vec2(texel.x, 0.0)).rgb;
  vec3 cR = sampleBicubic(uColorTex, uv + vec2(texel.x, 0.0)).rgb;
  vec3 cU = sampleBicubic(uColorTex, uv - vec2(0.0, texel.y)).rgb;
  vec3 cD = sampleBicubic(uColorTex, uv + vec2(0.0, texel.y)).rgb;
  float lumL = dot(cL, vec3(0.299, 0.587, 0.114));
  float lumR = dot(cR, vec3(0.299, 0.587, 0.114));
  float lumU = dot(cU, vec3(0.299, 0.587, 0.114));
  float lumD = dot(cD, vec3(0.299, 0.587, 0.114));

  float dx = (hR - hL) * 8.2 * uRelief + (rimR - rimL) * 2.6 * uRelief + (mR - mL) * 1.15 * uRelief + (lumR - lumL) * 1.2 * uRelief;
  float dy = (hD - hU) * 8.2 * uRelief + (rimD - rimU) * 2.6 * uRelief + (mD - mU) * 0.72 * uRelief + (lumD - lumU) * 1.2 * uRelief;
  vec3 N = normalize(vec3(-dx, -dy, 1.0));
  vec3 V = vec3(0.0, 0.0, 1.0);

  // Ambient occlusion in valleys between thick ridges and outside cell rims
  float laplacian = (hL + hR + hU + hD) * 0.25 - height;
  float ao = clamp(1.0 - max(laplacian * 5.0, 0.0) - cellRim * 0.12, 0.62, 1.0);

  // Waterfall top-lip overhang shading
  float topLipShade = smoothstep(0.0, 0.08, uv.y);
  float lipRimLight = exp(-pow((uv.y - 0.025) * 24.0, 2.0)) * 0.28;

  // Keep Blood palette hues faithful (no accidental double-gamma crushing!)
  vec3 pigment = clamp(albedo, 0.0, 1.0);
  vec3 linAlbedo = pow(pigment, vec3(1.18));

  // Studio triple-light setup
  vec3 L1 = normalize(vec3(-0.34, -0.56, 0.76));
  vec2 curDelta = (uCursor - uv) * vec2(aspect, 1.0);
  vec3 L2 = normalize(vec3(curDelta.x * 1.2, curDelta.y * 1.2, 0.60));
  vec3 L3 = normalize(vec3(0.76, 0.24, 0.60));

  float diff1 = max(dot(N, L1), 0.0);
  float diff2 = max(dot(N, L2), 0.0);
  float diff3 = max(dot(N, L3), 0.0);

  // Schlick Fresnel glossy wet clearcoat
  float NoV = max(dot(N, V), 0.0);
  float fresnel = 0.04 + 0.96 * pow(1.0 - NoV, 4.0);

  vec3 H1 = normalize(L1 + V);
  vec3 H2 = normalize(L2 + V);
  vec3 H3 = normalize(L3 + V);

  float spec1 = pow(max(dot(N, H1), 0.0), 120.0) * 0.72;
  float softbox1 = pow(max(dot(N, H1), 0.0), 20.0) * 0.16;
  float spec2 = pow(max(dot(N, H2), 0.0), 150.0) * 0.62 * exp(-dot(curDelta, curDelta) * 1.35);
  float spec3 = pow(max(dot(N, H3), 0.0), 68.0) * 0.26;

  // Metallic / pearl mica flake sparkle
  vec2 flakeCell = floor(vec2(uv.x * uResolution.x, uv.y * uResolution.y) * 0.45);
  float flakeRnd = hash21(flakeCell + floor(vec2(uTime * 1.4, -uTime * 2.0) * (0.2 + speed * 0.3)));
  float flakeSparkle = smoothstep(0.935, 1.0, flakeRnd) * sheen * uMica * (0.45 + 0.55 * fresnel);

  // Subtle warm iridescent pearl shimmer along metallic bands
  float iridPhase = (1.0 - NoV) * 4.5 + height * 2.2 + micro * 0.5;
  vec3 irid = 0.58 + 0.42 * cos(vec3(0.0, 2.094, 4.188) + iridPhase);
  vec3 metallicTint = mix(pigment * 1.2 + vec3(0.14, 0.10, 0.04), irid, 0.22);

  // Gentle subsurface glow on thick ridges
  float sss = smoothstep(0.38, 0.94, height) * (1.0 - NoV) * 0.10;

  vec3 diffuse = linAlbedo * (0.44 + 0.46 * diff1 + 0.14 * diff2 + 0.12 * diff3) * ao;
  diffuse = mix(diffuse, diffuse * (0.85 + metallicTint * 0.45), sheen * 0.22 * uMica);
  diffuse += linAlbedo * sss;

  vec3 coatColor =
    vec3(1.00, 0.97, 0.92) * (spec1 + softbox1 + lipRimLight * 0.55) +
    vec3(1.00, 0.93, 0.84) * spec2 +
    vec3(0.76, 0.88, 1.00) * spec3;
  vec3 sheenHighlight = metallicTint * (pow(max(dot(N, H1), 0.0), 18.0) * 0.24 + flakeSparkle * 0.85) * sheen * uMica;

  vec3 envRefl = mix(vec3(0.05, 0.07, 0.11), vec3(0.45, 0.53, 0.68), clamp(N.y * -0.5 + 0.55, 0.0, 1.0));
  vec3 color = diffuse + (coatColor * (0.60 + 0.72 * fresnel) + envRefl * fresnel * 0.24) * uGloss + sheenHighlight;

  // Soft top-lip depth and gentle vignette
  color *= mix(0.84, 1.0, topLipShade);
  vec2 vig = uv - 0.5;
  color *= 1.0 - dot(vig, vig) * 0.18;

  color = acesToneMap(color * 1.15);
  color = clamp(color, 0.0, 1.0);

  fragColor = vec4(color, 1.0);
}
`;
