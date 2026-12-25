// One shader for every CS2 surface: the game's own textures and material
// settings, lit by the lighting baked into the map. The lighting maths follows
// the MIT licensed renderer of ValveResourceFormat.
import * as THREE from "three";
import { LAYER_BLENDING, LAYER_HELPERS } from "./layers.glsl.js";
import { STICKER } from "./sticker.glsl.js";

/** The game's inches (z up) from the scene's metres (y up). */
export const INCH = 0.0254;

const VERTEX = /* glsl */ `
#include <common>
#include <skinning_pars_vertex>
attribute vec4 frame;
#ifdef WORLD
attribute vec2 uv2;
attribute vec2 light;
attribute vec4 paint;
attribute vec4 shade;
attribute vec4 tint;
varying vec2 vLight;
varying vec4 vPaint;
#else
uniform vec4 uTint;
#endif
varying vec3 vPosition;
varying vec3 vNormalWs;
varying vec4 vTangentWs;
varying vec4 vUv12;
varying vec4 vUv34;
varying vec4 vDetail12;
varying vec2 vDetail3;
varying vec4 vShade;
varying vec4 vTint;
#ifdef LIQUID
varying float vAbove; /* inches from where the model stands, against gravity */
varying float vUpright;
#endif
uniform vec4 uUvTurn[8];
uniform vec4 uUvMove[8];
uniform int uUvSet[8];

vec2 Coordinates(int slot, vec2 first, vec2 second) {
  vec2 from = uUvSet[slot] == 2 ? second : first;
  return vec2(dot(uUvTurn[slot].xy, from), dot(uUvTurn[slot].zw, from)) + uUvMove[slot].xy;
}

void main() {
  vec3 objectNormal = normal;
  vec3 objectTangent = frame.xyz;
  vec3 transformed = position;
  #ifdef USE_SKINNING
    mat4 boneX = getBoneMatrix(skinIndex.x), boneY = getBoneMatrix(skinIndex.y), boneZ = getBoneMatrix(skinIndex.z), boneW = getBoneMatrix(skinIndex.w);
    mat4 skin = bindMatrixInverse * (skinWeight.x * boneX + skinWeight.y * boneY + skinWeight.z * boneZ + skinWeight.w * boneW) * bindMatrix;
    transformed = (skin * vec4(transformed, 1.0)).xyz;
    objectNormal = mat3(skin) * objectNormal;
    objectTangent = mat3(skin) * objectTangent;
  #endif
  vec4 world = modelMatrix * vec4(transformed, 1.0);
  vPosition = world.zxy / ${INCH};
  #ifdef LIQUID
    #ifdef USE_SKINNING
      mat4 whole = modelMatrix * skin;
    #else
      mat4 whole = modelMatrix;
    #endif
    vAbove = (world.y - whole[3].y) / ${INCH};
    vUpright = whole[1].y / length(whole[1].xyz);
  #endif
  vNormalWs = (mat3(modelMatrix) * objectNormal).zxy;
  vTangentWs = vec4((mat3(modelMatrix) * objectTangent).zxy, frame.w);
  #ifndef WORLD
    /* Left-handed people's guns are mirrored. */
    if (determinant(mat3(modelMatrix)) < 0.0) vTangentWs.w = -vTangentWs.w;
  #endif
  #ifdef WORLD
    vec2 second = uv2;
    vLight = light;
    vPaint = paint;
    vShade = shade;
    vTint = tint;
  #else
    vec2 second = uv;
    vShade = vec4(1.0);
    vTint = uTint;
  #endif
  vUv12 = vec4(Coordinates(0, uv, second), Coordinates(1, uv, second));
  vUv34 = vec4(Coordinates(2, uv, second), Coordinates(3, uv, second));
  vDetail12 = vec4(Coordinates(4, uv, second), Coordinates(5, uv, second));
  vDetail3 = Coordinates(6, uv, second);
  gl_Position = projectionMatrix * viewMatrix * world;
}`;

/** Light from the probes around `vPosition`, for what has no baked light. */
export const PROBES = /* glsl */ `
vec3 ProbeCoordinates() {
  vec3 d = vPosition - uProbeOrigin.xyz;
  float c = cos(uProbeOrigin.w), s = sin(uProbeOrigin.w);
  vec3 local = (vec3(d.x * c + d.y * s, -d.x * s + d.y * c, d.z) - uProbeLow) / uProbeSize;
  vec3 margin = 0.5 / uProbeCount;
  return (clamp(local, margin, 1.0 - margin) * uProbeCount + uProbeAtlas) / uProbeDims;
}
vec3 ProbeLight(vec3 at, vec3 n) {
  at.z /= 6.0;
  vec3 slice = mix(vec3(0.0, 1.0, 2.0), vec3(3.0, 4.0, 5.0), step(n, vec3(0.0))) / 6.0, w = n * n;
  return textureLod(tProbes, at + vec3(0.0, 0.0, slice.x), 0.0).rgb * w.x + textureLod(tProbes, at + vec3(0.0, 0.0, slice.y), 0.0).rgb * w.y
    + textureLod(tProbes, at + vec3(0.0, 0.0, slice.z), 0.0).rgb * w.z;
}
`;

/** The map's fog between `uEye` and `vPosition`. */
const FOG = /* glsl */ `
vec3 Fog(vec3 color) {
  vec3 away = (vPosition - uEye) * uPlace.w;
  float height = (vPosition.z - uPlace.z) * uPlace.w;
  float distance = length(away);
  float gradient = pow(clamp(distance * uGradientRange.y + uGradientRange.x, 0.0001, 1.0), uGradientRange.z);
  if (uGradientRange.w > 0.0) gradient *= pow(clamp(height * uGradientHeight.y + uGradientHeight.x, 0.0001, 1.0), uGradientRange.w);
  color = mix(color, uGradientColor.rgb, gradient * uGradientColor.a);
  if (uCubeFog.y > 0.0) {
    float amount = saturate(pow(max(distance * uCubeFog.y + uCubeFog.x, 0.0001), uCubeFog.w));
    if (uCubeFogHeight.z > 0.0) amount *= saturate(pow(max(height * uCubeFogHeight.y + uCubeFogHeight.x, 0.0001), uCubeFogHeight.z));
    float lod = saturate(1.0 - amount * uCubeFog.z) * uCubeFogHeight.w;
    vec3 d = away / max(distance, 1e-4);
    vec3 turned = vec3(d.x * uSkyTurn.x + d.y * uSkyTurn.y, -d.x * uSkyTurn.y + d.y * uSkyTurn.x, d.z);
    color = mix(color, textureLod(tFogSky, turned, lod).rgb * uSkyTurn.z, amount);
  }
  return color;
}`;

export const AIR = PROBES + FOG;

