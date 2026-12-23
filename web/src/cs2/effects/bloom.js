// The glow around fire, sparks and flashes: cards the game only draws for this are drawn small, blurred at four
// sizes and added to the picture. After ValveResourceFormat's BloomRenderer (MIT), with CS2's weights.
import * as THREE from "three";
import { FullScreenQuad } from "three/addons/postprocessing/Pass.js";

const LEVELS = 4, WEIGHT = 0.2, SPREAD = 3.1;
const COVER = "void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }";
const quad = (uniforms, fragmentShader) =>
  new FullScreenQuad(new THREE.ShaderMaterial({ depthTest: false, depthWrite: false, toneMapped: false, blending: THREE.NoBlending, uniforms, vertexShader: COVER, fragmentShader }));
const target = () => new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });

export class Bloom {
  constructor() {
    this.source = target();
    this.levels = Array.from({ length: LEVELS }, () => ({ now: target(), next: target() }));
    this.used = false;
    this.shrink = quad({ tFrom: { value: null }, uStep: { value: 2 }, uFirst: { value: false } }, `uniform sampler2D tFrom; uniform float uStep; uniform bool uFirst;
      void main() {
        vec3 c = textureLod(tFrom, gl_FragCoord.xy * uStep / vec2(textureSize(tFrom, 0)), 0.0).rgb;
        if (uFirst) {
          c = clamp(c, 0.0, 1.0);
          c = mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
        }
        gl_FragColor = vec4(c, 1.0);
      }`);
    this.blur = quad({ tFrom: { value: null }, uWay: { value: new THREE.Vector2() } }, `uniform sampler2D tFrom; uniform vec2 uWay;
      const float AT[4] = float[4](-2.196197, -0.430063, 1.0, 2.196197), MUCH[4] = float[4](0.121596, 0.529213, 0.227595, 0.121596);
      void main() {
        vec3 sum = vec3(0.0);
        for (int i = 0; i < 4; i++) sum += textureLod(tFrom, (gl_FragCoord.xy + uWay * AT[i]) / vec2(textureSize(tFrom, 0)), 0.0).rgb * MUCH[i];
        gl_FragColor = vec4(sum, 1.0);
      }`);
    this.join = quad({ tSmall: { value: null }, tLarge: { value: null }, uSmall: { value: 1 }, uLarge: { value: 1 }, uSpread: { value: SPREAD } }, `uniform sampler2D tSmall, tLarge; uniform float uSmall, uLarge, uSpread;
      void main() {
        vec2 size = vec2(textureSize(tLarge, 0));
        vec3 sum = vec3(0.0);
        for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++)
          sum += textureLod(tSmall, (gl_FragCoord.xy + vec2(x, y) * uSpread) / size, 0.0).rgb * (x == 0 ? 0.5 : 0.25) * (y == 0 ? 0.5 : 0.25);
        gl_FragColor = vec4(sum * uSmall + texelFetch(tLarge, ivec2(gl_FragCoord.xy), 0).rgb * uLarge, 1.0);
      }`);
  }

  /** Draws what glows in front of what is in `picture`. */
  add(renderer, scene, camera, picture) {
    const { source } = this, [width, height] = [Math.ceil(picture.width / 2), Math.ceil(picture.height / 2)];
    if (source.width !== width || source.height !== height) {
      source.setSize(width, height);
      this.levels.forEach(({ now, next }, level) => {
        for (const each of [now, next]) each.setSize(Math.max(1, picture.width >> (2 + level)), Math.max(1, picture.height >> (2 + level)));
      });
    }
    renderer.setRenderTarget(source);
    if (!this.used) this.clear(renderer);
    this.used = true;
    renderer.render(scene, camera);
  }

  clear(renderer) {
    const color = renderer.getClearColor(new THREE.Color()), alpha = renderer.getClearAlpha();
    renderer.setClearColor(0, 0);
    renderer.clear(true, false, false);
    renderer.setClearColor(color, alpha);
  }

  /** The glow of everything added since the last picture, or null. */
  render(renderer) {
    if (!this.used) return null;
    this.used = false;
    const { source, levels, shrink, blur, join } = this;
    const run = (pass, to, values) => {
      for (const [key, value] of Object.entries(values)) pass.material.uniforms[key].value = value;
      renderer.setRenderTarget(to);
      pass.render(renderer);
    };
    levels.forEach(({ now, next }, level) => {
      run(shrink, now, { tFrom: (level ? levels[level - 1].now : source).texture, uFirst: !level });
      run(blur, next, { tFrom: now.texture, uWay: new THREE.Vector2(1, 0) });
      run(blur, now, { tFrom: next.texture, uWay: new THREE.Vector2(0, 1) });
    });
    for (let level = LEVELS - 2; level >= 0; level--) {
      const last = level === 0;
      run(join, levels[level].next, {
        tSmall: (level === LEVELS - 2 ? levels[level + 1].now : levels[level + 1].next).texture, tLarge: levels[level].now.texture,
        uSmall: level === LEVELS - 2 ? WEIGHT : 1, uLarge: last ? 2 * WEIGHT : WEIGHT, uSpread: last ? 1 : SPREAD,
      });
    }
    renderer.setRenderTarget(null);
    return levels[0].next.texture;
  }

  dispose() {
    this.source.dispose();
    for (const { now, next } of this.levels) for (const each of [now, next]) each.dispose();
    for (const each of [this.shrink, this.blur, this.join]) {
      each.material.dispose();
      each.dispose();
    }
  }
}
