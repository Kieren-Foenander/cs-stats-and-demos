// How the game draws the cards its particles are made of: sprites, trails and ropes with up to five pictures on
// top of each other, played from sheets. The shaders follow ValveResourceFormat's particle_spritecard (MIT), less
// what none of the effects here ask for: refraction, outlines and shifted hues.
import { AIR, INCH } from "../surface.js";

export const SPRITE = 1, TRAIL = 2, ROPE = 0;
export const MOST_LAYERS = 5;

const SHARED = /* glsl */ `
#define saturate(x) clamp(x, 0.0, 1.0)
uniform vec3 uEye, uAhead;
`;

export const VERTEX = /* glsl */ `
precision highp sampler3D;
precision highp usampler2D;
${SHARED}
#if KIND == 2
in vec4 aCenter, aAxisU, aAxisV;
in vec2 aCrop;
uniform vec3 uHeadColor, uTailColor;
#else
in vec3 aCenter, aAxisU;
in vec4 aTurned;
#endif
#if KIND == 1
in vec3 aAxisV;
uniform vec2 uCenterOffset;
#endif
#if KIND == 0
in vec3 aCorner;
in vec2 aSegment;
uniform vec2 uRope;
uniform bool uClampV;
#else
in vec2 aSequences;
#endif
in vec4 aColor, aSheet;
in vec3 aFacing;

uniform float uDepthBias, uAnimationRate;
uniform bool uGammaColors, uSizeClampAndFade, uViewAngleFade, uAnyLayerHasSheet, uAlphaReference, uAnimateInFps, uCropFrames;
uniform vec4 uSizeBounds;
uniform vec2 uViewAngleFadeDots, uFrameZoom, uMotionSheet;
uniform vec4 uPlacing[LAYERS];
uniform float uTurning[LAYERS];
uniform highp uint uModes[LAYERS];
uniform int uEffect[LAYERS];
uniform vec2 uSheet[LAYERS];
uniform ivec2 uReferenceModes;
uniform usampler2D tSheets;

const float CONTROL_KEYS[9] = float[9](1.0, 0.2177092, 0.27271673, 0.5249507, 0.3436811, 0.47799698, 0.8085732, 0.30374956, 0.2248184);
const float LAYER_KEYS[5] = float[5](5657.411, 169.49466, 59.664104, 19.181442, 3.0533476);
const float SEQUENCE_LAYER_KEYS[5] = float[5](33.658, 63.17984, 78.20789, 146.17879, 333.92426);
const float RATE_KEYS[5] = float[5](1.347, 3.5802, 5.734, 832.234, 48.376);

out vec4 vUv;
#if LAYERS > 1
out vec4 vLayerUv[LAYERS - 1];
#endif
flat out vec4 vControls[LAYERS];
#if MOTION
out vec4 vMotionUv;
#endif
out vec2 vFrameBlend, vCardUv;
flat out vec2 vReference;
out float vWeight;
out vec4 vColor, vFogged;
out vec3 vWay, vLight;

/* ---- The air: light and fog where the card is. ---- */
uniform vec3 uSunDirection, uSunColor;
uniform vec4 uSunChannel, uGradientColor, uGradientRange, uCubeFog, uCubeFogHeight, uSkyTurn, uPlace, uProbeOrigin;
uniform vec2 uGradientHeight;
uniform samplerCube tFogSky;
uniform highp sampler3D tProbes, tProbeShadow;
uniform vec3 uProbeLow, uProbeSize, uProbeCount, uProbeAtlas, uProbeDims;
uniform bool uLit, uFog;
vec3 vPosition;
${AIR}

struct Frame { vec4 a; vec4 b; vec4 window; float blend; };
vec4 Texel(int column, int row) { return vec4(texelFetch(tSheets, ivec2(column, row), 0)) / 65535.0; }
vec4 Widen(vec4 narrow, vec4 window) {
  vec2 size = (narrow.zw - narrow.xy) / (window.zw - window.xy);
  vec2 origin = narrow.xy - window.xy * size;
  return vec4(origin, origin + size);
}
Frame FetchFrame(vec2 sheet, float sequence, float rate) {
  if (sequence >= sheet.y || sequence < 0.0) sequence = 0.0;
  int row = int(sheet.x) + 3 * int(sequence);
  vec4 header = Texel(0, row);
  float span = uAnimateInFps ? 16.0 / 65535.0 / header.y : 1.0;
  float position = span * 256.0 * aSheet.z * rate * uAnimationRate;
  float column = 2.0 * floor(position);
  if (header.z > 0.0) column = min(510.0, column);
  int at = int(mod(column, 512.0));
  vec4 timing = Texel(at, row), window = Texel(at + 1, row + 1);
  return Frame(Widen(Texel(at, row + 1), window), Widen(Texel(at, row + 2), window), window, mix(timing.x, timing.w, fract(position)));
}
vec4 PlaceInSheet(vec2 card, float blend, float zoom, vec4 placing) {
  vec2 zoomed = (card - 0.5) * zoom + 0.5;
  return vec4(mix(card, zoomed, 0.5 + 0.5 * blend) / placing.xy + placing.zw, mix(card, zoomed, 0.5 * blend) / placing.xy + placing.zw);
}
vec4 PullDirection(vec4 placed) { return (uPlacing[0].zwzw - placed) * 2.0 + uPlacing[0].xyxy; }
vec4 InTiles(Frame f, vec4 placed) { return vec4(f.a.xy + placed.xy * (f.a.zw - f.a.xy), f.b.xy + placed.zw * (f.b.zw - f.b.xy)); }

float alphaIn, radiusIn;
vec3 turnedIn;
float PerParticle(int mode, float key) {
  float random = fract(aSheet.x * key), age = aSheet.z, both = (random - 0.5) * 2.0;
  switch (mode) {
    case 1: return age + 1.0;
    case 2: return age * uAnimationRate + 1.0;
    case 3: return aSheet.y;
    case 4: return aSheet.w;
    case 5: return alphaIn;
    case 6: return radiusIn;
    case 7: return turnedIn.x;
    case 8: return turnedIn.y;
    case 9: return turnedIn.z;
    case 10: return random;
    case 11: return both;
    case 12: return age * random + 1.0;
    case 13: return age * both + sign(both);
  }
  return 1.0;
}
bool HasSheet(int layer) { return uSheet[layer].y > 0.0; }
float Key(int layer, int control) { return (uAnyLayerHasSheet ? SEQUENCE_LAYER_KEYS[layer] : LAYER_KEYS[layer]) * CONTROL_KEYS[control]; }
/* Controls: 0 scale, 1 and 2 offsets, 3 rotation, 4 zoom, 5 distortion, 6 blend. */
float Value(int layer, int control) { return PerParticle(int((uModes[layer] >> uint(control * 4)) & 15u), Key(layer, control)); }
float SheetRate(int layer) {
  float rate = uTurning[layer] * PerParticle(int((uModes[layer] >> 12u) & 15u), RATE_KEYS[layer]);
  return rate == 0.0 ? 1.0 : rate;
}
vec2 RandomOffset(int layer) {
  if (((uModes[layer] >> 28u) & 1u) == 0u) return vec2(0.0);
  return fract(aSheet.x * vec2(Key(layer, 7), Key(layer, 8)));
}
vec2 PlaceOffSheet(vec2 card, int layer) {
  vec4 placing = uPlacing[layer];
  vec2 centred = card - 0.5;
  float angle = uTurning[layer] * Value(layer, 3), s = sin(angle), c = cos(angle);
  vec2 turned = vec2(centred.x * c - centred.y * s, centred.x * s + centred.y * c);
  vec2 origin = placing.zw * vec2(Value(layer, 1), Value(layer, 2)) + 0.5;
  return turned / placing.xy / Value(layer, 0) + origin - floor(origin) + RandomOffset(layer);
}
vec4 Controls(int layer) {
  vec4 placing = uPlacing[layer];
  if (uEffect[layer] == 2) {
    if (HasSheet(layer)) return vec4(placing.z, placing.w / placing.y, 1.0 / placing.x, 1.0);
    vec2 offset = placing.zw * vec2(Value(layer, 1), Value(layer, 2)) + RandomOffset(layer);
    vec2 inverse = 1.0 / (placing.xy * Value(layer, 0));
    return vec4(offset.x, offset.y * inverse.y, inverse.x, Value(layer, 6));
  }
  if (HasSheet(layer)) return vec4(1.0, 1.0, 0.0, 0.0);
  return vec4(Value(layer, 4), Value(layer, 5) * Value(layer, 6), 0.0, 0.0);
}
float FrameZoom(int layer) { return layer == 0 ? uFrameZoom.x : layer == 1 ? uFrameZoom.y : 1.0; }

vec4 Fade(vec4 color, vec3 center, inout float radius) {
  if (uViewAngleFade) color.a *= 1.0 - smoothstep(uViewAngleFadeDots.x, uViewAngleFadeDots.y, abs(dot(normalize(aFacing), normalize(uEye - center))));
  if (!uSizeClampAndFade) return color;
  float away = length(uEye - center), start = uSizeBounds.y * away;
  if (radius > uSizeBounds.z * away) color = vec4(0.0);
  else if (radius > start) color *= 1.0 - (radius - start) / (away * (uSizeBounds.z - uSizeBounds.y));
  radius = min(max(radius, uSizeBounds.x * away), uSizeBounds.w * away);
  return color;
}

void main() {
  #if KIND == 0
    vec2 corner = aCorner.xy, card = (1.0 - corner) * 0.5, sequences = vec2(0.0);
    alphaIn = aSegment.x; radiusIn = aSegment.y; turnedIn = aTurned.xyz;
  #else
    vec2 corner = vec2(float(gl_VertexID / 2) * 2.0 - 1.0, 1.0 - float(gl_VertexID % 2) * 2.0), sequences = aSequences;
    #if KIND == 2
      vec2 card = corner * aCrop * 0.5 + 0.5;
      alphaIn = aCenter.w; radiusIn = aAxisV.w; turnedIn = vec3(0.0);
    #else
      vec2 card = vec2(corner.x + 1.0, 1.0 - corner.y) * 0.5;
      alphaIn = aColor.a; radiusIn = aTurned.w; turnedIn = aTurned.xyz;
    #endif
  #endif
  vec2 flatUv = card;
  #if KIND == 0
    if (!uAnyLayerHasSheet && uRope.y > 0.0) {
      flatUv.y = (aCorner.z + uRope.x) * uRope.y;
      if (uClampV) flatUv.y = saturate(flatUv.y);
    }
  #endif

  for (int i = 0; i < LAYERS; i++) vControls[i] = Controls(i);

  float rate = SheetRate(0);
  vec2 pull = vec2(0.0);
  vFrameBlend = vec2(-1.0);
  vUv = PlaceOffSheet(flatUv, 0).xyxy;
  if (HasSheet(0)) {
    Frame f = FetchFrame(uSheet[0], sequences.x, rate);
    vec4 placed = PlaceInSheet(card, f.blend, FrameZoom(0), uPlacing[0]);
    if (uCropFrames) {
      vec4 direction = PullDirection(placed);
      #if KIND == 1
        vec2 edge = mix(f.window.zw, f.window.xy, step(0.0, direction.xy));
      #else
        vec2 edge = mix(vec2(f.window.z, 1.0), vec2(f.window.x, 0.0), step(0.0, direction.xy));
      #endif
      pull = clamp((edge - placed.xy) / direction.xy, 0.0, 1.0);
      placed += direction * pull.xyxy;
    }
    vUv = InTiles(f, placed);
    vFrameBlend.x = f.blend;
  }
  #if LAYERS > 1
    for (int i = 1; i < LAYERS; i++) {
      vec4 uvs = PlaceOffSheet(flatUv, i).xyxy;
      if (HasSheet(i)) {
        Frame f = FetchFrame(uSheet[i], sequences.y, SheetRate(i));
        vec4 placed = PlaceInSheet(card, f.blend, FrameZoom(i), uPlacing[i]);
        placed += PullDirection(placed) * pull.xyxy;
        uvs = InTiles(f, placed);
        if (i == 1) vFrameBlend.y = f.blend;
      }
      vLayerUv[i - 1] = uvs;
    }
  #endif
  #if MOTION
    vMotionUv = vUv;
    if (uMotionSheet.y > 0.0) {
      Frame f = FetchFrame(uMotionSheet, sequences.x, rate);
      vec4 placed = PlaceInSheet(card, f.blend, FrameZoom(0), uPlacing[0]);
      placed += PullDirection(placed) * pull.xyxy;
      vMotionUv = InTiles(f, placed);
    }
  #endif

  vec4 color = aColor;
  #if KIND == 2
    bool head = corner.y < 0.0;
    color = vec4(saturate(aColor.rgb * (head ? uHeadColor : uTailColor)), head ? aColor.a : aCenter.w);
    vec3 center = aCenter.xyz + aAxisV.xyz * corner.y;
    float radius = head ? aAxisU.w : aAxisV.w;
  #elif KIND == 1
    vec3 center = aCenter;
    float radius = aTurned.w;
  #else
    vec3 center = aCenter - aAxisU * aTurned.w;
    float radius = aTurned.w;
  #endif
  if (uGammaColors) color.rgb = mix(color.rgb / 12.92, pow((color.rgb + 0.055) / 1.055, vec3(2.4)), step(0.04045, color.rgb));

  /* A trail's ends differ in width; this keeps its picture straight. */
  vWeight = 1.0;
  #if KIND != 1
    if (!uAlphaReference) vWeight = radius;
    vUv.xz *= vWeight;
    #if LAYERS > 1
      for (int i = 0; i < LAYERS - 1; i++) vLayerUv[i].xz *= vWeight;
    #endif
  #endif
  color = Fade(color, center, radius);
  vColor = color;

  vCardUv = card;
  #if KIND == 1
    vec2 cropped = corner * (1.0 - pull * 2.0);
    if (color.a < 1.0 / 255.0) radius = 0.0;
    vWay = center + (aAxisU * (cropped.x + uCenterOffset.x) + aAxisV * (cropped.y + uCenterOffset.y)) * radius;
    vCardUv = vec2(cropped.x + 1.0, 1.0 - cropped.y) * 0.5;
  #elif KIND == 2
    vWay = center + aAxisU.xyz * (corner.x * (1.0 - pull.x * 2.0) * radius);
  #else
    vWay = center + aAxisU * (radius * (1.0 - pull.x * 2.0));
  #endif
  vReference = vec2(1.0 - PerParticle(uReferenceModes.x, 238.84), PerParticle(uReferenceModes.y, 84.7456));

  vPosition = vWay;
  vLight = vec3(0.0);
  if (uLit) {
    vec3 at = ProbeCoordinates();
    vLight = 0.5 * (ProbeLight(at, vec3(0.57735027)) + ProbeLight(at, vec3(-0.57735027)));
    vLight += uSunColor * saturate(1.0 - dot(textureLod(tProbeShadow, at, 0.0), uSunChannel));
  }
  vFogged = vec4(0.0, 0.0, 0.0, 1.0);
  if (uFog) {
    vec3 through = Fog(vec3(0.0));
    vFogged = vec4(through, saturate(Fog(vec3(1.0)).g - through.g));
  }

  gl_Position = projectionMatrix * viewMatrix * vec4(vWay.yzx * ${INCH}, 1.0);
  if (uDepthBias != 0.0) {
    vec4 biased = projectionMatrix * viewMatrix * vec4((vWay + uAhead * uDepthBias).yzx * ${INCH}, 1.0);
    gl_Position.z = max(gl_Position.w * (biased.z / biased.w), -gl_Position.w);
  }
}`;

