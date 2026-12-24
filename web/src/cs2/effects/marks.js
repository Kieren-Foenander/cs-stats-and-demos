// Marks on walls and floors: bullet holes, blood, what explosions leave behind. Each is a box through which a picture
// falls on whatever the depth of the picture holds there, as in ValveResourceFormat's RenderProjected (MIT). They are
// multiplied with what is on the screen, so that they stand in its light without being lit themselves.
import * as THREE from "three";
import { FIELD } from "./fields.js";
import { number } from "./inputs.js";
import { cross, normalize, spin } from "./vectors.js";

/** Numbers a mark takes: middle, normal, up, size and tint. */
const PARTS = { aAt: 3, aNormal: 3, aUp: 3, aSize: 3, aTint: 4 };
const STRIDE = Object.values(PARTS).reduce((sum, size) => sum + size, 0);
/** How light walls and floors are taken to be under a mark. */
const UNDER = 0.3;

const VERTEX = /* glsl */ `
attribute vec3 aAt, aNormal, aUp, aSize;
attribute vec4 aTint;
varying vec3 vWay, vFrom;
varying vec4 vTint;
varying mat3 vInto;
uniform vec3 uEye;
void main() {
  vec3 right = cross(aUp, aNormal);
  vec3 at = aAt + right * position.x * aSize.x + aUp * position.y * aSize.y + aNormal * position.z * aSize.z;
  vInto = transpose(mat3(right / aSize.x, aUp / aSize.y, aNormal / aSize.z));
  vWay = at - uEye;
  vFrom = uEye - aAt;
  vTint = aTint;
  gl_Position = projectionMatrix * viewMatrix * vec4(at.yzx * 0.0254, 1.0);
}`;

const FRAGMENT = /* glsl */ `
varying vec3 vWay, vFrom;
varying vec4 vTint;
varying mat3 vInto;
uniform vec3 uAhead;
uniform vec2 uClip, uSteep;
uniform highp sampler2D tDepth;
uniform sampler2D tColor;
void main() {
  float depth = texelFetch(tDepth, ivec2(gl_FragCoord.xy), 0).r * 2.0 - 1.0;
  float far = 2.0 * uClip.x * uClip.y / (uClip.y + uClip.x - depth * (uClip.y - uClip.x)) / 0.0254;
  vec3 at = vInto * (vFrom + vWay * (far / dot(vWay, uAhead)));
  // Slopes and sizes come from the surface itself, before anything is left out.
  vec3 across = dFdx(at), down = dFdy(at);
  vec2 uv = vec2(at.x, -at.y) + 0.5;
  vec4 color = textureGrad(tColor, uv, across.xy * vec2(1.0, -1.0), down.xy * vec2(1.0, -1.0));
  if (any(greaterThan(abs(at), vec3(0.5)))) discard;
  mat3 back = inverse(vInto);
  vec3 normal = normalize(cross(back * across, back * down));
  float much = color.a * vTint.a * smoothstep(uSteep.x, uSteep.y, abs(dot(normal, normalize(back[2]))));
  gl_FragColor = vec4(mix(vec3(1.0), color.rgb * vTint.rgb / ${UNDER}, much), 1.0);
}`;

/** Paint takes the light and the grain of the wall under it, and glows a little where that is dark. */
const PAINT = /* glsl */ `
varying vec3 vWay, vFrom;
varying vec4 vTint;
varying mat3 vInto;
uniform vec3 uAhead;
uniform vec2 uClip;
uniform highp sampler2D tDepth;
uniform sampler2D tPicture, tColor;
void main() {
  ivec2 pixel = ivec2(gl_FragCoord.xy);
  float depth = texelFetch(tDepth, pixel, 0).r * 2.0 - 1.0;
  float far = 2.0 * uClip.x * uClip.y / (uClip.y + uClip.x - depth * (uClip.y - uClip.x)) / 0.0254;
  vec3 at = vInto * (vFrom + vWay * (far / dot(vWay, uAhead)));
  if (any(greaterThan(abs(at), vec3(0.5)))) discard;
  vec4 color = textureLod(tColor, vec2(at.x, at.y) + 0.5, 0.0);
  vec3 under = texelFetch(tPicture, pixel, 0).rgb;
  float light = dot(under, vec3(0.2126, 0.7152, 0.0722));
  vec3 paint = color.rgb * vTint.rgb * max(light * 3.2, vTint.a);
  gl_FragColor = vec4(paint, color.a);
}`;

/** The material a renderer projects. */
export const materialOf = (def) => def.m_hProjectedMaterial ?? def.m_vecProjectedMaterials?.[0]?.m_hMaterial;

export class Marks {
  /** `decals` describes the materials marks are made of, `shared` holds the uniforms tDepth, uClip, uAhead and uEye. */
  constructor(textures, decals, shared) {
    Object.assign(this, { textures, decals, shared });
    this.scene = new THREE.Scene();
    this.scene.matrixWorldAutoUpdate = false;
    this.kinds = new Map();
  }

  /** Fetches the picture of a material ahead of time. */
  prepare(name) {
    return this.kind(name)?.ready;
  }