const LIGHTING = /* glsl */ `
varying vec3 vPosition;
varying vec3 vNormalWs;
varying vec4 vTangentWs;
varying vec4 vUv12;
varying vec4 vUv34;
varying vec4 vDetail12;
varying vec2 vDetail3;
varying vec4 vShade;
varying vec4 vTint;
#ifdef WORLD
varying vec2 vLight;
varying vec4 vPaint;
#endif

uniform vec3 uEye;
uniform vec3 uSunDirection;
uniform vec3 uSunColor;
uniform vec4 uSunChannel;
uniform samplerCube tReflection;
uniform vec4 uCubeOrigin;
uniform vec3 uCubeLow, uCubeHigh;
uniform vec4 uGradientColor, uGradientRange;
uniform vec2 uGradientHeight;
uniform samplerCube tFogSky;
uniform vec4 uCubeFog, uCubeFogHeight;
uniform vec4 uSkyTurn;
uniform vec4 uPlace; /* where the distant scenery is seen from, and how much larger it stands */
uniform highp sampler2DShadow tCast;
uniform mat4 uCastMatrix;
uniform float uCastOn, uTime;
uniform vec2 uShine; /* highlights from the sun, reflections of the surroundings */
#ifdef LIGHTMAP
uniform sampler2D tIrradiance, tDirection, tShadow;
#else
uniform highp sampler3D tProbes, tProbeShadow;
uniform vec4 uProbeOrigin;
uniform vec3 uProbeLow, uProbeSize, uProbeCount, uProbeAtlas, uProbeDims;
#endif

struct Surface {
  vec3 albedo, normalTs, normal, geometric, tangent, bitangent, emission, transmission;
  float roughness, metal, occlusion, opacity, reflectance, cloth, sheen;
};

/* Shadows of the players, which the baked lighting knows nothing about. */
float CastShadow(vec3 n) {
  if (uCastOn < 0.5) return 1.0;
  vec3 at = (uCastMatrix * vec4((vPosition + n * 1.5).yzx * ${INCH}, 1.0)).xyz * 0.5 + 0.5;
  if (any(lessThan(at, vec3(0.0))) || any(greaterThan(at, vec3(1.0)))) return 1.0;
  float lit = 0.0;
  vec2 texel = 1.0 / vec2(textureSize(tCast, 0));
  for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) lit += texture(tCast, vec3(at.xy + vec2(x, y) * texel, at.z - 0.0006));
  return lit / 9.0;
}

#ifdef LIGHTMAP
/* Baked shadows are coarse, a smooth filter hides their steps. */
float BakedShadow(vec2 uv) {
  vec2 size = vec2(textureSize(tShadow, 0));
  vec2 texel = uv * size - 0.5, base = floor(texel), f = texel - base, f2 = f * f, f3 = f2 * f;
  vec2 w0 = (-f3 + 3.0 * f2 - 3.0 * f + 1.0) / 6.0, w1 = (3.0 * f3 - 6.0 * f2 + 4.0) / 6.0;
  vec2 w2 = (-3.0 * f3 + 3.0 * f2 + 3.0 * f + 1.0) / 6.0, w3 = f3 / 6.0;
  vec2 a = w0 + w1, b = w2 + w3;
  vec2 p = (base + w1 / a - 1.5) / size, q = (base + w3 / b + 0.5) / size;
  return dot(textureLod(tShadow, p, 0.0) * a.x * a.y + textureLod(tShadow, vec2(q.x, p.y), 0.0) * b.x * a.y
    + textureLod(tShadow, vec2(p.x, q.y), 0.0) * a.x * b.y + textureLod(tShadow, q, 0.0) * b.x * b.y, uSunChannel);
}
#else
${PROBES}#endif

vec3 IntoBox(vec3 v) {
  float c = cos(uCubeOrigin.w), s = sin(uCubeOrigin.w);
  return vec3(v.x * c + v.y * s, -v.x * s + v.y * c, v.z);
}
const float LAST_MIP = 6.0;

${FOG}
/* The soft edge glow of woven cloth, in place of a highlight. */
float Fuzz(float rough, float nh, float nl, float nv) {
  float tight = 1.0 / max(rough * rough, 1e-4);
  return (tight + 2.0) * pow(max(1.0 - nh * nh, 0.0078125), tight * 0.5) * 0.5 * saturate(1.0 / max(4.0 * (nl + nv - nl * nv), 1e-4));
}

vec3 Light(Surface s, bool occludeSun) {
  vec3 view = normalize(uEye - vPosition);
  vec3 dx = dFdx(s.geometric), dy = dFdy(s.geometric);
  float rough = max(max(s.roughness, pow(saturate(max(dot(dx, dx), dot(dy, dy))), 0.333)), 0.03);
  vec3 diffuse = s.albedo * (1.0 - s.metal);
  vec3 specular = mix(vec3(s.reflectance), s.albedo, s.metal);
  if (s.cloth > 0.0) specular = mix(specular, saturate(sqrt(s.albedo) * s.sheen), s.cloth);
  float occluded = 1.0;
  vec3 ambient;
  float sun;
  #ifdef LIGHTMAP
    vec3 irradiance = texture(tIrradiance, vLight).rgb;
    vec4 baked = texture(tDirection, vLight);
    vec2 toward = baked.xy * 2.0 - 1.0;
    vec3 from = vec3(toward, sqrt(max(0.0, 1.0 - dot(toward, toward))));
    vec3 even = irradiance * saturate(baked.z);
    ambient = max(0.0, dot(from, s.normalTs)) * (irradiance - even) / max(from.z, 0.05) + even;
    occluded = baked.a;
    sun = saturate(1.0 - BakedShadow(vLight));
  #else
    vec3 at = ProbeCoordinates();
    ambient = ProbeLight(at, s.normal);
    sun = saturate(1.0 - dot(textureLod(tProbeShadow, at, 0.0), uSunChannel));
  #endif
  sun *= CastShadow(s.geometric);

  float facing = dot(s.normal, uSunDirection);
  vec3 sunlight = uSunColor * sun;
  float toSun = saturate(facing);
  vec3 direct = sunlight * toSun;
  vec3 halfway = normalize(view + uSunDirection);
  float nh = saturate(dot(s.normal, halfway)), nv = saturate(dot(s.normal, view)), vh = saturate(dot(uSunDirection, halfway));
  float alpha = max(rough * rough, 0.002);
  float a = nh * alpha, k = min(alpha / (1.0 - nh * nh + a * a), 453.5);
  float visible = 0.5 / max(toSun * (nv * (1.0 - alpha) + alpha) + nv * (toSun * (1.0 - alpha) + alpha), 0.0001);
  vec3 fresnel = mix(specular, vec3(1.0), pow(1.0 - vh, 5.0));
  float lobe = k * k * visible;
  if (s.cloth > 0.0) lobe = mix(lobe, Fuzz(rough, nh, toSun, nv) * toSun, s.cloth);
  vec3 shine = lobe * toSun * fresnel * sunlight * uShine.x;

  vec3 bounce = reflect(-view, s.normal);
  float smoothness = saturate(1.0 - rough * rough);
  bounce = normalize(mix(s.normal, bounce, smoothness * (sqrt(smoothness) + rough * rough)));
  vec3 local = IntoBox(vPosition - uCubeOrigin.xyz), ray = IntoBox(bounce);
  vec3 far = max((uCubeLow - local) / ray, (uCubeHigh - local) / ray);
  vec3 hit = normalize(local + ray * abs(min(min(far.x, far.y), far.z)));
  vec3 mirrored = textureLod(tReflection, normalize(mix(hit, ray, sqrt(rough))), sqrt(rough) * LAST_MIP).rgb;
  /* Reflections were captured in the open; match them to how bright it is here. */
  float captured = GetLuma(textureLod(tReflection, IntoBox(s.normal), LAST_MIP).rgb);
  float here = GetLuma(ambient + direct * 0.25);
  mirrored *= min(here / max(captured, 1e-4), mix(1.0, 4.0, saturate((rough - 0.1) / 0.9)));
  vec4 r = rough * vec4(-1.0, -0.0275, -0.572, 0.022) + vec4(1.0, 0.0425, 1.04, -0.04);
  float a004 = min(r.x * r.x, exp2(-9.28 * nv)) * r.x + r.y;
  vec2 split = vec2(-1.04, 1.04) * a004 + r.zw;
  vec3 scatter = specular * split.x + split.y;
  if (s.cloth > 0.0) scatter = mix(scatter, specular * Fuzz(rough, saturate(dot(normalize(s.normal + view), s.normal)), 1.0, nv), s.cloth);
  scatter *= uShine.y;
  vec3 reflected = mirrored * scatter * occluded * s.occlusion;

  vec3 result = diffuse * (direct * (occludeSun ? s.occlusion : 1.0) + ambient * s.occlusion * (1.0 - scatter * (1.0 - s.cloth))) + shine * (occludeSun ? s.occlusion : 1.0) + reflected;
  result += s.transmission * sunlight * saturate(-facing);
  return result + s.emission;
}

void Frame(inout Surface s) {
  float inverse = 1.0 / max(length(vNormalWs), 1e-5);
  s.geometric = vNormalWs * inverse;
  s.tangent = vTangentWs.xyz * inverse;
  s.bitangent = cross(s.geometric, s.tangent) * (vTangentWs.w > 0.0 ? 1.0 : -1.0);
  #ifdef DOUBLE_SIDED
    if (!gl_FrontFacing) s.geometric = -s.geometric;
  #endif
  s.emission = vec3(0.0);
  s.transmission = vec3(0.0);
  s.reflectance = 0.04;
  s.opacity = 1.0;
  s.metal = 0.0;
  s.cloth = 0.0;
  s.sheen = 0.667;
  s.occlusion = 1.0;
}
void Bump(inout Surface s, vec3 normalTs) {
  s.normalTs = normalTs;
  s.normal = normalize(s.tangent * normalTs.x + s.bitangent * normalTs.y + s.geometric * normalTs.z);
}
/* Smooths cut-out edges with multisampling. */
float Cutout(float alpha, float reference) {
  return saturate((alpha - reference) / max(fwidth(alpha), 0.0001) + 0.5);
}
`;

