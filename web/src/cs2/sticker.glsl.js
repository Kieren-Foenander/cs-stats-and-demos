// Stickers: paper, metal, foil, glitter and holograms, and how they wear off.
// The maths follows the MIT licensed renderer of ValveResourceFormat.
export const STICKER = /* glsl */ `
uniform sampler2D tColor, tNormal, tScratches, tEffect, tSpectrum, tGlitter;
uniform vec4 uKind;      /* fit color, metal, tint multiplies, paper behind */
uniform vec4 uEffects;   /* hologram, glitter, foil, glow */
uniform vec4 uStickerTint; /* color, saturation */
uniform vec4 uBoosts;    /* color, effects, glitter scale, repeat the spectrum */
uniform vec4 uWear;      /* worn, bias, scratches */

const vec3 PLAIN = vec3(0.045, 0.737, 0.85), METAL = vec3(0.45, 0.737, 0.92), DARK_METAL = vec3(0.1, 0.737, 0.92), HOLOGRAM = vec3(0.05, 0.6215, 0.85);

/* Brings a color into the range real materials have: least, curve, most. */
vec3 Fit(vec3 color, vec3 hued, vec3 levels, float least, float boost, float lift) {
  vec3 hue = normalize(max(vec3(0.0003), hued)) * 1.06;
  float luma = GetLuma(saturate(color * boost));
  vec3 dark = hue * least * 1.732 / length(hue) / GetLuma(hue);
  vec3 fitted = max(dark, hue * mix(levels.x, levels.z, saturate(pow(Max3(color) * boost, levels.y))));
  vec3 boosted = mix(fitted, min(levels.zzz, fitted + luma * lift), max(0.0, boost - 1.0) / 63.0);
  return mix(vec3(least), boosted, sqrt(smoothstep(0.0003, least, luma)));
}

vec3 FitMaterial(vec3 color, vec3 hued, float metal) {
  float luma = GetLuma(saturate(color * uBoosts.x));
  vec3 metallic = mix(METAL, DARK_METAL, 1.0 - smoothstep(0.0156, 0.55, luma));
  return Fit(color, hued, mix(PLAIN, metallic, metal), mix(PLAIN.x, DARK_METAL.x, metal), uBoosts.x, 1.0);
}

vec3 StickerColor(vec3 color, float metal) {
  float grey = 1.0 - uStickerTint.a;
  if (uKind.x > 0.5) {
    vec3 tint = mix(vec3(1.0), uStickerTint.rgb, metal);
    if (uKind.z > 0.5) {
      vec3 tinted = saturate(mix(color, vec3(GetLuma(color)), grey * metal) * tint);
      return FitMaterial(tinted, tinted, metal);
    }
    return FitMaterial(color, mix(tint * color, tint, grey * metal), metal);
  }
  if (uKind.y < 0.5) return color;
  return mix(color, vec3(GetLuma(color)), grey) * uStickerTint.rgb * (uKind.z > 0.5 ? uBoosts.x : 1.0);
}

vec3 Flake(vec4 texel) { return DecodeNormal(texel.rg) * vec3(1.0, -1.0, 1.0); }

vec3 Sparkle(vec3 flake, Surface s, vec3 view) {
  vec3 facing = normalize(s.tangent * flake.x + s.bitangent * flake.y + s.geometric * flake.z);
  vec3 wave = sin(reflect(view, facing) * 12.0);
  vec3 peaks = max(vec3(0.0), wave - 0.99) * 100.0;
  return vec3(pow(GetLuma(saturate(-wave)), 4.0) + GetLuma(saturate(0.15 - wave)) * 0.25) + (peaks + pow(peaks.yzx, vec3(4.0))) * 3.0;
}

void main() {
  vec2 uv = vUv12.xy;
  if (uv != clamp(uv, 0.0, 1.0)) discard;
  Surface s;
  Frame(s);
  /* The gun's own directions follow its paint, not the sticker. */
  vec3 dx = dFdx(vPosition), dy = dFdy(vPosition);
  vec2 du = dFdx(uv), dv = dFdy(uv);
  s.tangent = normalize(dx * dv.y - dy * du.y) * sign(du.x * dv.y - du.y * dv.x);
  s.bitangent = normalize(dy * du.x - dx * dv.x) * sign(du.x * dv.y - du.y * dv.x);
  vec3 view = normalize(uEye - vPosition);

  vec4 sticker = texture(tColor, uv, -1.0);
  vec4 bump = texture(tNormal, uv, -1.0);
  s.opacity = saturate(sticker.a * 12.75);
  if (s.opacity <= 0.0) discard;
  vec4 effect = texture(tEffect, uv, -1.0);
  float glitter = 1.0 - effect.a;
  vec3 normalTs = DecodeNormal(bump.rg);
  vec3 sparkle = vec3(0.0);
  s.metal = uKind.y;
  if (uEffects.y > 0.5 && glitter > 0.0) {
    float scale = 2.5 * uBoosts.z;
    vec4 first = texture(tGlitter, uv * scale), other = textureLod(tGlitter, (uv + 0.5) * scale, 0.0);
    vec3 flake = Flake(first), beside = Flake(other);
    flake *= flake.z;
    vec2 step = max(dFdx(uv), dFdy(uv)) * scale;
    normalTs.xy += (flake.xy + beside.xy * other.a) * 0.04 * glitter * saturate(1.0 - min(step.x, step.y) * 40.0);
    vec3 color = uKind.x > 0.5 ? Fit(sticker.rgb, sticker.rgb, PLAIN, PLAIN.x, 1.0, 1.0) : sticker.rgb;
    sparkle = max(Sparkle(flake, s, view) * first.a, Sparkle(beside, s, view) * other.a) * color * uBoosts.y * glitter;
    s.metal = max(s.metal, glitter * 0.5);
  }
  if (uEffects.z > 0.5) s.metal = max(s.metal, glitter);
  s.albedo = StickerColor(sticker.rgb, s.metal);
  s.roughness = bump.b;
  if (uEffects.w > 0.5) s.emission = s.albedo * bump.a * 2.0;
  if (uEffects.x > 0.5 && effect.r > 0.0) {
    vec2 at = vec2(effect.g + dot(view, s.geometric) + dot(view, uSunDirection), effect.b);
    if (uBoosts.w < 0.5) at.y = clamp(at.y, 0.5 / float(textureSize(tSpectrum, 0).y), 1.0 - 0.5 / float(textureSize(tSpectrum, 0).y));
    vec3 spectrum = texture(tSpectrum, at, -1.0).rgb;
    s.albedo = mix(s.albedo, Fit(spectrum, spectrum, HOLOGRAM, HOLOGRAM.x, uBoosts.y, uBoosts.y), effect.r);
    s.metal *= 1.0 - effect.r;
  }

  float worn = uWear.x;
  if (worn > 0.0) {
    float scratches = 1.0 - min(uWear.w, texture(tScratches, uv, -1.0).r);
    scratches = mix(scratches, scratches * 0.5, worn);
    float eroded = saturate(worn - pow(saturate((sticker.a - 0.0784) * 1.0851), uWear.y * uWear.y));
    float bias = 0.5;
    if (uKind.w > 0.5) {
      float bare = saturate(eroded * 2.0) + uWear.z * worn;
      s.albedo = mix(vec3(mix(0.7, 0.2 + 0.4 * scratches, worn)), s.albedo, smoothstep(bare, bare + 0.1, scratches));
    } else {
      bias = (uWear.z * (uWear.z > 0.0 ? 0.5 : 0.25) + 0.5) * 0.5;
    }
    if (uKind.y < 0.5) s.roughness = mix(s.roughness, 0.8, step(scratches, smoothstep(0.0, 0.35, worn)));
    float cut = saturate(eroded * (1.0 + bias) - bias);
    s.albedo = mix(s.albedo, s.albedo * scratches, worn * 0.3);
    s.opacity *= smoothstep(cut, cut + 0.1, scratches);
  }
  /* Its edge curls a little. */
  normalTs.xy = mix(uv - 0.5, normalTs.xy, s.opacity);
  s.albedo = saturate(s.albedo);
  Bump(s, normalize(normalTs));
  s.emission += sparkle * (uSunColor * 0.25 + 0.1);
  gl_FragColor = vec4(Fog(Light(s, false)), s.opacity);
}`;