  kind(name) {
    if (this.kinds.has(name)) return this.kinds.get(name);
    const decal = this.decals[name];
    if (!decal?.color) return null;
    const cos = (angle) => Math.cos(THREE.MathUtils.degToRad(angle)), { steepest = 90, softness = 1 } = decal;
    const material = new THREE.ShaderMaterial({
      uniforms: { ...this.shared, tColor: { value: null }, uSteep: { value: [cos(steepest), cos(steepest - softness)] } }, vertexShader: VERTEX, fragmentShader: FRAGMENT,
      side: THREE.BackSide, transparent: true, depthTest: false, depthWrite: false, toneMapped: false, blending: THREE.CustomBlending, blendSrc: THREE.ZeroFactor, blendDst: THREE.SrcColorFactor,
    });
    const kind = this.house(name, material);
    kind.ready = this.textures.get(decal.color, { color: true, clamp: true }).then((texture) => ((material.uniforms.tColor.value = texture), (kind.loaded = true)), (problem) => console.warn(problem.message));
    return kind;
  }

  /** A mark of our own: `texture` is painted over what is there, in the light that falls on it. */
  own(name, texture) {
    const material = new THREE.ShaderMaterial({
      uniforms: { ...this.shared, tColor: { value: texture } }, vertexShader: VERTEX, fragmentShader: PAINT,
      side: THREE.BackSide, transparent: true, depthTest: false, depthWrite: false, toneMapped: false, blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    });
    this.house(name, material).loaded = true;
  }

  house(name, material) {
    const mesh = new THREE.Mesh(new THREE.InstancedBufferGeometry().copy(new THREE.BoxGeometry(1, 1, 1)), material);
    mesh.frustumCulled = mesh.matrixAutoUpdate = mesh.visible = false;
    this.scene.add(mesh);
    const kind = { mesh, room: 0, count: 0, buffer: null };
    this.kinds.set(name, kind);
    return kind;
  }

  /** Forgets the marks of the picture before. */
  clear() {
    for (const kind of this.kinds.values()) {
      kind.count = 0;
      kind.mesh.visible = false;
    }
  }

  get any() {
    return [...this.kinds.values()].some(({ count }) => count);
  }

  /** One mark: its picture's top points along `up`, and it reaches `size[2]` along its normal. */
  add(name, { at, normal, up, size, tint = [1, 1, 1], alpha = 1 }) {
    const kind = this.kind(name);
    if (!kind?.loaded) return;
    if (kind.count === kind.room) this.widen(kind);
    kind.buffer.array.set([...at, ...normal, ...up, ...size, ...tint, alpha], kind.count++ * STRIDE);
    kind.mesh.visible = true;
  }

  widen(kind) {
    const before = kind.buffer?.array, { geometry } = kind.mesh;
    kind.room = Math.max(16, kind.room * 2);
    kind.buffer = new THREE.InstancedInterleavedBuffer(new Float32Array(kind.room * STRIDE), STRIDE).setUsage(THREE.DynamicDrawUsage);
    if (before) kind.buffer.array.set(before);
    // A buffer that grew is a new one to the graphics card.
    geometry.dispose();
    let at = 0;
    for (const [name, size] of Object.entries(PARTS)) {
      geometry.setAttribute(name, new THREE.InterleavedBufferAttribute(kind.buffer, size, at));
      at += size;
    }
  }

  /** The marks a running system leaves by one of its renderers. */
  project(system, def) {
    const name = materialOf(def);
    if (!name || !system.count) return;
    const read = (field) => system.scalar(field), [positions, normals, colors] = [FIELD.position, FIELD.normal, FIELD.color].map((field) => system.vector(field));
    const [radii, rolls, alphas] = [FIELD.radius, FIELD.roll, FIELD.alpha].map(read), wide = 2 * number(def.m_flRadiusScale, 1)(system, -1);
    const [low, high] = def.m_bEnableProjectedDepthControls ? [def.m_flMinProjectionDepth ?? -128, def.m_flMaxProjectionDepth ?? 128] : [];
    for (let i = 0; i < system.count; i++) {
      const size = radii[i] * wide;
      if (size <= 0) continue;
      const three = (values) => [values[3 * i], values[3 * i + 1], values[3 * i + 2]];
      const normal = def.m_bOrientToNormal ? normalize(three(normals)) : [0, 0, 1];
      const top = def.m_bOrientToNormal ? normalize(cross(normal[1] > 0.99 ? [1, 0, 0] : [0, 1, 0], normal, [])) : [-1, 0, 0];
      const place = three(positions), middle = low === undefined ? 0 : (low + high) / 2;
      this.add(name, {
        at: place.map((value, k) => value + normal[k] * middle), normal, up: spin(top, normal, -rolls[i]), size: [size, size, low === undefined ? size : Math.max(1, high - low)],
        tint: three(colors), alpha: Math.min(1, Math.max(0, alphas[i])),
      });
    }
  }

  render(renderer, camera) {
    for (const { mesh, buffer, count } of this.kinds.values()) {
      if (!count) continue;
      mesh.geometry.instanceCount = count;
      buffer.clearUpdateRanges();
      buffer.addUpdateRange(0, count * STRIDE);
      buffer.needsUpdate = true;
    }
    renderer.render(this.scene, camera);
  }

  dispose() {
    for (const { mesh } of this.kinds.values()) {
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
  }
}