const LAYERED = /* glsl */ `
uniform sampler2D tColor1, tHeight1, tNormal1;
#if LAYERS > 1
uniform sampler2D tColor2, tHeight2, tNormal2;
#endif
#if LAYERS > 2
uniform sampler2D tColor3, tHeight3, tNormal3;
#endif
#ifdef DETAIL
uniform sampler2D tDetail1;
#if LAYERS > 1
uniform sampler2D tDetail2;
#endif
#if LAYERS > 2
uniform sampler2D tDetail3;
#endif
#endif
#ifdef OVERLAY
uniform sampler2D tOverlay;
#endif
/* Per layer settings, layer 1 at index 0. */
uniform int uLayerUv[3], uShadeMode[3], uCorrect[3];
uniform vec4 uTuneA[3];   /* normal contrast, uv turn, roughness contrast, roughness brightness */
uniform vec4 uTuneB[3];   /* tint mask contrast, brightness, height scale, height zero */
uniform vec4 uTuneC[3];   /* metal, model tint, detail contrast, detail turn */
uniform vec3 uAdjust[3], uAverage[3], uLayerTint[3], uOcclusionLevels[3];
uniform vec2 uLayerScale[3], uDetailScale[3];
uniform int uDetailUv[3];
uniform vec4 uBlend[3];   /* softness, underlying influence, mask with height, facing on */
uniform vec4 uCombineA[3]; /* color overlay, color replace, normal combine, normal replace */
uniform vec4 uCombineB[3]; /* roughness combine, replace, occlusion combine, replace */
uniform vec2 uCombineC[3]; /* metal combine, replace */
uniform vec4 uBorderA[3]; /* spread, softness, offset, roughness */
uniform vec3 uBorderTint[3];
uniform vec2 uBorderAmount[3];
uniform vec3 uBorderMode[3]; /* mode, tint mask, set roughness */
uniform vec4 uBevelA[3]; /* spread, softness, offset, strength */
uniform vec3 uBevelB[3]; /* curve, amounts */
uniform vec4 uFacingA[3]; /* direction, spread */
uniform vec2 uFacingB[3]; /* normal strength, softness */
uniform float uRangeSoftness;
uniform vec3 uOverlayStrength, uOverlayMask;
uniform vec2 uOverlayContrast, uOverlayScale;
uniform int uOverlayUv;
uniform float uCut;

Layer ReadLayer(int i, sampler2D colorMap, sampler2D heightMap, sampler2D normalMap, vec2 uv, Biplanar f) {
  vec4 color = SampleMaterial(colorMap, uLayerUv[i], uv, uLayerScale[i], f);
  vec4 height = SampleMaterial(heightMap, uLayerUv[i], uv, uLayerScale[i], f);
  vec4 bump = SampleMaterial(normalMap, uLayerUv[i], uv, uLayerScale[i], f);
  Layer layer;
  layer.tintMask = ContrastBrightness(height.g, uTuneB[i].x, uTuneB[i].y);
  layer.roughness = ContrastBrightness(bump.b, uTuneA[i].z, uTuneA[i].w);
  layer.height = vec4(height.rgb, uTuneC[i].x > 0.5 ? height.a : 0.0);
  layer.encodedNormal = bump.rg;
  layer.occlusion = color.a;
  vec3 corrected = ColorCorrect(color.rgb, uAdjust[i], uAverage[i]);
  vec3 albedo = mix(uCorrect[i] == 1 ? corrected : color.rgb, uLayerTint[i] * corrected, layer.tintMask);
  vec3 tint = ToLinear(vTint.rgb);
  float amount = (1.0 - min(min(tint.r, tint.g), tint.b)) * layer.tintMask * uTuneC[i].y;
  layer.albedo = ColorizeTint(albedo, tint, amount);
  return layer;
}
vec3 ReadNormal(int i, Layer layer, sampler2D normalMap, Biplanar f, Surface s) {
  return LayerNormal(layer.encodedNormal, normalMap, uLayerUv[i], uLayerScale[i], uTuneA[i].x, uTuneA[i].y, f, s.geometric, s.tangent, s.bitangent);
}
vec3 AddDetail(int i, vec3 normal, sampler2D map, vec2 uv, Biplanar f, Surface s) {
  vec2 encoded = uDetailUv[i] != 0 ? texture(map, uv).rg : vec2(0.0);
  vec3 detail = LayerNormal(encoded, map, uDetailUv[i], uDetailScale[i], uTuneC[i].z, uTuneC[i].w, f, s.geometric, s.tangent, s.bitangent);
  return normalize(normal + detail - Up);
}

struct Stack { vec3 color; float occlusion, roughness; vec3 normal; float metal; };

void Lay(int i, inout Stack stack, inout Carry carry, Layer layer, vec3 layerNormal, float bf, float softness, float scaleBelow, float heightBelow, float zeroBelow,
  inout float tintBelow, out float weight, Surface s) {
  float raw = layer.height.r;
  #ifdef OLD_BLEND
    weight = OldBlend(heightBelow, raw, scaleBelow, uTuneB[i].z, zeroBelow, uTuneB[i].w, bf, softness, uBlend[i].z);
    carry.difference = (weight - 0.5) * softness;
  #else
    carry = BlendLayer(carry, bf, raw, uTuneB[i].w, uTuneB[i].z, softness, uBlend[i].y, uBlend[i].z);
    weight = carry.weight;
  #endif
  float tintMask = mix(tintBelow, layer.tintMask, weight);
  float used = weight > 0.05 ? weight : 0.0;
  float span = max(abs(scaleBelow), abs(uTuneB[i].z));
  vec3 color = layer.albedo;
  float rough = layer.roughness;
  Border border = Border(uBorderA[i].x, uBorderA[i].y, uBorderA[i].z, uBorderTint[i], uBorderAmount[i], int(uBorderMode[i].y), int(uBorderMode[i].x), int(uBorderMode[i].z), uBorderA[i].w);
  ApplyBorder(stack.color, color, stack.roughness, rough, carry.difference, bf, span, softness, weight, raw, uBlend[i].z, tintMask, border);
  Bevel bevel = Bevel(uBevelA[i].x, uBevelA[i].y, uBevelA[i].z, uBevelA[i].w, uBevelB[i].x, uBevelB[i].yz);
  stack.normal = ApplyBevel(stack.normal, s.geometric, s.tangent, s.bitangent, vPosition, carry.difference, bf, span, softness, weight, bevel);
  stack.normal = CombineNormal(stack.normal, layerNormal, used, uCombineA[i].z, uCombineA[i].w);
  stack.color = CombineColor(stack.color, color, used, uCombineA[i].x, uCombineA[i].y);
  stack.roughness = CombineRoughness(stack.roughness, rough, used, uCombineB[i].x, uCombineB[i].y);
  stack.occlusion = CombineOcclusion(stack.occlusion, LayerOcclusion(layer.occlusion, uOcclusionLevels[i]), used, uCombineB[i].z, uCombineB[i].w);
  stack.metal = CombineMetalness(stack.metal, layer.height.a, used, uCombineC[i].x, uCombineC[i].y);
  tintBelow = tintMask;
}

void main() {
  Surface s;
  Frame(s);
  Biplanar f = GetBiplanar(s.geometric, vPosition);
  Layer one = ReadLayer(0, tColor1, tHeight1, tNormal1, vUv12.xy, f);
  vec3 normalOne = ReadNormal(0, one, tNormal1, f, s);
  #ifdef DETAIL
    normalOne = AddDetail(0, normalOne, tDetail1, vDetail12.xy, f, s);
  #endif
  #ifdef ALPHA_TEST
    s.opacity = Cutout(one.occlusion, uCut);
    if (s.opacity <= 0.0) discard;
    one.occlusion = one.height.b;
  #endif
  Stack stack = Stack(one.albedo, LayerOcclusion(one.occlusion, uOcclusionLevels[0]), one.roughness, normalOne, one.height.a);
  vec3 vertexColor = mix(vec3(1.0), vShade.rgb, vShade.a);
  #if LAYERS > 1
    Layer two = ReadLayer(1, tColor2, tHeight2, tNormal2, vUv12.zw, f);
    vec3 normalTwo = ReadNormal(1, two, tNormal2, f, s);
    #ifdef DETAIL
      normalTwo = AddDetail(1, normalTwo, tDetail2, vDetail12.zw, f, s);
    #endif
    float bf2 = saturate(vPaint.x * 1.1 - 0.05), bf3 = saturate(vPaint.y * 1.1 - 0.05);
    vec3 shares = normalize(vec3(saturate(1.0 - bf2 - bf3), bf2, bf3));
    float range1 = SoftnessAtRange(vec2(textureSize(tHeight1, 0)), vUv12.xy, one.height.r, uTuneB[0].z, shares.x, uRangeSoftness);
    float range2 = SoftnessAtRange(vec2(textureSize(tHeight2, 0)), vUv12.zw, two.height.r, uTuneB[1].z, shares.y, uRangeSoftness);
    if (uBlend[1].w > 0.5) bf2 *= FacingMask(uFacingA[1].xyz, s.geometric, s.tangent * normalOne.x + s.bitangent * normalOne.y + s.geometric * normalOne.z, uFacingB[1].x, uFacingA[1].w, uFacingB[1].y);
    float tintBelow = one.tintMask, w2 = 0.0, w3 = 0.0;
    Carry carry = Carry(0.0, 0.0, 0.0, 0.0, (one.height.r - uTuneB[0].w) * uTuneB[0].z);
    float soft2 = clamp(vPaint.w + uBlend[1].x, 1e-4, 1.0) + range1 * 2.0 + range2;
    Lay(1, stack, carry, two, normalTwo, bf2, soft2, uTuneB[0].z, one.height.r, uTuneB[0].w, tintBelow, w2, s);
    float mask3 = 0.0;
    #if LAYERS > 2
      Layer three = ReadLayer(2, tColor3, tHeight3, tNormal3, vUv34.xy, f);
      vec3 normalThree = ReadNormal(2, three, tNormal3, f, s);
      #ifdef DETAIL
        normalThree = AddDetail(2, normalThree, tDetail3, vDetail3, f, s);
      #endif
      if (uBlend[2].w > 0.5) bf3 *= FacingMask(uFacingA[2].xyz, s.geometric, s.tangent * stack.normal.x + s.bitangent * stack.normal.y + s.geometric * stack.normal.z, uFacingB[2].x, uFacingA[2].w, uFacingB[2].y);
      float range3 = SoftnessAtRange(vec2(textureSize(tHeight3, 0)), vUv34.xy, three.height.r, uTuneB[2].z, shares.z, uRangeSoftness);
      float soft3 = clamp(vPaint.w + uBlend[2].x, 1e-4, 1.0) + range1 + range2 + range3;
      Lay(2, stack, carry, three, normalThree, bf3, soft3, mix(uTuneB[0].z, uTuneB[1].z, w2), mix(one.height.r, two.height.r, w2), mix(uTuneB[0].w, uTuneB[1].w, w2), tintBelow, w3, s);
      mask3 = three.tintMask;
    #endif
    float share2 = w2 * (1.0 - w3), share1 = saturate(1.0 - share2 - w3);
    #ifdef OVERLAY
      float over = OverlayAmount(one.tintMask, uOverlayMask.x, uOverlayStrength.x, share1) + OverlayAmount(two.tintMask, uOverlayMask.y, uOverlayStrength.y, share2);
      #if LAYERS > 2
        over += OverlayAmount(mask3, uOverlayMask.z, uOverlayStrength.z, w3);
      #endif
      if (over > 0.0) {
        vec3 o = SampleMaterial(tOverlay, uOverlayUv, vUv34.zw, uOverlayScale, f).rgb * 2.0 - 1.0;
        vec3 factor = max(vec3(0.0), 1.0 + (1.0 - SafePow(1.0 - max(vec3(0.0), o), vec3(uOverlayContrast.y))) * uOverlayContrast.y
          + (SafePow(1.0 + min(vec3(0.0), o), vec3(uOverlayContrast.x)) - 1.0) * uOverlayContrast.x);
        stack.color *= mix(vec3(1.0), factor, over);
      }
    #endif
    float masked = one.tintMask * share1 + two.tintMask * share2 + mask3 * w3;
    float open = float(uShadeMode[0] != 0) * share1 + float(uShadeMode[1] != 0) * share2 + float(uShadeMode[2] != 0) * w3;
    float enabled = float(uShadeMode[0] != 2) * share1 + float(uShadeMode[1] != 2) * share2;
    float shading = saturate(open + masked) * enabled;
    #if LAYERS > 2
      shading += float(uShadeMode[2] != 2) * w3;
    #endif
    stack.color *= mix(vec3(1.0), vertexColor, saturate(shading));
  #else
    stack.color *= mix(vec3(1.0), vertexColor, one.height.g);
  #endif
  s.albedo = stack.color;
  s.roughness = stack.roughness;
  s.occlusion = stack.occlusion;
  s.metal = stack.metal;
  Bump(s, stack.normal);
  gl_FragColor = vec4(Fog(Light(s, true)), s.opacity);
}`;

