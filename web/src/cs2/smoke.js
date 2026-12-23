// Smoke grenades as real volumes: the shape comes from the Demo, the noise and
// most of the settings from the game's own smoke material.
import * as THREE from "three";
import { FullScreenQuad } from "three/addons/postprocessing/Pass.js";
import { AIR, INCH } from "./surface.js";
import { surroundings } from "./volumes.js";

const SIDE = 32;
const CELL = 20;
/** Steps of the flood that filled the cloud, in cells. */
const REACH = 11;
const NOISE = "materials/dev/noise/worley_perlin_z0000_tga_37c9ebc1.vtex";
/** What the game tints each side's smoke with, 2 being the Terrorists. */
const TINTS = { 2: [180, 129, 50], 3: [75, 127, 155] };
const HOLES = 4;
const TUNNELS = 8;
/** Smokes are soft, so half the picture's width and height will do. */
const COARSE = 2;

const VERTEX = /* glsl */ `
varying vec3 vWay;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWay = world.zxy / ${INCH};
  gl_Position = projectionMatrix * viewMatrix * world;
}`;

const FRAGMENT = /* glsl */ `
precision highp sampler3D;
#define saturate(x) clamp(x, 0.0, 1.0)
varying vec3 vWay;
uniform vec3 uEye, uSunDirection, uSunColor;
uniform vec4 uSunChannel;
uniform vec4 uGradientColor, uGradientRange;
uniform vec2 uGradientHeight;
uniform samplerCube tFogSky;
uniform vec4 uCubeFog, uCubeFogHeight, uSkyTurn, uPlace;
uniform highp sampler3D tProbes, tProbeShadow;
uniform vec4 uProbeOrigin;
uniform vec3 uProbeLow, uProbeSize, uProbeCount, uProbeAtlas, uProbeDims;
vec3 vPosition;
${AIR}
uniform highp sampler2D tDepth;
uniform highp sampler3D tCloud, tNoise;
uniform vec3 uCentre, uTint, uAhead;
uniform vec2 uClip;
uniform float uAge, uStrength, uTime;
uniform vec4 uHoles[${HOLES}];
uniform vec4 uFrom[${TUNNELS}], uTo[${TUNNELS}];

vec3 Inside(vec3 p) { return (p - uCentre) / ${SIDE * CELL}.0 + 0.5; }

/* How far the smoke has got: it bursts out, then creeps to its full size. */
float Body(vec3 at) {
  vec2 cloud = textureLod(tCloud, at, 0.0).rg;
  float front = 1.25 * (1.0 - exp(-uAge * 3.2)) + 0.05;
  return cloud.r * smoothstep(cloud.g - 0.02, cloud.g + 0.18, front);
}
/* Billows: big puffs with smaller ones on them, 0 to 1. */
float Puffs(vec3 at) {
  vec3 drift = vec3(0.010, 0.007, -0.022) * uTime;
  float low = textureLod(tNoise, at * 2.6 + drift, 0.0).a, high = textureLod(tNoise, at * 6.4 + drift * 2.4, 0.0).r;
  return saturate(sqrt(low) * 0.95 + sqrt(high) * 0.42 - 0.12);
}
float Density(vec3 p) {
  vec3 at = Inside(p);
  float body = Body(at);
  if (body < 0.02) return 0.0;
  float noise = Puffs(at);
  float d = saturate((body - 0.46 + (noise - 0.42) * 0.9) * 4.0);
  for (int i = 0; i < ${HOLES}; i++) if (uHoles[i].w > 0.0) d *= 1.0 - uHoles[i].w * (1.0 - smoothstep(55.0, 125.0, distance(p, uHoles[i].xyz) + noise * 30.0));
  for (int i = 0; i < ${TUNNELS}; i++) if (uFrom[i].w > 0.0) {
    vec3 a = p - uFrom[i].xyz, b = uTo[i].xyz - uFrom[i].xyz;
    d *= 1.0 - uFrom[i].w * (1.0 - smoothstep(3.0, 17.0, length(a - b * saturate(dot(a, b) / dot(b, b))) + noise * 5.0));
  }
  return d * uStrength;
}
const float THICKNESS = 0.11;

void main() {
  vec3 way = normalize(vWay - uEye);
  vec3 low = (uCentre - ${(SIDE * CELL) / 2}.0 - uEye) / way, high = (uCentre + ${(SIDE * CELL) / 2}.0 - uEye) / way;
  vec3 near = min(low, high), far = max(low, high);
  float from = max(max(max(near.x, near.y), near.z), 0.0), to = min(min(far.x, far.y), far.z);
  float depth = texelFetch(tDepth, ivec2(gl_FragCoord.xy) * ${COARSE} + ${COARSE / 2}, 0).r * 2.0 - 1.0;
  float ahead = 2.0 * uClip.x * uClip.y / (uClip.y + uClip.x - depth * (uClip.y - uClip.x));
  to = min(to, ahead / max(dot(way, uAhead), 0.05) / ${INCH});
  if (to <= from) discard;
  float stride = max(7.0, (to - from) / 90.0);
  float t = from + stride * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float clear = 1.0, reached = 0.0;
  vec3 color = vec3(0.0);
  for (int i = 0; i < 100 && t < to && clear > 0.015; i++, t += stride) {
    vec3 p = uEye + way * t;
    float d = Density(p);
    if (d < 0.004) continue;
    float kept = exp(-d * stride * THICKNESS);
    vec3 at = Inside(p);
    /* Which way is out, and how much smoke the sun has to get through. */
    const vec2 e = vec2(1.0, -1.0) * 0.022;
    vec3 slope = e.xyy * Body(at + e.xyy) + e.yyx * Body(at + e.yyx) + e.yxy * Body(at + e.yxy) + e.xxx * Body(at + e.xxx);
    const vec2 f = vec2(1.0, -1.0) * 0.014;
    vec3 bumps = f.xyy * Puffs(at + f.xyy) + f.yyx * Puffs(at + f.yyx) + f.yxy * Puffs(at + f.yxy) + f.xxx * Puffs(at + f.xxx);
    vec3 n = normalize(-slope * 0.7 - bumps * 1.6 + vec3(0.0, 0.0, 0.002));
    float thick = Density(p + uSunDirection * 9.0) * 12.0 + Density(p + uSunDirection * 24.0) * 18.0;
    thick += Body(at + uSunDirection * 0.075) * 30.0 + Body(at + uSunDirection * 0.15) * 50.0;
    float through = exp(-thick * 0.036) * 0.75 + exp(-thick * 0.007) * 0.25;
    float facing = dot(n, uSunDirection) * 0.35 + 0.65;
    vPosition = p;
    vec3 place = ProbeCoordinates();
    float lit = saturate(1.0 - dot(textureLod(tProbeShadow, place, 0.0), uSunChannel));
    float deep = Body(at);
    vec3 ambient = mix(ProbeLight(place, n), ProbeLight(place, vec3(0.0, 0.0, 1.0)), 0.35) * mix(1.25, 0.7, deep * saturate(thick * 0.016));
    ambient = mix(vec3(dot(ambient, vec3(0.3, 0.5, 0.2))), ambient, 0.55);
    /* Brighter towards the sun, as light passing through fog is. */
    float glow = 0.75 + 0.55 * pow(saturate(dot(way, uSunDirection) * 0.5 + 0.5), 4.0);
    vec3 light = ambient + uSunColor * lit * through * facing * glow * 0.72;
    color += clear * (1.0 - kept) * light;
    reached += clear * (1.0 - kept) * t;
    clear *= kept;
  }
  float cover = 1.0 - clear;
  if (cover < 0.004) discard;
  vPosition = uEye + way * (reached / cover);
  color = Fog(color / cover * uTint);
  cover = saturate(cover * 1.016);
  gl_FragColor = vec4(color * cover, cover);
}`;

