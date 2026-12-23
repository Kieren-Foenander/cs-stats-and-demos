// The light particles throw on what is around them: muzzle flashes and the bomb's blast. After ValveResourceFormat's
// RenderStandardLight and lighting_barn (MIT). It is worked out from the finished picture: its depth tells where
// surfaces are and which way they face, and its colors, set against the light the map's probes have there, what
// color they are. Like the game's own, these lights cast no shadows.
import * as THREE from "three";
import { PROBES } from "../surface.js";
import { surroundings } from "../volumes.js";
import { FIELD } from "./fields.js";
import { number, vector } from "./inputs.js";

/** The distance at which a light has the brightness it is given, and the last part of its reach, over which it fades. */
const FULL = 100, SKIRT = 0.25;
export const isLight = ({ _class }) => _class === "C_OP_RenderStandardLight";

const VERTEX = /* glsl */ `
uniform vec3 uAt, uEye;
uniform float uReach;
varying vec3 vWay;
void main() {
  vec3 at = uAt + position * uReach * 2.0;
  vWay = at - uEye;
  gl_Position = projectionMatrix * viewMatrix * vec4(at.yzx * 0.0254, 1.0);
}`;

const FRAGMENT = /* glsl */ `
precision highp sampler3D;
#define saturate(x) clamp(x, 0.0, 1.0)
varying vec3 vWay;
uniform vec3 uAt, uEye, uAhead, uLight, uSunColor, uSunDirection, uProbeLow, uProbeSize, uProbeCount, uProbeAtlas, uProbeDims;
uniform vec4 uSunChannel, uProbeOrigin;
uniform vec2 uClip;
uniform float uReach;
uniform highp sampler2D tDepth;
uniform sampler2D tPicture;
uniform highp sampler3D tProbes, tProbeShadow;
vec3 vPosition;
${PROBES}
float Away(ivec2 pixel) {
  float depth = texelFetch(tDepth, clamp(pixel, ivec2(0), textureSize(tDepth, 0) - 1), 0).r * 2.0 - 1.0;
  return 2.0 * uClip.x * uClip.y / (uClip.y + uClip.x - depth * (uClip.y - uClip.x)) / 0.0254;
}
/* From a pixel to its neighbours one step along, on the side where the surface goes on. */
vec3 Along(ivec2 pixel, ivec2 by, vec3 way, vec3 step_, float here) {
  float before = Away(pixel - by), after = Away(pixel + by);
  return abs(after - here) < abs(before - here) ? (way + step_) * after - way * here : way * here - (way - step_) * before;
}
void main() {
  ivec2 pixel = ivec2(gl_FragCoord.xy);
  /* Per unit along the look, so that neighbours are a fixed step apart. */
  vec3 way = vWay / dot(vWay, uAhead);
  float here = Away(pixel);
  vPosition = uEye + way * here;
  vec3 to = uAt - vPosition;
  float far = length(to);
  if (far >= uReach) discard;
  vec3 normal = normalize(cross(Along(pixel, ivec2(1, 0), way, dFdx(way), here), Along(pixel, ivec2(0, 1), way, dFdy(way), here)));
  if (dot(normal, way) > 0.0) normal = -normal;
  float facing = saturate(dot(normal, to / max(far, 0.001)));
  vec3 at = ProbeCoordinates(), lit = ProbeLight(at, normal) + uSunColor * saturate(1.0 - dot(textureLod(tProbeShadow, at, 0.0), uSunChannel)) * saturate(dot(normal, uSunDirection));
  vec3 albedo = min(texelFetch(tPicture, pixel, 0).rgb / max(lit, vec3(0.001)), vec3(0.8));
  gl_FragColor = vec4(uLight * albedo * facing * smoothstep(0.0, ${SKIRT}, 1.0 - far / uReach) / max(far * far, 1.0), 0.0);
}`;

export class Lights {
  /** `shared` holds the uniforms tDepth, tPicture, uClip, uAhead and uEye. */
  constructor(game, shared) {
    Object.assign(this, { game, shared });
    this.scene = new THREE.Scene();
    this.scene.matrixWorldAutoUpdate = false;
    this.box = new THREE.BoxGeometry(1, 1, 1);
    this.lamps = [];
    this.count = 0;
  }

  clear() {
    this.count = 0;
    for (const lamp of this.lamps) lamp.visible = false;
  }

  /** The lights of a running system by one of its renderers. */
  shine(system, def) {
    if (!system.count) return;
    const value = (key, fallback) => number(def[key], fallback)(system, -1), strong = value("m_flIntensity", 1) * FULL ** 2;
    const scale = vector(def.m_vecColorScale, [1, 1, 1])(system, -1, []), wide = value("m_flRadiusMultiplier", 8);
    const [radii, alphas] = [FIELD.radius, FIELD.alpha].map((field) => system.scalar(field)), [places, colors] = [FIELD.position, FIELD.color].map((field) => system.vector(field));
    for (let i = 0; i < system.count; i++) {
      const reach = radii[i] * wide, power = strong * alphas[i];
      if (reach <= 0 || power <= 0) continue;
      const material = this.lamp(), { uniforms } = material, at = [...places.subarray(3 * i, 3 * i + 3)];
      system.lit ??= surroundings(at, this.game.lighting);
      this.game.surround(material, system.lit.cubemap, system.lit.probe);
      uniforms.uAt.value.fromArray(at);
      uniforms.uLight.value.set(...scale.map((part, k) => power * linear(part * colors[3 * i + k])));
      uniforms.uReach.value = reach;
    }
  }

  lamp() {
    let lamp = this.lamps[this.count++];
    if (!lamp) {
      const material = new THREE.ShaderMaterial({
        uniforms: { ...this.game.uniforms, ...this.game.places(), ...this.shared, uAt: { value: new THREE.Vector3() }, uLight: { value: new THREE.Vector3() }, uReach: { value: 1 } }, vertexShader: VERTEX, fragmentShader: FRAGMENT,
        side: THREE.BackSide, transparent: true, depthTest: false, depthWrite: false, toneMapped: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
      });
      lamp = new THREE.Mesh(this.box, material);
      lamp.frustumCulled = lamp.matrixAutoUpdate = false;
      this.lamps.push(lamp);
      this.scene.add(lamp);
    }
    lamp.visible = true;
    return lamp.material;
  }

  render(renderer, camera) {
    if (this.count) renderer.render(this.scene, camera);
  }

  dispose() {
    for (const { material } of this.lamps) material.dispose();
    this.box.dispose();
  }
}

const linear = (value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
