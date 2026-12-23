// How CS2 blends the painted layers of a wall or floor. Ported from the MIT
// licensed renderer of ValveResourceFormat, see LICENSE.ValveResourceFormat.
export const LAYER_HELPERS = /* glsl */ `
#define saturate(x) clamp(x, 0.0, 1.0)
const vec3 Up = vec3(0.0, 0.0, 1.0);
const vec3 Luma = vec3(0.2125, 0.7154, 0.0721);
float GetLuma(vec3 c) { return dot(c, Luma); }
float Max3(vec3 v) { return max(max(v.x, v.y), v.z); }
float pow2(float x) { return x * x; }
vec3 SafePow(vec3 b, vec3 e) { return pow(max(b, vec3(1e-9)), e); }
vec3 ToLinear(vec3 c) { return mix(c / 12.92, pow((max(c, vec3(0.0)) + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 ToGamma(vec3 c) { c = max(c, vec3(0.0)); return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
float ContrastBrightness(float v, float contrast, float brightness) { return saturate(((v - 0.5) * contrast + 0.5) * brightness); }
vec3 DecodeNormal(vec2 encoded) {
  vec2 t = vec2(encoded.x + encoded.y - 1.003922, encoded.x - encoded.y);
  vec3 n = normalize(vec3(t, 1.0 - abs(t.x) - abs(t.y)));
  n.y = -n.y;
  return n;
}
/* Contrast around the texture's average color, saturation and brightness. */
vec3 ColorCorrect(vec3 c, vec3 csb, vec3 average) {
  c = ((c - average) * csb.x + average) * csb.z;
  return max(mix(vec3(GetLuma(c)), c, csb.y), vec3(0.0));
}
vec3 ColorizeTint(vec3 albedo, vec3 tint, float amount) {
  vec3 tintNorm = normalize(max(tint, vec3(0.001)));
  float luma = GetLuma(albedo);
  float tinted = min(luma / GetLuma(tintNorm), 3.0 * luma * Max3(tint));
  return saturate(mix(albedo, tintNorm * tinted, amount));
}
float LayerOcclusion(float occlusion, vec3 levels) {
  float exponent = -1.4427 * log(max(0.0001, 1.0 - levels.y));
  return saturate(mix(-levels.x, 2.0 - levels.z, pow(max(occlusion, 0.0), exponent)));
}
`;