const SIMPLE = /* glsl */ `
#ifdef WOVEN
uniform sampler2D tGloss;
#endif
uniform sampler2D tColor, tNormal, tMetal, tOcclusion, tMask, tGlow;
#ifdef SECOND_LAYER
uniform sampler2D tLayerColor, tLayerNormal, tLayerOcclusion;
uniform vec3 uLayerColor;
#endif
#ifdef MODULATED
uniform sampler2D tModulation;
uniform float uSoftness;
uniform vec4 uEdge;      /* strength, offset, softness of the tinted edge */
uniform vec3 uEdgeTint, uRounding; /* width, sharpness, strength of the rounded edge */
#endif
#ifdef DETAILED
uniform sampler2D tDetail;
uniform vec4 uDetailTint;
#endif
#ifdef DETAIL_MASK
uniform sampler2D tDetailMask;
uniform float uDetailFull;
#endif
#ifdef DECAL
uniform sampler2D tDecal;
#endif
#ifdef TWICE
uniform sampler2D tSecond;
#endif
#ifdef ANIMATED
uniform vec4 uCells; /* columns, rows, how many are used, seconds each */
#endif
uniform vec3 uFirstTint;
uniform vec3 uSecondUv;  /* occlusion, tint mask, glow from the second coordinates */
uniform float uOcclusionScale, uFade;
uniform vec3 uCorrection, uAverageColor, uCorrectionTint;
uniform vec4 uFlags;     /* correct color, tint mask on, vertex color on, metal from color alpha */
uniform vec4 uRough;     /* contrast, brightness, fixed roughness or -1, roughness from the metal map */
uniform vec4 uMetal;     /* fixed metalness or -1, remap low, high, reflectance */
uniform vec4 uGlow;      /* tint, strength */
uniform float uGlowAlbedo, uNormalStrength, uCut, uOpacity, uCloth, uSheen, uThrough;
uniform vec4 uMetalPick;

float Modulate(float blend, float mask, float softness) { return smoothstep(max(0.0, mask - softness), min(1.0, mask + softness), blend); }

void main() {
  Surface s;
  Frame(s);
  vec2 uv = vUv12.xy, second = vDetail3;
  #ifdef ANIMATED
    float cell = floor(mod(uTime / uCells.w, uCells.z));
    uv = (fract(uv) + vec2(mod(cell, uCells.x), floor(cell / uCells.x))) / uCells.xy;
  #endif
  vec4 color = texture(tColor, uv);
  vec4 bump = texture(tNormal, vUv12.zw);
  color.rgb *= uFirstTint;
  #ifdef TWICE
    color *= texture(tSecond, vUv34.xy);
  #endif
  float occlusion = texture(tOcclusion, uSecondUv.x > 0.5 ? second : uv).r;
  if (uOcclusionScale > 0.0) occlusion = min(mix(1.0, 2.0 * occlusion, uOcclusionScale), 1.0);
  #ifdef SECOND_LAYER
    float blend = vPaint.x;
    #ifdef MODULATED
      vec4 modulation = texture(tModulation, vDetail12.xy);
      float mask = MODULATED == 3 ? modulation.a : modulation.g;
      blend = Modulate(vPaint.x, mask, MODULATED == 1 ? modulation.r : uSoftness);
      if (MODULATED > 1) {
        float edge = Modulate(saturate(vPaint.x + uEdge.y), mask, uEdge.z);
        color.rgb *= mix(vec3(1.0), uEdgeTint, (1.0 - abs(edge * 2.0 - 1.0)) * uEdge.x);
      }
    #endif
    vec4 upper = texture(tLayerColor, vUv34.xy);
    color = mix(color, vec4(upper.rgb * uLayerColor, upper.a), blend);
    bump = mix(bump, texture(tLayerNormal, vUv34.zw), blend);
    occlusion = mix(occlusion, texture(tLayerOcclusion, vUv34.xy).r, blend);
  #endif
  vec4 metal = texture(tMetal, uv);
  if (uFlags.x > 0.5) color.rgb = uCorrectionTint * ColorCorrect(color.rgb, uCorrection, uAverageColor);
  #ifdef DETAILED
    float fine = uDetailTint.a;
    #ifdef DETAIL_MASK
      fine *= max(texture(tDetailMask, uSecondUv.x > 0.5 ? second : uv).r, uDetailFull);
    #endif
    vec3 grain = mix(vec3(1.0), texture(tDetail, vDetail12.zw).rgb * uDetailTint.rgb * 2.0, fine);
  #else
    const vec3 grain = vec3(1.0);
  #endif
  s.opacity = color.a * uOpacity;
  if (uFlags.z > 0.5) { color.rgb *= vShade.rgb; s.opacity *= vShade.a; }
  vec3 tint = ToLinear(vTint.rgb);
  s.albedo = color.rgb * (uFlags.y > 0.5 ? mix(vec3(1.0), tint, texture(tMask, uSecondUv.y > 0.5 ? second : uv).r) : tint) * grain;
  #ifdef DECAL
    vec4 decal = texture(tDecal, second);
    s.albedo = DECAL == 0 ? mix(s.albedo, decal.rgb, decal.a) : s.albedo * decal.rgb;
  #endif
  s.opacity = max(s.opacity - uFade, 0.0);
  #ifdef ALPHA_TEST
    s.opacity = Cutout(s.opacity, uCut);
    if (s.opacity <= 0.0) discard;
  #endif
  #if !defined(BLENDED) && !defined(MIXED)
  #ifndef ALPHA_TEST
    s.opacity = 1.0;
  #endif
  #endif
  vec3 normalTs = DecodeNormal(bump.rg);
  normalTs.xy *= uNormalStrength;
  s.roughness = uRough.w > 0.5 ? metal.r : uRough.z >= 0.0 ? uRough.z : ContrastBrightness(bump.b, uRough.x, uRough.y);
  #ifdef WOVEN
    s.roughness = dot(texture(tGloss, uv).rg, vec2(0.5));
  #endif
  float measured = uFlags.w > 0.5 ? color.a : dot(metal, uMetalPick);
  s.metal = uMetal.x >= 0.0 ? uMetal.x : mix(uMetal.y, uMetal.z, measured);
  s.reflectance = uMetal.w;
  s.cloth = uCloth * metal.b * (1.0 - s.metal);
  s.sheen = uSheen;
  s.occlusion = occlusion;
  Bump(s, normalize(normalTs));
  #ifdef MODULATED
    if (uRounding.z != 0.0) {
      float slope = Modulate(vPaint.x, mask, uSoftness * uRounding.x);
      vec3 raised = vPosition + s.geometric * slope * uRounding.z;
      vec3 rounded = normalize(cross(-dFdy(raised), dFdx(raised)));
      s.normal = normalize(s.normal + rounded * saturate((1.0 - 2.0 * abs(0.5 - slope)) * uRounding.y));
    }
  #endif
  s.transmission = s.albedo * uThrough;
  if (uGlow.w > 0.0) s.emission = texture(tGlow, uSecondUv.z > 0.5 ? second : uv).r * uGlow.rgb * uGlow.w * mix(vec3(1.0), s.albedo, uGlowAlbedo);
  #ifdef UNLIT
    vec3 lit = s.albedo + s.emission;
  #else
    vec3 lit = Light(s, false);
  #endif
  #ifdef MIXED
    /* Multiplied with what is behind, so a clear spot has to change nothing. */
    vec3 through = MIXED == 3 ? color.rgb : lit;
    gl_FragColor = vec4(mix(vec3(MIXED == 3 ? 0.5 : MIXED == 5 ? 1.0 : 0.0), through, s.opacity), s.opacity);
  #elif defined(ADDED)
    gl_FragColor = vec4(lit * s.opacity, 1.0);
  #else
    gl_FragColor = vec4(Fog(lit), s.opacity);
  #endif
}`;

const GLASS = /* glsl */ `
uniform sampler2D tColor, tNormal, tMask;
uniform vec2 uRemap;
void main() {
  Surface s;
  Frame(s);
  vec4 dust = texture(tColor, vUv12.xy);
  vec4 bump = texture(tNormal, vUv12.xy);
  vec4 through = texture(tMask, vUv12.xy);
  s.albedo = dust.rgb;
  s.opacity = mix(uRemap.x, uRemap.y, saturate(dust.a));
  s.roughness = bump.b;
  vec3 normalTs = DecodeNormal(bump.rg);
  Bump(s, normalTs);
  vec3 view = normalize(uEye - vPosition);
  vec3 tint = through.rgb * ToLinear(vTint.rgb);
  float cosine = max(0.0, dot(view, s.geometric));
  float bent = sqrt(1.0 - (1.0 - cosine * cosine) / 2.25);
  float fresnel = mix(0.04, 1.0, pow(1.0 - max(0.0, dot(view, s.normal)), 5.0));
  vec3 passed = (1.0 - fresnel) * pow(tint, vec3(1.0 / max(0.01, bent))) * (1.0 - s.opacity);
  Surface bare = s;
  bare.albedo = vec3(0.0);
  vec3 reflected = Light(bare, false);
  vec3 lit = (Light(s, false) - reflected) * s.opacity + reflected;
  gl_FragColor = vec4(Fog(lit), 1.0 - dot(passed, vec3(1.0 / 3.0)));
}`;