export const FRAGMENT = /* glsl */ `
${SHARED}
in vec4 vUv;
#if LAYERS > 1
in vec4 vLayerUv[LAYERS - 1];
#endif
flat in vec4 vControls[LAYERS];
#if MOTION
in vec4 vMotionUv;
uniform sampler2D tMotion;
uniform vec2 uMotionScale;
#endif
in vec2 vFrameBlend, vCardUv;
flat in vec2 vReference;
in float vWeight;
in vec4 vColor, vFogged;
in vec3 vWay, vLight;

uniform sampler2D tLayers[LAYERS];
uniform highp sampler2D tDepth;
uniform vec2 uClip, uDepthScale;
uniform int uEffect[LAYERS], uChannels[LAYERS], uBlend[LAYERS];
uniform float uAmount[LAYERS], uDistortion[LAYERS], uZoom[LAYERS];
uniform float uBlendFactor, uOverbright, uAddSelf, uDiffuse, uSelfIllum, uDesaturation, uFeatherFilter;
uniform bool uBlendFrames, uFeather, uAlphaReference, uHidden;
uniform vec2 uAlphaRemap, uEdge, uFeatherRange, uReferenceOpaque, uReferenceSoftness;

const vec3 LUMA = vec3(0.299, 0.587, 0.114);
const vec2 RAMP[15] = vec2[15](
  vec2(1.0, 0.0), vec2(0.0, 0.0), vec2(0.0, 1.0), vec2(0.0, 0.0), vec2(1.0, 0.0),
  vec2(1.0, 0.0), vec2(0.0, 0.0), vec2(0.0, 1.0), vec2(0.0, 0.0), vec2(1.0, 0.0),
  vec2(1.0, 0.0), vec2(1.0, 0.0), vec2(0.0, 0.0), vec2(0.0, 0.0), vec2(0.0, 0.0));
float Luma(vec3 c) { return dot(c, vec3(0.2125, 0.7154, 0.0721)); }
vec3 ToGamma(vec3 c) { return mix(c * 12.92, 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }

vec4 Pick(int layer, vec2 uv) {
  #if LAYERS > 1
    if (layer == 1) return texture(tLayers[1], uv);
  #endif
  #if LAYERS > 2
    if (layer == 2) return texture(tLayers[2], uv);
  #endif
  #if LAYERS > 3
    if (layer == 3) return texture(tLayers[3], uv);
  #endif
  #if LAYERS > 4
    if (layer == 4) return texture(tLayers[4], uv);
  #endif
  return texture(tLayers[0], uv);
}
vec4 Uvs(int layer) {
  vec4 uvs = vUv;
  #if LAYERS > 1
    if (layer > 0) uvs = vLayerUv[layer - 1];
  #endif
  uvs.xz /= vWeight;
  return uvs;
}
vec4 Zoomed(int layer, vec2 uv, float rate) {
  float phase = fract(rate), eased = phase / (1.0 - 0.4 * (1.0 - phase));
  vec2 centred = uv - 0.5;
  return mix(Pick(layer, centred * mix(1.0, 0.0625, eased) + 0.5), Pick(layer, centred * mix(4.0, 1.0, eased) + 0.5), eased * eased);
}
vec4 Ramp(int layer, vec4 before, int channels, vec4 controls) {
  vec2 flags = RAMP[channels];
  vec4 source = mix(mix(vec4(before.rgb * before.a, 1.0), before, flags.x), before.aaaa, flags.y);
  vec4 ramp = Pick(layer, vec2((Luma(ToGamma(source.rgb)) + controls.x) * controls.z, controls.y));
  return mix(vec4(ramp.rgb, before.a), vec4(ramp.rgb, dot(ramp.rgb, LUMA)), flags.y);
}
vec4 Mask(vec4 sum, vec4 layer, int channels, float sub) {
  switch (channels) {
    case 0: return vec4(layer.rgb, mix(sum.a, 0.0, sub));
    case 2: return vec4(mix(sum.rgb, vec3(0.0), sub), layer.a);
    case 3: return vec4(layer.rgb, sum.a * layer.a);
    case 4: return vec4(mix(sum.rgb, layer.rgb, layer.a), sum.a);
    case 5: return vec4(mix(sum.rgb, layer.rgb, dot(layer.rgb, LUMA)), sum.a);
    case 6: return vec4(layer.rgb, dot(layer.rgb, LUMA));
    case 7: return vec4(mix(sum.rgb, vec3(0.0), sub), dot(layer.rgb, LUMA));
    case 8: return vec4(sum.rgb, sum.a * dot(layer.rgb, LUMA));
    case 9: return vec4(layer.r, mix(vec3(layer.r, layer.r, sum.a), vec3(0.0), sub));
    case 10: return vec4(mix(layer.g, 0.0, sub), layer.g, mix(vec2(layer.g, sum.a), vec2(0.0), sub));
    case 11: return vec4(mix(vec2(layer.b), vec2(0.0), sub), layer.b, mix(sum.a, 0.0, sub));
    case 12: return vec4(layer.r, mix(vec2(layer.r), vec2(0.0), sub), layer.r);
    case 13: return vec4(mix(layer.g, 0.0, sub), layer.g, mix(layer.g, 0.0, sub), layer.g);
    case 14: return vec4(mix(vec2(layer.b), vec2(0.0), sub), layer.b, layer.b);
  }
  return layer;
}
vec4 Join(vec4 sum, vec4 layer, int how) {
  switch (how) {
    case 1: return sum * layer * 2.0;
    case 2: return layer;
    case 3: return sum + layer;
    case 4: return sum - layer;
    case 5: return (sum + layer) * 0.5;
    case 6: return vec4(sum.rgb * Luma(layer.rgb), layer.a);
  }
  return sum * layer;
}
vec4 Composite() {
  vec4 sum = vec4(1.0), flow = vec4(0.0);
  #if MOTION
    if (uBlendFrames) flow = (vec4(texture(tMotion, vMotionUv.xy).yw, texture(tMotion, vMotionUv.zw).yw) * 2.0 - 1.0) * uMotionScale.xyxy;
  #endif
  vec2 uvBefore = Uvs(0).xy;
  int before = 0;
  for (int i = 0; i < LAYERS; i++) {
    vec4 uvs = Uvs(i);
    float blend = i == 0 ? vFrameBlend.x : i == 1 ? vFrameBlend.y : -1.0;
    if (blend > -1.0) uvs += vec4(-flow.xy * blend, flow.zw * (1.0 - blend));
    blend = max(blend, 0.0);
    vec4 layer = Pick(i, uvs.xy);
    if (uBlendFrames && i < 2 && blend > 0.0) layer = mix(layer, Pick(i, uvs.zw), blend);
    vec4 controls = vControls[i];
    int effect = uEffect[i];
    bool distorts = effect >= 3;
    if (effect == 1 || effect == 4) layer = Zoomed(i, uvs.xy, uZoom[i] * controls.x);
    if (distorts) {
      vec2 offset = (ToGamma(layer.rgb).xy - 0.5) * 2.0;
      layer = Pick(before, uvBefore - offset * (uDistortion[i] * controls.y * 0.125 * layer.a));
    }
    uvBefore = uvs.xy;
    before = i;
    float weight = distorts ? 1.0 : controls.y;
    if (effect == 2) {
      layer = Ramp(i, i == 0 ? layer : sum, uChannels[i], controls);
      weight = controls.w;
    }
    sum = max(mix(sum, Join(sum, Mask(sum, layer, uChannels[i], float(uBlend[i] == 4)), uBlend[i]), uAmount[i] * weight), vec4(0.0));
  }
  return sum;
}
float Across(float far, float width) { return width > 0.0 ? saturate(far / width) : float(far > 0.0); }
/* How far along the look the picture behind is, in the game's units. */
float Behind() {
  float depth = texelFetch(tDepth, ivec2(gl_FragCoord.xy * uDepthScale), 0).r * 2.0 - 1.0;
  return 2.0 * uClip.x * uClip.y / (uClip.y + uClip.x - depth * (uClip.y - uClip.x)) / ${INCH};
}

void main() {
  vec4 sum = Composite();
  vec3 color = vColor.rgb * sum.rgb;
  float alpha = sum.a;
  if (!uAlphaReference && uEdge.x < uEdge.y) alpha = smoothstep(uEdge.x, uEdge.y, alpha);
  color = mix(color, vec3(Luma(color)), uDesaturation);
  alpha = alpha * uAlphaRemap.x + uAlphaRemap.y;
  if (uBlendFrames) alpha = saturate(alpha);
  if (uAlphaReference) {
    float band = min(Across(alpha - vReference.x, uReferenceSoftness.y), Across(vReference.x + vReference.y - alpha, uReferenceSoftness.x));
    alpha = max(uReferenceOpaque.x, alpha) * band * max(uReferenceOpaque.y, vColor.a);
  } else alpha *= vColor.a;
  if (uFeather || uHidden) {
    vec3 ray = vWay - uEye;
    float here = dot(ray, uAhead), gap = Behind() - here;
    if (uHidden && gap < 0.0) discard;
    if (uFeather) {
      float spread = 1.0 - alpha, half_ = 1.0;
      if (!uBlendFrames) {
        spread += length(vCardUv * 2.0 - 1.0);
        half_ = 0.5;
      }
      float past = abs(gap) * length(ray) / max(here, 0.01) - spread * uFeatherRange.y * uFeatherFilter * half_ - uFeatherRange.x, range = uFeatherRange.y - uFeatherRange.x;
      alpha *= range != 0.0 ? saturate(past / range) : float(past > 0.0);
    }
  }
  vec3 shaded = uOverbright * uAddSelf * (color * uSelfIllum + color * vLight * uDiffuse);
  shaded = shaded * vFogged.a + vFogged.rgb * uBlendFactor;
  gl_FragColor = vec4(shaded * mix(alpha, 1.0, saturate(-uBlendFactor)), alpha * abs(uBlendFactor));
}`;