export const LAYER_BLENDING = /* glsl */ `
struct Biplanar { vec2 majorUv, majorDx, majorDy, medianUv, medianDx, medianDy, weights; ivec2 majorAxes, medianAxes; };
const vec3 BiplanarU[3] = vec3[](vec3(-1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(-1.0, 0.0, 0.0));
const vec3 BiplanarV[3] = vec3[](vec3(0.0, 0.0, 1.0), vec3(0.0, -1.0, 0.0), vec3(0.0, 0.0, 1.0));
ivec2 UvAxes(ivec3 axis) { return axis.x == 1 ? axis.zy : axis.yz; }
vec2 Pick(vec3 v, ivec2 axes) { return vec2(v[axes.x], v[axes.y]); }
Biplanar GetBiplanar(vec3 normal, vec3 position) {
  vec3 a = abs(normal);
  ivec3 major = (a.x > a.y && a.x > a.z) ? ivec3(0, 1, 2) : (a.y > a.z ? ivec3(1, 2, 0) : ivec3(2, 0, 1));
  ivec3 minor = (a.x < a.y && a.x < a.z) ? ivec3(0, 1, 2) : (a.y < a.z ? ivec3(1, 2, 0) : ivec3(2, 0, 1));
  ivec3 median = ivec3(3) - minor - major;
  vec3 scaled = position * vec3(-1.0, 1.0, -1.0) / 64.0;
  vec3 dx = dFdx(scaled), dy = dFdy(scaled);
  Biplanar f;
  f.majorAxes = UvAxes(major); f.medianAxes = UvAxes(median);
  f.majorUv = Pick(scaled, f.majorAxes); f.majorDx = Pick(dx, f.majorAxes); f.majorDy = Pick(dy, f.majorAxes);
  f.medianUv = Pick(scaled, f.medianAxes); f.medianDx = Pick(dx, f.medianAxes); f.medianDy = Pick(dy, f.medianAxes);
  vec2 w = saturate((vec2(a[major.x], a[median.x]) - 0.5773) * 2.3657441);
  f.weights = w / max(w.x + w.y, 1e-4);
  return f;
}
vec4 SampleMaterial(sampler2D map, int uvSet, vec2 uv, vec2 scale, Biplanar f) {
  if (uvSet != 0) return texture(map, uv);
  return textureGrad(map, f.majorUv * scale, f.majorDx * scale, f.majorDy * scale) * f.weights.x
    + textureGrad(map, f.medianUv * scale, f.medianDx * scale, f.medianDy * scale) * f.weights.y;
}
vec3 ProjectedNormal(sampler2D map, vec2 scale, Biplanar f, vec3 n, vec3 t, vec3 b) {
  vec3 major = DecodeNormal(textureGrad(map, f.majorUv * scale, f.majorDx * scale, f.majorDy * scale).rg) * f.weights.x;
  vec3 median = DecodeNormal(textureGrad(map, f.medianUv * scale, f.medianDx * scale, f.medianDy * scale).rg) * f.weights.y;
  vec3 offset = BiplanarU[f.majorAxes.x] * major.x - BiplanarV[f.majorAxes.y] * major.y
    + BiplanarU[f.medianAxes.x] * median.x - BiplanarV[f.medianAxes.y] * median.y;
  vec3 world = normalize(offset + n);
  return vec3(dot(world, t), dot(world, b), dot(world, n));
}
vec3 LayerNormal(vec2 encoded, sampler2D map, int uvSet, vec2 scale, float contrast, float turn, Biplanar f, vec3 n, vec3 t, vec3 b) {
  vec3 result;
  if (uvSet != 0) {
    result = DecodeNormal(encoded);
    float c = cos(turn), s = sin(turn);
    result.xy = vec2(c * result.x + s * result.y, -s * result.x + c * result.y);
  } else result = ProjectedNormal(map, scale, f, n, t, b);
  return normalize(mix(Up, result, contrast));
}
float TextureLod(vec2 size, vec2 uv) {
  vec2 dx = dFdx(uv) * size, dy = dFdy(uv) * size;
  return max(0.0, 0.5 * log2(max(max(dot(dx, dx), dot(dy, dy)), 1e-8)));
}
float SoftnessAtRange(vec2 size, vec2 uv, float height, float scale, float share, float strength) {
  float lod = TextureLod(size, uv);
  return lod * lod * (0.0125 + fwidth(height * scale)) * 0.02 * strength * share;
}

struct Layer { vec3 albedo; float occlusion; vec4 height; vec2 encodedNormal; float tintMask; float roughness; };
struct Carry { float weight, difference, signedRaw, signedCarry, underHeight; };

float CombineOcclusion(float a, float b, float w, float combine, float replace) { return mix(a * mix(1.0, b, w * combine), b, w * replace); }
float CombineRoughness(float a, float b, float w, float combine, float replace) { return mix(a * (1.0 + (b - a) * 2.0 * w * combine), b, w * replace); }
float CombineMetalness(float a, float b, float w, float combine, float replace) { return mix(a * mix(1.0, b * 2.0, w * combine), b, w * replace); }
vec3 CombineNormal(vec3 a, vec3 b, float w, float combine, float replace) { return mix(mix(a, normalize(a + b - Up), w * combine), b, w * replace); }
vec3 CombineColor(vec3 a, vec3 b, float w, float overlay, float replace) {
  vec3 c = a;
  if (overlay > 0.0) c *= mix(vec3(1.0), ToGamma(saturate(b)) * 2.0, w * overlay);
  return mix(c, b, w * replace);
}
float BandWeight(float difference, float bf, float rawHeight, float softness, float maskWithHeight) {
  softness = max(softness, 1e-4);
  float quarter = softness * 0.25, edge = 0.02 + quarter;
  float fade = saturate(0.5 + difference / (2.0 * softness));
  fade = mix(fade, 1.0, saturate((saturate(bf + difference * 0.1 + 0.2) - (0.98 - quarter)) / edge));
  fade = mix(fade, 0.0, saturate((edge - saturate(bf + difference * 0.05 - 0.05)) / edge));
  return saturate(fade * mix(0.5, rawHeight, maskWithHeight) * 2.0);
}
Carry BlendLayer(Carry below, float bf, float rawHeight, float zero, float scale, float softness, float influence, float maskWithHeight) {
  Carry o = Carry(0.0, 0.0, 0.0, 0.0, below.underHeight);
  if (bf <= 0.0) return o;
  float signedFactor = 2.0 * bf - 1.0;
  float height = (rawHeight - zero) * scale + signedFactor + max(below.signedRaw, 0.0);
  o.difference = height - mix(below.signedCarry, below.underHeight, influence);
  o.weight = BandWeight(o.difference, bf, rawHeight, softness, maskWithHeight);
  o.signedRaw = signedFactor;
  if (o.weight > 0.05) {
    o.signedCarry = signedFactor * o.weight;
    o.underHeight = mix(below.underHeight, max(below.underHeight, height), o.weight);
  }
  return o;
}
/* Materials from before the newer blending overlap height bands instead. */
float OldBlend(float lower, float upper, float lowerScale, float upperScale, float lowerZero, float upperZero, float bf, float softness, float maskWithHeight) {
  lowerScale += softness;
  float below = (lower - lowerZero) * lowerScale;
  float low = (-lowerZero * lowerScale - (1.0 - upperZero) * (upperScale + softness)) - softness;
  float high = (1.0 - lowerZero) * lowerScale + upperZero * (upperScale + softness);
  float above = (upper - upperZero) * (upperScale - softness) + mix(low, high, bf);
  vec2 w = max(vec2(below, above) - max(below, above) + softness, vec2(0.0));
  return saturate(w.y / (w.x + 1e-4 + w.y) * mix(0.5, upper, maskWithHeight) * 2.0);
}
float PaintTransition(float bf, float k) { return saturate(bf * k) * saturate((1.0 - bf) * k); }
float SeamBand(float difference, float spread, float softness, float authored) {
  return (1.0 - smoothstep(spread - softness, spread + softness, abs(difference))) * (1.0 - saturate(softness / authored * 0.01));
}
struct Border { float spread, softness, offset; vec3 tint; vec2 amount; int tintMask, mode, setRoughness; float roughness; };
void ApplyBorder(inout vec3 lower, inout vec3 upper, inout float lowerRough, inout float upperRough, float difference, float bf,
  float heightScale, float softness, float weight, float rawHeight, float maskWithHeight, float tintMask, Border p) {
  if (p.spread <= 0.0) return;
  float paint = PaintTransition(bf, 5.0);
  float spread = p.spread * (0.5 + 0.5 * heightScale) * paint;
  float soft = softness + p.softness;
  float mask = mix(0.5, rawHeight, maskWithHeight) * 2.0;
  float amount = SeamBand(difference + p.offset, spread, soft, p.spread) * saturate(paint * mix(4.0, 1.0, saturate(soft * 0.5)))
    * mix(saturate(p.amount.x * mask), saturate(p.amount.y * mask), weight);
  float masked = p.tintMask == 1 ? tintMask : 1.0;
  if (p.mode == 3) {
    lower = mix(lower, ColorizeTint(lower, p.tint, masked), amount);
    upper = mix(upper, ColorizeTint(upper, p.tint, masked), amount);
  } else if (p.mode == 1) {
    lower = mix(lower, p.tint, amount * masked);
    upper = mix(upper, p.tint, amount * masked);
  } else {
    vec3 tint = p.mode == 2 ? p.tint * 2.0 : p.tint;
    lower *= mix(vec3(1.0), tint, amount * masked);
    upper *= mix(vec3(1.0), tint, amount * masked);
  }
  if (p.setRoughness == 1) {
    lowerRough = mix(lowerRough, p.roughness, amount * masked);
    upperRough = mix(upperRough, p.roughness, amount * masked);
  }
}
struct Bevel { float spread, softness, offset, strength, curve; vec2 amount; };
vec3 ApplyBevel(vec3 normal, vec3 n, vec3 t, vec3 b, vec3 position, float difference, float bf, float heightScale, float softness, float weight, Bevel p) {
  if (p.spread == 0.0 || p.strength == 0.0) return normal;
  float paint = PaintTransition(bf, 5.0);
  float spread = p.spread * (0.5 + 0.5 * heightScale) * paint;
  float soft = (softness + p.softness) * paint;
  difference += p.offset;
  float ramp = saturate(difference / max(spread + soft, 1e-5) * 0.5 + 0.5);
  float curve = 1.0 + p.curve * p.curve * 10.0;
  float height = p.curve > 0.0 ? pow(ramp, curve) : 1.0 - pow(1.0 - ramp, curve);
  vec3 ramped = position + n * height;
  vec3 slope = cross(dFdx(ramped), dFdy(ramped));
  if (paint == 0.0 || dot(slope, slope) <= 0.0) return normal;
  float amount = SeamBand(difference, spread, soft, p.spread) * mix(p.amount.x, p.amount.y, weight) * p.strength;
  vec3 bevel = normalize(mix(n, normalize(slope), amount));
  return normalize(normal + vec3(dot(bevel, t), dot(bevel, b), dot(bevel, n)) - Up);
}
float FacingMask(vec3 direction, vec3 n, vec3 layerNormal, float strength, float spread, float softness) {
  float facing = dot(normalize(direction + vec3(0.0, 0.0, 1e-4)), mix(n, layerNormal, strength));
  return saturate((facing - 1.0 + spread * 2.0) / (softness * 2.0) + 0.5);
}
float OverlayAmount(float tintMask, float maskStrength, float strength, float share) {
  float mask = maskStrength > 0.0 ? tintMask : 1.0 - tintMask;
  return mix(1.0, mask, abs(maskStrength)) * strength * share;
}
`;