/** Puts the small picture of the smokes on the large one, without bleeding over edges. */
const COMPOSITE = /* glsl */ `
uniform sampler2D tMist; uniform highp sampler2D tDepth; uniform vec2 uClip;
float Away(ivec2 at) {
  float depth = texelFetch(tDepth, clamp(at, ivec2(0), textureSize(tDepth, 0) - 1), 0).r * 2.0 - 1.0;
  return 2.0 * uClip.x * uClip.y / (uClip.y + uClip.x - depth * (uClip.y - uClip.x));
}
void main() {
  ivec2 here = ivec2(gl_FragCoord.xy), most = textureSize(tMist, 0) - 1;
  float away = Away(here);
  vec2 at = gl_FragCoord.xy / ${COARSE}.0 - 0.5, share = fract(at);
  ivec2 corner = ivec2(floor(at));
  vec4 sum = vec4(0.0);
  float total = 0.0;
  for (int i = 0; i < 4; i++) {
    ivec2 step = ivec2(i & 1, i >> 1), place = clamp(corner + step, ivec2(0), most);
    vec2 near = mix(1.0 - share, share, vec2(step));
    float weight = (near.x * near.y + 0.001) / (0.02 + abs(Away(place * ${COARSE} + ${COARSE / 2}) - away) / away);
    sum += texelFetch(tMist, place, 0) * weight;
    total += weight;
  }
  gl_FragColor = sum / total;
}`;

const linear = (value) => ((value / 255 + 0.055) / 1.055) ** 2.4;

