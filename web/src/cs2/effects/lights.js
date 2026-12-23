// The light particles throw on what is around them: muzzle flashes and the bomb's blast. Attenuation after
// ValveResourceFormat's RenderStandardLight (MIT). It is added to the finished picture from its depth alone, so
// surfaces count as grey ones, and nothing casts a shadow.
import * as THREE from "three";
import { FIELD } from "./fields.js";
import { number, vector } from "./inputs.js";

/** How much light surfaces give back, the distance at which a light has the brightness it is given, and the size of its source. */
const ALBEDO = 0.25, FULL = 100, SOURCE = 16;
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
varying vec3 vWay;
uniform vec3 uAt, uEye, uAhead, uLight;
uniform vec2 uClip;
uniform float uReach;
uniform highp sampler2D tDepth;
void main() {
  float depth = texelFetch(tDepth, ivec2(gl_FragCoord.xy), 0).r * 2.0 - 1.0;
  float away = 2.0 * uClip.x * uClip.y / (uClip.y + uClip.x - depth * (uClip.y - uClip.x)) / 0.0254;
  vec3 at = uEye + vWay * (away / dot(vWay, uAhead)), to = uAt - at;
  /* Neighbouring pixels tell which way a surface faces, roughly: it counts for half so that thin things do not flicker. */
  vec3 normal = normalize(cross(dFdx(at), dFdy(at)));
  float far = max(length(to), 1.0), ends = clamp(1.0 - pow(far / uReach, 4.0), 0.0, 1.0);
  if (ends <= 0.0) discard;
  gl_FragColor = vec4(uLight * (abs(dot(normal, to / far)) * 0.5 + 0.5) * ends * ends / (far * far + ${SOURCE ** 2}.0), 0.0);
}`;

export class Lights {
  /** `shared` holds the uniforms tDepth, uClip, uAhead and uEye. */
  constructor(shared) {
    this.shared = shared;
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
    const value = (key, fallback) => number(def[key], fallback)(system, -1), strong = value("m_flIntensity", 1) * FULL ** 2 * ALBEDO;
    const scale = vector(def.m_vecColorScale, [1, 1, 1])(system, -1, []), wide = value("m_flRadiusMultiplier", 8);
    const [radii, alphas] = [FIELD.radius, FIELD.alpha].map((field) => system.scalar(field)), [places, colors] = [FIELD.position, FIELD.color].map((field) => system.vector(field));
    for (let i = 0; i < system.count; i++) {
      const reach = radii[i] * wide, power = strong * alphas[i];
      if (reach <= 0 || power <= 0) continue;
      const { uniforms } = this.lamp();
      uniforms.uAt.value.set(places[3 * i], places[3 * i + 1], places[3 * i + 2]);
      uniforms.uLight.value.set(...scale.map((part, k) => power * linear(part * colors[3 * i + k])));
      uniforms.uReach.value = reach;
    }
  }

  lamp() {
    let lamp = this.lamps[this.count++];
    if (!lamp) {
      const material = new THREE.ShaderMaterial({
        uniforms: { ...this.shared, uAt: { value: new THREE.Vector3() }, uLight: { value: new THREE.Vector3() }, uReach: { value: 1 } }, vertexShader: VERTEX, fragmentShader: FRAGMENT,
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