/* A glass bottle, partly full. What is seen through it are the reflections of the surroundings, from behind. */
const LIQUID = /* glsl */ `
uniform sampler2D tColor, tNormal, tMask;
uniform vec3 uLiquid, uLevels; /* its color, and how high it stands upright, lying and on its head */
uniform vec4 uClear; /* brightness through glass and through what is in it, normal strength, roughness of the glass */
varying float vAbove;
varying float vUpright;
vec3 Behind(vec3 way, float blur) {
  vec3 local = IntoBox(vPosition - uCubeOrigin.xyz), ray = IntoBox(way);
  vec3 far = max((uCubeLow - local) / ray, (uCubeHigh - local) / ray);
  vec3 hit = normalize(local + ray * abs(min(min(far.x, far.y), far.z)));
  float captured = GetLuma(textureLod(tReflection, ray, LAST_MIP).rgb);
  float here = GetLuma(ProbeLight(ProbeCoordinates(), way));
  return textureLod(tReflection, hit, blur * LAST_MIP).rgb * min(here / max(captured, 1e-4), 4.0);
}
void main() {
  Surface s;
  Frame(s);
  vec4 color = texture(tColor, vUv12.xy);
  vec4 bump = texture(tNormal, vUv12.xy);
  float glass = texture(tMask, vUv12.xy).r;
  vec3 normalTs = DecodeNormal(bump.rg);
  normalTs.xy *= mix(1.0, uClear.z, glass);
  Bump(s, normalize(normalTs));
  s.albedo = color.rgb;
  s.roughness = bump.b;
  vec3 label = Light(s, false);
  /* The glass itself only shines. */
  s.albedo = vec3(0.0);
  s.roughness = min(s.roughness, uClear.w);
  vec3 shine = Light(s, false);
  vec3 view = normalize(uEye - vPosition);
  float level = vUpright > 0.0 ? mix(uLevels.y, uLevels.x, vUpright) : mix(uLevels.y, uLevels.z, -vUpright);
  float full = smoothstep(0.06, -0.06, vAbove - level);
  /* A round body of liquid turns what is behind it around, empty glass hardly does. */
  vec3 bent = refract(-view, s.normal, mix(0.93, 0.72, full));
  /* Light has further to go at the edges. */
  float facing = saturate(dot(view, s.normal));
  vec3 tint = pow(max(color.rgb, vec3(0.002)), vec3(mix(1.35, 0.75, facing)));
  vec3 through = Behind(bent, mix(0.12, 0.3, full)) * tint * mix(uClear.x, uClear.y, full) * mix(vec3(1.0), uLiquid, full);
  /* The surface of the liquid, against the glass. */
  through *= 1.0 + 0.7 * full * smoothstep(0.16, 0.0, abs(vAbove - level + 0.1));
  float fresnel = mix(0.04, 1.0, pow(1.0 - facing, 5.0));
  gl_FragColor = vec4(Fog(mix(label, through * (1.0 - fresnel) + shine, glass)), 1.0);
}`;

/* Rippled water, tinted by its own color. How deep it is stays unknown here. */
const WATER = /* glsl */ `
uniform sampler2D tNormal;
uniform vec3 uDeep;
uniform vec4 uWaves; /* scale, speed, strength */
vec2 Ripple(vec2 at, vec2 scale, float angle) {
  vec2 way = vec2(sin(angle), cos(angle));
  return texture(tNormal, at / scale + way * uTime * uWaves.z * 0.1).xy - 0.5;
}
void main() {
  Surface s;
  Frame(s);
  vec2 at = vPosition.xy / 30.0;
  vec2 slope = Ripple(at, uWaves.xy * 0.5, 0.6) + 0.6 * Ripple(at.yx, uWaves.xy * 0.23, 2.4) + 0.35 * Ripple(at, uWaves.xy * 0.1, 4.1);
  s.normalTs = normalize(vec3(slope * 0.35 * uWaves.w, 1.0));
  s.normal = normalize(s.geometric + vec3(slope * 0.35 * uWaves.w, 0.0));
  s.albedo = uDeep;
  s.roughness = 0.08;
  float facing = saturate(dot(normalize(uEye - vPosition), s.normal));
  s.opacity = mix(0.95, 0.6, facing);
  gl_FragColor = vec4(Fog(Light(s, false)), s.opacity);
}`;

/* Beams of light, dust and haze: a color through three masks, faint up close and edge on. */
const EFFECT = /* glsl */ `
uniform sampler2D tColor, tMask1, tMask2, tMask3, tMask;
uniform vec4 uMaskScale12, uFresnel, uDistance; /* exponent, falloff, least, most - distance, falloff, least, most */
uniform vec3 uBoost; /* color, opacity, tinted by mask */
uniform vec2 uMaskScale3;
void main() {
  vec2 uv = vUv12.xy;
  vec4 color = texture(tColor, uv);
  float opacity = color.a * vShade.a * uBoost.y * texture(tMask1, uv * uMaskScale12.xy).r * texture(tMask2, uv * uMaskScale12.zw).r * texture(tMask3, uv * uMaskScale3).r;
  vec3 ray = vPosition - uEye;
  vec3 normal = normalize(vNormalWs) * (gl_FrontFacing ? 1.0 : -1.0);
  float edge = saturate(pow(saturate(dot(-normalize(ray), normal)), uFresnel.x) * uFresnel.y);
  float near = mix(uDistance.z, uDistance.w, saturate(length(ray) / uDistance.x));
  opacity *= mix(uFresnel.z, uFresnel.w, edge) * pow(max(near, 0.0), uDistance.y);
  vec3 tint = ToLinear(vTint.rgb) * vShade.rgb;
  color.rgb *= mix(vec3(1.0), tint, uBoost.z > 0.5 ? texture(tMask, uv).r : 1.0) * uBoost.x;
  #ifdef ADDED
    gl_FragColor = vec4(color.rgb * opacity, 1.0);
  #else
    gl_FragColor = vec4(Fog(color.rgb), opacity);
  #endif
}`;

const NOTHING = [0, 0, 0, 0];