export class Smokes {
  constructor(game) {
    this.game = game;
    this.scene = new THREE.Scene();
    this.target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    this.box = new THREE.BoxGeometry(SIDE * CELL * INCH, SIDE * CELL * INCH, SIDE * CELL * INCH);
    this.clip = { value: new THREE.Vector2() };
    this.depth = { value: null };
    this.quad = new FullScreenQuad(new THREE.ShaderMaterial({
      uniforms: { tMist: { value: this.target.texture }, tDepth: this.depth, uClip: this.clip }, vertexShader: "void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }", fragmentShader: COMPOSITE,
      depthTest: false, depthWrite: false, toneMapped: false, transparent: true, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    }));
    this.clouds = [];
    this.uniforms = { tNoise: { value: null }, uAhead: { value: new THREE.Vector3() }, tDepth: this.depth, uClip: this.clip };
    this.ready = game.textures.get(NOISE, { repeat: true }).then((texture) => (this.uniforms.tNoise.value = texture));
  }

  /** `smokes` are `{cloud, position, side, popped, ended}`. */
  set(smokes) {
    this.clear();
    for (const { cloud, position, side, ...times } of smokes) {
      if (!cloud) continue;
      const shape = grow(cloud);
      const vector = (count) => ({ value: Array.from({ length: count }, () => new THREE.Vector4()) });
      const { cubemap, probe } = surroundings([position[0], position[1], position[2] + 40], this.game.lighting);
      const material = new THREE.ShaderMaterial({
        uniforms: {
          ...this.game.uniforms, ...this.game.places(), ...this.uniforms,
          tCloud: { value: shape }, uCentre: { value: new THREE.Vector3(...position) }, uAge: { value: 0 }, uStrength: { value: 0 },
          // The game's smoke is mostly white with a hint of the thrower's side.
          uTint: { value: new THREE.Vector3(...TINTS[side].map((value) => 0.8 + 0.16 * linear(value))) }, uHoles: vector(HOLES), uFrom: vector(TUNNELS), uTo: vector(TUNNELS),
        },
        vertexShader: VERTEX, fragmentShader: FRAGMENT, side: THREE.BackSide, depthTest: false, depthWrite: false, toneMapped: false, transparent: true,
        blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      });
      const mesh = new THREE.Mesh(this.box, material);
      mesh.position.set(position[1] * INCH, position[2] * INCH, position[0] * INCH);
      mesh.frustumCulled = false;
      mesh.onBeforeRender = () => this.game.surround(material, cubemap, probe);
      this.clouds.push({ mesh, material, shape, position, ...times });
      this.scene.add(mesh);
    }
  }

  /**
   * `blasts` are `{at, tick}` and `bullets` `{from, to, tick}`; both open the
   * smoke up for a moment. `rate` is ticks per second.
   */
  update(tick, { blasts, bullets }, rate = 64) {
    this.active = false;
    for (const { mesh, material, position, popped, ended } of this.clouds) {
      mesh.visible = tick >= popped && tick < ended;
      if (!mesh.visible) continue;
      this.active = true;
      const { uniforms } = material;
      const age = (tick - popped) / rate;
      // Kills through smoke stop counting as such about 1.7 seconds before the end.
      const left = (ended - tick) / rate;
      uniforms.uAge.value = age;
      uniforms.uTime = { value: age };
      uniforms.uStrength.value = Math.min(1, age / 0.15) * smooth(0.4, 3.4, left);
      const near = (at, reach) => Math.hypot(...at.map((value, axis) => value - position[axis])) < reach;
      const holes = blasts.filter(({ at, tick: when }) => tick >= when && tick < when + 3.5 * rate && near(at, 380)).slice(-HOLES);
      uniforms.uHoles.value.forEach((hole, index) => {
        const blast = holes[index];
        const since = blast ? (tick - blast.tick) / rate : 0;
        hole.set(...(blast?.at ?? [0, 0, 0]), blast ? Math.min(1, since / 0.08) * (1 - smooth(0.6, 3.5, since)) : 0);
      });
      const paths = bullets.filter(({ from, to, tick: when }) => tick >= when && tick < when + 1.1 * rate && between(position, from, to) < 260).slice(-TUNNELS);
      uniforms.uFrom.value.forEach((from, index) => {
        const path = paths[index];
        if (!path) return from.setW(0);
        from.set(...path.from, 1 - smooth(0.25, 1.1, (tick - path.tick) / rate));
        uniforms.uTo.value[index].set(...path.to, 0);
      });
    }
  }