/** Turns a material exported from the game into one three.js can draw. */
export function surfaceMaterial(source, { shared, lighting, textures, skinned = false, world = false, lightmap = false }) {
  const { shader, params } = source;
  const number = (name, otherwise) => (typeof params[name] === "number" ? params[name] : otherwise);
  const vector = (name, otherwise) => params[name] ?? otherwise;
  const layered = /environment/.test(shader);
  const glass = shader === "csgo_glass";
  const effect = shader === "csgo_effects";
  const defines = {};
  if (world) defines.WORLD = 1;
  if (lightmap) defines.LIGHTMAP = 1;
  const uniforms = { ...shared, ...lighting };
  const pending = [];
  const worn = [];
  const bind = (uniform, name, options) => {
    const holder = { value: options?.fallback ?? shared.white };
    uniforms[uniform] = holder;
    if (!name) return holder;
    // Painted ones are here already.
    pending.push((name.isTexture ? Promise.resolve(name) : textures.get(name, options)).then((texture) => {
      holder.value = texture;
      worn.push(texture);
      options?.then?.(texture);
    }));
    return holder;
  };
  const settings = new Set();
  const values = (name, list) => {
    settings.add(name);
    return (uniforms[name] = { value: list });
  };

  // Texture coordinates of up to three layers, the overlay and three details.
  const turns = Array.from({ length: 8 }, () => new THREE.Vector4(1, 0, 0, 1));
  const moves = Array.from({ length: 8 }, () => new THREE.Vector4());
  const sets = new Array(8).fill(1);
  const coordinates = (slot, set, rotation, scale, center, offset) => {
    const angle = THREE.MathUtils.degToRad(rotation);
    const [c, s] = [Math.cos(angle), Math.sin(angle)];
    turns[slot].set(c * scale[0], -s * scale[1], s * scale[0], c * scale[1]);
    moves[slot].set(center[0] + offset[0] + s * center[1] - c * center[0], center[1] + offset[1] - s * center[0] - c * center[1], 0, 0);
    sets[slot] = set;
  };
  /** Lays a slot's coordinates on top of those of the first. */
  const onFirst = (slot) => {
    const [a, b, base, move] = [turns[slot].clone(), moves[slot].clone(), turns[0], moves[0]];
    turns[slot].set(a.x * base.x + a.y * base.z, a.x * base.y + a.y * base.w, a.z * base.x + a.w * base.z, a.z * base.y + a.w * base.w);
    moves[slot].set(a.x * move.x + a.y * move.y + b.x, a.z * move.x + a.w * move.y + b.y, 0, 0);
    sets[slot] = sets[0];
  };
  const placed = (slot, name, { set = 1, center = [0.5, 0.5] } = {}) => coordinates(slot, set, number(`g_fl${name}TexCoordRotation`, 0),
    vector(`g_v${name}TexCoordScale`, [1, 1]), vector(`g_v${name}TexCoordCenter`, center), vector(`g_v${name}TexCoordOffset`, [0, 0]));
  values("uShine", new THREE.Vector2(1, 1));
  values("uUvTurn", turns);
  values("uUvMove", moves);
  values("uUvSet", sets);

  let fragment = SIMPLE;
  let doubleSided = number("F_RENDER_BACKFACES", 0) === 1;
  let cutout = number("F_ALPHA_TEST", 0) === 1;
  let blending = null;
  let decal = false;
  /** Whether some maps are laid out on the mesh's second set of coordinates. */
  let apart = false;

  if (layered) {
    fragment = LAYERED;
    const layers = shader.includes("blend") ? (number("F_ENABLE_LAYER_3", 0) ? 3 : 2) : 1;
    defines.LAYERS = layers;
    const each = (make) => [1, 2, 3].map(make);
    const four = (make) => each((i) => new THREE.Vector4(...make(i)));
    const three = (make) => each((i) => new THREE.Vector3(...make(i).slice(0, 3)));
    const two = (make) => each((i) => new THREE.Vector2(...make(i).slice(0, 2)));
    const radians = THREE.MathUtils.degToRad;
    if (number("F_DETAIL_NORMAL", 0) && source.textures.g_tNormalDetail1) defines.DETAIL = 1;
    if (number("F_SHARED_COLOR_OVERLAY", 0) && layers > 1) defines.OVERLAY = 1;
    if (layers > 1 && !number("F_USE_NEW_BLENDING", 0)) defines.OLD_BLEND = 1;
    const averages = values("uAverage", each(() => new THREE.Vector3(0.5, 0.5, 0.5))).value;
    for (let i = 1; i <= layers; i++) {
      bind(`tColor${i}`, source.textures[`g_tColor${i}`], { color: true, then: (texture) => averages[i - 1].fromArray(texture.userData.average) });
      bind(`tHeight${i}`, source.textures[`g_tHeight${i}`], { largest: 1024 });
      bind(`tNormal${i}`, source.textures[`g_tNormal${i}`], { largest: 1024 });
      if (defines.DETAIL) bind(`tDetail${i}`, source.textures[`g_tNormalDetail${i}`] ?? source.textures.g_tNormalDetail1, { largest: 1024 });
      const scale = vector(`g_vTexCoordScale${i}`, [1, 1]);
      const rotation = number(`g_flTexCoordRotation${i}`, 0);
      const set = number(`g_nUVSet${i}`, 1);
      coordinates(i - 1, set, rotation, scale, vector(`g_vTexCoordCenter${i}`, [0.5, 0.5]), vector(`g_vTexCoordOffset${i}`, [0, 0]));
      const own = number(`g_nDetailUVSet${i}`, -1);
      const detailScale = vector(`g_vDetailTexCoordScale${i}`, [1, 1]);
      coordinates(3 + i, own === -1 ? set : own, number(`g_flDetailTexCoordRotation${i}`, 0),
        own === -1 && layers > 1 ? detailScale.map((value, axis) => value * scale[axis]) : detailScale,
        vector(`g_vDetailTexCoordCenter${i}`, [0.5, 0.5]), vector(`g_vDetailTexCoordOffset${i}`, [0, 0]));
    }
    if (defines.OVERLAY) {
      bind("tOverlay", source.textures.g_tSharedColorOverlay, { color: true, largest: 1024 });
      coordinates(3, number("g_nColorOverlayUVSet", 2), number("g_flOverlayTexCoordRotation", 0), vector("g_vOverlayTexCoordScale", [1, 1]),
        vector("g_vOverlayTexCoordCenter", [0.5, 0.5]), vector("g_vOverlayTexCoordOffset", [0, 0]));
    }
    const effect = (i) => i > 1 && number(`F_BLEND_EFFECTS_${i}`, 0) === 1;
    values("uLayerUv", each((i) => number(`g_nUVSet${i}`, 1)));
    values("uDetailUv", each((i) => (number(`g_nDetailUVSet${i}`, -1) === -1 ? number(`g_nUVSet${i}`, 1) : number(`g_nDetailUVSet${i}`, 1))));
    values("uShadeMode", each((i) => number(`g_nVertexColorMode${i}`, 0)));
    values("uCorrect", each((i) => number(`g_nColorCorrectionMode${i}`, 0)));
    values("uTuneA", four((i) => [number(`g_fTextureNormalContrast${i}`, 1), radians(number(`g_flTexCoordRotation${i}`, 0)), number(`g_fTextureRoughnessContrast${i}`, 1), number(`g_fTextureRoughnessBrightness${i}`, 1)]));
    values("uTuneB", four((i) => [number(`g_fTintMaskContrast${i}`, 1), number(`g_fTintMaskBrightness${i}`, 1), number(`g_flHeightMapScale${i}`, 1), number(`g_flHeightMapZeroPoint${i}`, 0.5)]));
    values("uTuneC", four((i) => [number(`g_bMetalness${i}`, 1), number(`g_bModelTint${i}`, 1), number(`g_fDetailTextureNormalContrast${i}`, 1), radians(number(`g_flDetailTexCoordRotation${i}`, 0))]));
    values("uAdjust", three((i) => [number(`g_fTextureColorContrast${i}`, 1), number(`g_fTextureColorSaturation${i}`, 1), number(`g_fTextureColorBrightness${i}`, 1)]));
    values("uLayerTint", three((i) => vector(`g_vTextureColorTint${i}`, [1, 1, 1])));
    values("uOcclusionLevels", three((i) => vector(`g_vAmbientOcclusionLevels${i}`, [0, 0.5, 1])));
    values("uLayerScale", two((i) => vector(`g_vTexCoordScale${i}`, [1, 1])));
    values("uDetailScale", two((i) => vector(`g_vDetailTexCoordScale${i}`, [1, 1]).map((value, axis) => value * (number(`g_nDetailUVSet${i}`, -1) === -1 ? vector(`g_vTexCoordScale${i}`, [1, 1])[axis] : 1))));
    values("uBlend", four((i) => [number(`g_flBlendSoftness${i}`, 0.01), number(`g_flUnderlyingHeightMapInfluence${i}`, 1), number(`g_flMaskWithHeight${i}`, 0), number(`F_BLEND_BY_FACING_DIRECTION_${i}`, 0)]));
    values("uCombineA", four((i) => [number(`g_flColorOverlay${i}`, 0), number(`g_flColorReplace${i}`, 1), number(`g_flNormalCombine${i}`, 0), number(`g_flNormalReplace${i}`, 1)]));
    values("uCombineB", four((i) => [number(`g_flRoughnessCombine${i}`, 0), number(`g_flRoughnessReplace${i}`, 1), number(`g_flAOCombine${i}`, 0), number(`g_flAOReplace${i}`, 1)]));
    values("uCombineC", two((i) => [number(`g_flMetalnessCombine${i}`, 0), number(`g_flMetalnessReplace${i}`, 1)]));
    values("uBorderA", four((i) => (effect(i) ? [number(`g_flBorderSpread${i}`, 0.1), number(`g_flBorderSoftness${i}`, 0.1), number(`g_flBorderOffset${i}`, 0), number(`g_fBorderRoughness${i}`, 0.5)] : NOTHING)));
    values("uBorderTint", three((i) => vector(`g_vBorderTint${i}`, [1, 1, 1]).map(toLinear)));
    values("uBorderAmount", two((i) => vector(`g_vBorderLayerAmount${i}`, [1, 0])));
    values("uBorderMode", each((i) => [number(`F_BORDER_BLEND_MODE_${i}`, 0), number(`g_bBorderTintMask${i}`, 0), number(`F_BORDER_ROUGHNESS_${i}`, 0)]).flat());
    values("uBevelA", four((i) => (effect(i) ? [number(`g_flBevelSpread${i}`, 0.1), number(`g_flBevelSoftness${i}`, 0.1), number(`g_flBevelOffset${i}`, 0), number(`g_flBevelStrength${i}`, 0)] : NOTHING)));
    values("uBevelB", three((i) => [number(`g_flBevelCurve${i}`, 0), ...vector(`g_vBevelLayerAmount${i}`, [1, 1]).slice(0, 2)]));
    values("uFacingA", four((i) => [...vector(`g_vFacingDirection${i}`, [0, 0, 1]).slice(0, 3), number(`g_flFacingDirectionMaskSpread${i}`, 0.5)]));
    values("uFacingB", two((i) => [number(`g_vFacingDirectionMaskNormalMapStrength${i}`, 1), number(`g_vFacingDirectionMaskSoftness${i}`, 0.1)]));
    values("uRangeSoftness", number("g_flBlendSoftnessDistanceModifierStrength", 1));
    values("uOverlayStrength", new THREE.Vector3(...vector("g_vColorOverlayLayerStrengths", [1, 1, 1]).slice(0, 3)));
    values("uOverlayMask", new THREE.Vector3(...vector("g_vColorOverlayTintMaskStrengths", [0, 0, 0]).slice(0, 3)));
    values("uOverlayContrast", new THREE.Vector2(number("g_flOverlayDarknessContrast", 1), number("g_flOverlayBrightnessContrast", 1)));
    values("uOverlayScale", new THREE.Vector2(...vector("g_vOverlayTexCoordScale", [1, 1]).slice(0, 2)));
    values("uOverlayUv", number("g_nColorOverlayUVSet", 2));
    values("uCut", number("g_flAlphaTestReference1", number("g_flAlphaTestReference", 0.5)));
  } else if (glass) {
    fragment = GLASS;
    bind("tColor", source.textures.g_tGlassDust, { color: true });
    bind("tNormal", source.textures.g_tNormal, { fallback: shared.flat });
    bind("tMask", source.textures.g_tGlassTintColor, { color: true });
    values("uRemap", new THREE.Vector2(...vector("g_flTranslucencyRemap", [0, 1]).slice(0, 2)));
    blending = THREE.CustomBlending;
    doubleSided = true;
  } else if (shader === "csgo_simple_liquid") {
    fragment = LIQUID;
    defines.LIQUID = 1;
    bind("tColor", source.textures.g_tColorA, { color: true });
    bind("tNormal", source.textures.g_tNormalA, { fallback: shared.flat });
    bind("tMask", source.textures.g_tLiquidMask);
    values("uLiquid", new THREE.Vector3(...vector("g_vLiquidColor", [1, 1, 1]).slice(0, 3).map(toLinear)));
    // Two straight lines, which meet when it is half full.
    const height = number("g_flLiquidLevelHeight", 0.5) * 2;
    values("uLevels", new THREE.Vector3(...["Upwards", "Sidewards", "Downwards"].map((way) => {
      const [low, middle, high] = vector(`g_vLiquidLevel${way}MinMidMax`, [-1, 0, 1]);
      return height < 1 ? low + (middle - low) * height : middle + (high - middle) * (height - 1);
    })));
    values("uClear", new THREE.Vector4(1, 1, number("g_flNormalStrength", 1), 0.12));
  } else if (shader === "csgo_water_fancy") {
    fragment = WATER;
    bind("tNormal", source.textures.g_tWavesNormalHeight, { fallback: shared.flat });
    values("uDeep", new THREE.Vector3(...vector("g_vWaterFogColor", [0.4, 0.5, 0.5]).slice(0, 3).map((value) => toLinear(value) * 0.6)));
    const waves = vector("g_vWaveScale", [15, 15]).slice(0, 2);
    // Laid out by where it is, the longest waves half a scale of 30 inches.
    coordinates(0, 0, 0, waves.map((scale) => 64 / (15 * scale)), [0, 0], [0, 0]);
    values("uWaves", new THREE.Vector4(...waves, number("g_flWavesSpeed", 0.5), number("g_flWavesNormalStrength", 1)));
    blending = THREE.NormalBlending;
  } else if (effect) {
    fragment = EFFECT;
    bind("tColor", source.textures.g_tColor, { color: true });
    for (const i of [1, 2, 3]) bind(`tMask${i}`, source.textures[`g_tMask${i}`]);
    bind("tMask", source.textures.g_tTintMask);
    const scales = [1, 2, 3].map((i) => vector(`g_vMask${i}Scale`, [1, 1]).slice(0, 2));
    values("uMaskScale12", new THREE.Vector4(...scales[0], ...scales[1]));
    values("uMaskScale3", new THREE.Vector2(...scales[2]));
    values("uFresnel", new THREE.Vector4(number("g_flFresnelExponent", 0.001), number("g_flFresnelFalloff", 1), number("g_flFresnelMin", 0), number("g_flFresnelMax", 1)));
    values("uDistance", new THREE.Vector4(Math.max(number("g_flFadeDistance", 1), 1), number("g_flFadeFalloff", 1), number("g_flFadeMin", 0), number("g_flFadeMax", 1)));
    values("uBoost", new THREE.Vector3(number("g_flColorBoost", 1), number("g_flOpacityScale", 1), number("F_TINT_MASK", 0)));
    placed(0, "");
    blending = THREE.NormalBlending;
    if (number("F_ADDITIVE_BLEND", 0)) {
      defines.ADDED = 1;
      blending = THREE.CustomBlending;
    }
  } else if (shader === "csgo_weapon_sticker") {
    fragment = STICKER;
    const own = (name, otherwise) => number(`${name}Sticker0`, otherwise);
    const map = (name) => source.textures[`g_t${name}Sticker0`];
    bind("tColor", source.textures.g_tSticker0, { color: true });
    bind("tNormal", map("NormalRoughness"), { fallback: shared.flat });
    bind("tScratches", source.textures.g_tStickerScratches);
    bind("tEffect", map("SfxMask"));
    bind("tSpectrum", map("HoloSpectrum"), { color: true });
    bind("tGlitter", map("GlitterNormal"), { fallback: shared.flat });
    values("uKind", new THREE.Vector4(own("g_bAutomaticPBRColorFitting", 1), own("g_bMetallic", 0), own("g_bLegacyTintMultiply", 0), own("g_bPaperBacking", 0)));
    values("uEffects", new THREE.Vector4(own("g_bHolographic", 0), own("g_bGlitter", 0), own("g_bFoilUsingGlitterMask", 0), own("g_bSelfIllum", 0)));
    values("uStickerTint", new THREE.Vector4(...vector("g_vColorTintSticker0", [1, 1, 1]).slice(0, 3).map(toLinear), own("g_flTintSaturate", 1)));
    values("uBoosts", new THREE.Vector4(own("g_flColorBoost", 1), own("g_flSfxColorBoost", 1), own("g_flGlitterScale", 1), own("g_bClampSpectrumV", 1) ? 0 : 1));
    values("uWear", new THREE.Vector4(number("g_flSticker0Wear", 0), ...vector("g_vWearBiasSticker0", [1, 1]).slice(0, 2), own("g_fWearScratches", 1)));
    turns[0].fromArray(source.turn);
    moves[0].fromArray(source.move);
    blending = THREE.NormalBlending;
    decal = true;
  } else {
    const { textures: maps } = source;
    const average = new THREE.Vector3(0.5, 0.5, 0.5);
    const pick = new THREE.Vector4(0, 1, 0, 0);
    const rough = new THREE.Vector4(number("g_fTextureRoughnessContrast", 1), number("g_fTextureRoughnessBrightness", 1), -1, shader === "csgo_weapon" ? 1 : 0);
    const mode = shader === "csgo_static_overlay" || shader === "csgo_unlitgeneric" ? number("F_BLEND_MODE", 0) : 0;
    const older = /lightmappedgeneric|vertexlitgeneric/.test(shader);
    decal = shader === "csgo_static_overlay" || number("F_OVERLAY", 0) === 1;
    if (mode === 2) cutout = true;
    const see = mode === 1 || number("F_TRANSLUCENT", 0) === 1;
    bind("tColor", maps.g_tColor, { color: true, then: (texture) => average.fromArray(texture.userData.average) });
    const bumps = maps.g_tNormal ?? maps.g_tLayer1NormalRoughness;
    bind("tNormal", bumps, {
      fallback: shared.flat,
      // Two channel normal maps leave roughness to a plain setting.
      then: (texture) => texture.userData.twoChannel && (rough.z = vector("TextureRoughness", [0.8])[0]),
    });
    bind("tMetal", maps.g_tMetalness, { fallback: shared.black, then: (texture) => texture.userData.single && pick.set(1, 0, 0, 0) });
    bind("tOcclusion", maps.g_tAmbientOcclusion ?? maps.g_tLayer1AmbientOcclusion);
    bind("tMask", maps.g_tTintMask);
    bind("tGlow", maps.g_tSelfIllumMask);
    const adjusted = ["Contrast", "Saturation", "Brightness"].map((name) => number(`g_fTextureColor${name}`, 1));
    const tint = vector("g_vTextureColorCorrectionTint", [1, 1, 1]);
    values("uCorrection", new THREE.Vector3(...adjusted));
    values("uAverageColor", average);
    values("uCorrectionTint", new THREE.Vector3(...tint.slice(0, 3)));
    const alphaMetal = shader === "csgo_complex" && number("F_METALNESS_TEXTURE", 0) === 1 && !cutout && !see;
    values("uFlags", new THREE.Vector4(adjusted.some((value) => value !== 1) || tint.slice(0, 3).some((value) => value !== 1) ? 1 : 0,
      number("F_TINT_MASK", 0), number("F_PAINT_VERTEX_COLORS", shader === "csgo_lightmappedgeneric" ? 1 : 0), alphaMetal ? 1 : 0));
    values("uRough", rough);
    const [low, high] = vector("g_vMetalnessRemapRange", [0, 1]);
    const fixed = maps.g_tMetalness || alphaMetal ? -1 : number("g_flMetalness", 0);
    values("uMetal", new THREE.Vector4(fixed, low, high, shader === "csgo_weapon" ? 0.02 : 0.04));
    values("uMetalPick", pick);
    const glow = vector("g_vSelfIllumTint", [1, 1, 1]);
    const lit = maps.g_tSelfIllumMask && (number("F_SELF_ILLUM", 0) || shader === "csgo_static_overlay");
    values("uGlow", new THREE.Vector4(...glow.slice(0, 3).map(toLinear), lit ? number("g_flSelfIllumScale", 1) * 2 ** number("g_flSelfIllumBrightness", 0) : 0));
    values("uGlowAlbedo", number("g_flSelfIllumAlbedoFactor", 1));
    values("uNormalStrength", number("F_SCALE_NORMAL_MAP", 0) ? number("g_flNormalMapScaleFactor", 1) : number("g_flBumpStrength", number("g_fTextureNormalContrast", 1)));
    values("uCut", number("g_flAlphaTestReference", 0.5));
    values("uOpacity", number("g_flOpacityScale", 1));
    values("uCloth", number("F_CLOTH_SHADING", 0));
    values("uSheen", number("g_flSheenScale", 0.667));
    // Two roughnesses, along and across the threads; their middle does here.
    if (number("F_ANISOTROPIC_GLOSS", 0) && maps.g_tAnisoGloss) {
      defines.WOVEN = 1;
      bind("tGloss", maps.g_tAnisoGloss);
    }
    values("uThrough", number("F_TRANSMISSIVE_BACKFACE_NDOTL", 0) || shader === "csgo_foliage" ? 0.5 : 0);
    placed(0, "");
    turns[1].copy(turns[0]);
    moves[1].copy(moves[0]);
    if (shader === "csgo_vertexlitgeneric") placed(1, "Normal");
    // Which maps are laid out on the mesh's second set of coordinates.
    sets[6] = 2;
    apart = Boolean(number("F_SECONDARY_UV", 0) || number("F_FORCE_UV2", 0) || number("F_DECAL_TEXTURE", 0));
    const all = number("F_FORCE_UV2", 0);
    values("uSecondUv", new THREE.Vector3(apart && number("g_bUseSecondaryUvForAmbientOcclusion", 1), all || (apart && number("g_bUseSecondaryUvForTintMask", 0)), all || (apart && number("g_bUseSecondaryUvForSelfIllum", 0))));
    values("uOcclusionScale", number("g_flAmbientOcclusionScale", 0));
    if (older) values("uShine", new THREE.Vector2(number("F_SPECULAR_DIRECT", 0), number("F_SPECULAR_INDIRECT", 0)));
    values("uFade", older && decal && see && !cutout ? number("g_flAlphaTestReference", 0.01) : 0);
    values("uFirstTint", new THREE.Vector3(...vector("g_vLayer1Tint", [1, 1, 1]).slice(0, 3).map(toLinear)));
    if (number("F_DECAL_TEXTURE", 0) && maps.g_tDecal) {
      defines.DECAL = number("F_DECAL_BLEND_MODE", 0);
      bind("tDecal", maps.g_tDecal, { color: true });
    }
    if (number("F_DETAIL_TEXTURE", 0) === 1 && maps.g_tDetail) {
      defines.DETAILED = defines.DETAIL_MASK = 1;
      bind("tDetail", maps.g_tDetail);
      bind("tDetailMask", maps.g_tDetailMask);
      values("uDetailTint", new THREE.Vector4(1, 1, 1, number("g_flDetailBlendFactor", 1)));
      values("uDetailFull", number("g_flDetailBlendToFull", 0));
      placed(5, "Detail", { center: [0, 0] });
      if (apart && number("g_bUseSecondaryUvForDetailTexture", 1)) sets[5] = 2;
      else onFirst(5);
    } else if (number("F_DETAILTEXTURE", 0) && maps.g_tLayer1Detail) {
      defines.DETAILED = 1;
      bind("tDetail", maps.g_tLayer1Detail);
      values("uDetailTint", new THREE.Vector4(...vector("g_vLayer1DetailTintAndBlend", [1, 1, 1, 1])));
    }
    if (shader === "csgo_lightmappedgeneric") {
      const moved = number("F_TEXTURETRANSFORMS", 0);
      if (moved) placed(0, "Layer1");
      const names = ["Layer1", "Layer1Normal", "Layer2", "Layer2Normal", "BlendModulate"];
      for (const slot of [1, 2, 3, 4]) {
        coordinates(slot, 1, 0, [1, 1], [0, 0], [0, 0]);
        if (moved) placed(slot, names[slot]);
        onFirst(slot);
      }
      if (defines.DETAILED) {
        coordinates(5, 1, 0, vector("g_vLayer1DetailScale", [4, 4]), [0, 0], [0, 0]);
        onFirst(5);
      }
    }
    if (world && number("F_LAYERS", 0) && maps.g_tLayer2Color) {
      defines.SECOND_LAYER = 1;
      bind("tLayerColor", maps.g_tLayer2Color, { color: true });
      bind("tLayerNormal", maps.g_tLayer2NormalRoughness, { fallback: shared.flat });
      bind("tLayerOcclusion", maps.g_tLayer2AmbientOcclusion);
      values("uLayerColor", new THREE.Vector3(...vector("g_vLayer2Tint", [1, 1, 1]).slice(0, 3).map(toLinear)));
      if (number("F_FANCY_BLENDING", 0) && maps.g_tBlendModulation) {
        defines.MODULATED = number("F_FANCY_BLENDING", 0);
        bind("tModulation", maps.g_tBlendModulation);
        values("uSoftness", number("g_flBlendSoftness", 0.5));
        values("uEdge", new THREE.Vector4(number("g_flLayerBorderStrength", 0.5), number("g_flLayerBorderOffset", 0), number("g_flLayerBorderSoftness", 0.5), 0));
        values("uEdgeTint", new THREE.Vector3(...vector("g_vLayerBorderTint", [1, 1, 1]).slice(0, 3).map(toLinear)));
        values("uRounding", new THREE.Vector3(number("g_flBevelBlendWidth", 4), number("g_flBevelBlendSharpness", 2), defines.MODULATED > 1 ? number("g_flBevelBlendStrength", 0) : 0));
      }
    }
    if (/unlit/.test(shader) || (shader === "csgo_static_overlay" && !number("F_LIT", 0))) defines.UNLIT = 1;
    if (shader === "csgo_black_unlit") uniforms.tColor.value = shared.black;
    if (shader === "csgo_foliage") doubleSided = true;
    if (number("F_TEXTURE_ANIMATION", 0)) {
      defines.ANIMATED = 1;
      values("uCells", new THREE.Vector4(...vector("g_vAnimationGrid", [1, 1]).slice(0, 2), number("g_nNumAnimationCells", 1), number("g_flAnimationTimePerFrame", 0.05) || 1));
    }
    if (number("F_TWOTEXTURE", 0) && maps.g_tColor2) {
      defines.TWICE = 1;
      bind("tSecond", maps.g_tColor2, { color: true });
      coordinates(2, 1, number("g_flTex2CoordRotation", 0), vector("g_vTex2CoordScale", [1, 1]), vector("g_vTex2CoordCenter", [0.5, 0.5]), vector("g_vTex2CoordOffset", [0, 0]));
    }
    if (mode === 3 || mode === 5 || mode === 6) {
      defines.MIXED = mode;
      blending = THREE.CustomBlending;
    } else if (mode === 4 || number("F_ADDITIVE_BLEND", 0)) {
      defines.BLENDED = defines.ADDED = 1;
      blending = THREE.CustomBlending;
    } else if (see) {
      defines.BLENDED = 1;
      blending = THREE.NormalBlending;
    }
  }
  if (cutout) defines.ALPHA_TEST = 1;

  const { shaders: [vertexShader, fragmentShader], fill } = pack(settings, uniforms, VERTEX, LAYER_HELPERS + LIGHTING + (layered ? LAYER_BLENDING : "") + fragment);
  const material = new THREE.ShaderMaterial({
    name: source.name, defines, uniforms, vertexShader, fragmentShader,
    side: doubleSided ? THREE.DoubleSide : THREE.FrontSide, toneMapped: false,
  });
  if (cutout) material.alphaToCoverage = true;
  if (blending !== null) Object.assign(material, { transparent: true, depthWrite: false, blending });
  if (glass) Object.assign(material, { blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor });
  if (defines.MIXED) {
    const left = { 3: THREE.SrcColorFactor, 5: THREE.SrcColorFactor, 6: shader === "csgo_unlitgeneric" ? THREE.OneFactor : THREE.OneMinusSrcAlphaFactor };
    Object.assign(material, { blendSrc: defines.MIXED === 5 ? THREE.ZeroFactor : THREE.DstColorFactor, blendDst: left[defines.MIXED] });
  }
  if (defines.ADDED) Object.assign(material, { blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor });
  if (decal) Object.assign(material, { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
  // How often each set of coordinates repeats the textures, at the least.
  const least = ({ x, y, z, w }) => {
    const [sum, area] = [x * x + y * y + z * z + w * w, x * w - y * z];
    return Math.sqrt(Math.max(0, (sum - Math.sqrt(Math.max(0, sum * sum - 4 * area * area))) / 2));
  };
  const cells = defines.ANIMATED ? Math.max(...vector("g_vAnimationGrid", [1, 1]).slice(0, 2)) : 1;
  const slots = layered ? [0, 1, 2].slice(0, defines.LAYERS) : [0, ...(defines.TWICE || defines.SECOND_LAYER ? [2] : []), ...(apart ? [6] : [])];
  const scales = slots.map((slot) => ({ set: sets[slot], scale: least(turns[slot]) / cells }));
  material.userData = { decal, textures: worn, scales, ready: Promise.allSettled(pending).then(fill) };
  return material;
}

/**
 * Puts a material's own settings into one list. Each uniform is a call to the
 * graphics driver, and one surface has some fifty of them.
 */
function pack(names, uniforms, ...shaders) {
  const widths = { float: 1, int: 1, vec2: 2, vec3: 3, vec4: 4 };
  const places = new Map();
  let length = 0;
  const declared = shaders.map((shader) => shader.replace(/uniform (float|int|vec[234]) ([^;]+);/g, (line, type, list) => {
    const left = list.split(",").map((one) => one.trim()).filter((one) => {
      const [, name, count] = one.match(/^(\w+)(?:\[(\d+)\])?$/);
      if (!names.has(name)) return true;
      if (!places.has(name)) {
        places.set(name, { type, at: length, many: count !== undefined });
        length += Number(count ?? 1);
      }
      return false;
    });
    return left.length ? `uniform ${type} ${left.join(", ")};` : "";
  }));
  const read = ({ type }, index) => {
    if (type === "vec4") return `uPack[${index}]`;
    const part = `uPack[${index}].${"xyzw".slice(0, widths[type])}`;
    return type === "int" ? `int(${part})` : part;
  };
  const written = declared.map((shader) => {
    let out = "";
    let from = 0;
    for (const { 0: name, index } of shader.matchAll(/\bu[A-Z]\w*/g)) {
      const place = places.get(name);
      if (!place || index < from) continue;
      let end = index + name.length;
      let which = place.at;
      if (place.many) {
        let depth = 0;
        do depth += { "[": 1, "]": -1 }[shader[end++]] ?? 0; while (depth);
        which = `${place.at} + (${shader.slice(index + name.length + 1, end - 1)})`;
      }
      out += shader.slice(from, index) + read(place, which);
      from = end;
    }
    return `uniform vec4 uPack[${length}];\n${out}${shader.slice(from)}`;
  });
  const list = new Float32Array(length * 4);
  const own = [...places].map(([name, place]) => [uniforms[name], place]);
  for (const name of places.keys()) delete uniforms[name];
  uniforms.uPack = { value: list };
  const fill = () => {
    for (const [{ value }, { type, at }] of own) {
      const numbers = [value].flat().flatMap((one) => one?.toArray?.() ?? Number(one));
      numbers.forEach((number, index) => (list[(at + Math.floor(index / widths[type])) * 4 + (index % widths[type])] = number));
    }
  };
  fill();
  return { shaders: written, fill };
}

export const toLinear = (value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