  /** Draws over the picture in `target`, stopping at what is already in it. */
  render(renderer, camera, target) {
    if (!this.active || !this.uniforms.tNoise.value) return;
    const [width, height] = [Math.ceil(target.width / COARSE), Math.ceil(target.height / COARSE)];
    if (this.target.width !== width || this.target.height !== height) this.target.setSize(width, height);
    this.depth.value = target.depthTexture;
    this.clip.value.set(camera.near, camera.far);
    const ahead = camera.getWorldDirection(new THREE.Vector3());
    this.uniforms.uAhead.value.set(ahead.z, ahead.x, ahead.y);
    for (const { mesh } of this.clouds) mesh.renderOrder = -mesh.position.distanceTo(camera.position);
    const color = renderer.getClearColor(new THREE.Color());
    const alpha = renderer.getClearAlpha();
    renderer.setClearColor(0x000000, 0);
    renderer.setRenderTarget(this.target);
    renderer.clear(true, false, false);
    renderer.render(this.scene, camera);
    renderer.setClearColor(color, alpha);
    renderer.setRenderTarget(target);
    this.quad.render(renderer);
  }

  /** About how much light gets from one place to another, for what is not in the picture smokes are drawn over. */
  through(from, to) {
    if (!this.active) return 1;
    const way = to.map((value, axis) => value - from[axis]), far = Math.hypot(...way), steps = Math.ceil(far / 12);
    let thick = 0;
    for (const { mesh, material, shape, position } of this.clouds) {
      if (!mesh.visible || between(position, from, to) > REACH * CELL * 1.5) continue;
      const { uAge, uStrength } = material.uniforms, front = 1.25 * (1 - Math.exp(-uAge.value * 3.2)) + 0.05;
      for (let step = 0; step < steps; step++) {
        const [x, y, z] = way.map((value, axis) => Math.floor((from[axis] + (value * (step + 0.5)) / steps - position[axis]) / CELL + SIDE / 2));
        if (Math.min(x, y, z) < 0 || Math.max(x, y, z) >= SIDE) continue;
        const cell = 2 * (x + SIDE * (y + SIDE * z)), [full, late] = [shape.image.data[cell] / 255, shape.image.data[cell + 1] / 255];
        if (late < front) thick += Math.min(1, Math.max(0, full - 0.46) * 4) * uStrength.value * (far / steps);
      }
    }
    return Math.exp(-0.11 * thick);
  }

  clear() {
    for (const { mesh, material, shape } of this.clouds) {
      mesh.removeFromParent();
      material.dispose();
      shape.dispose();
    }
    this.clouds = [];
    this.active = false;
  }

  dispose() {
    this.clear();
    this.box.dispose();
    this.target.dispose();
    this.quad.material.dispose();
    this.quad.dispose();
  }
}

const smooth = (low, high, value) => {
  const share = Math.min(1, Math.max(0, (value - low) / (high - low)));
  return share * share * (3 - 2 * share);
};

function between(point, from, to) {
  const [a, b] = [point.map((value, axis) => value - from[axis]), to.map((value, axis) => value - from[axis])];
  const dot = (one, other) => one[0] * other[0] + one[1] * other[1] + one[2] * other[2];
  const share = Math.min(1, Math.max(0, dot(a, b) / (dot(b, b) || 1)));
  return Math.hypot(...a.map((value, axis) => value - b[axis] * share));
}

/**
 * The cells a smoke fills as a soft texture: how full in red, how late the
 * smoke gets there in green. Walls count as full, so it does not thin out
 * right in front of them.
 */
function grow(text) {
  const bytes = Uint8Array.from(atob(text), (letter) => letter.charCodeAt(0));
  const cells = SIDE ** 3;
  const bit = (index, offset) => (bytes[offset + (index >> 3)] >> (index & 7)) & 1;
  const full = new Float32Array(cells);
  const late = new Float32Array(cells);
  for (let index = 0; index < cells; index++) {
    full[index] = bit(index, 0) || (bytes.length > cells / 8 && bit(index, cells / 8)) ? 1 : 0;
    const at = [index % SIDE, (index >> 5) % SIDE, index >> 10];
    late[index] = Math.min(1, Math.hypot(...at.map((value) => value - 15.5)) / REACH);
  }
  // Softened along each axis in turn.
  const steps = [1, SIDE, SIDE * SIDE];
  let soft = full;
  for (const step of steps) {
    const next = new Float32Array(cells);
    for (let index = 0; index < cells; index++) {
      const at = Math.floor(index / step) % SIDE;
      const [before, after] = [at > 0 ? soft[index - step] : 0, at < SIDE - 1 ? soft[index + step] : 0];
      next[index] = before * 0.25 + soft[index] * 0.5 + after * 0.25;
    }
    soft = next;
  }
  const data = new Uint8Array(cells * 2);
  for (let index = 0; index < cells; index++) {
    data[index * 2] = soft[index] * 255;
    data[index * 2 + 1] = late[index] * 255;
  }
  const texture = new THREE.Data3DTexture(data, SIDE, SIDE, SIDE);
  texture.format = THREE.RGFormat;
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.unpackAlignment = 1;
  texture.needsUpdate = true;
  return texture;
}
