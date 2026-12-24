// Adds up many pictures into one frame, the way a shutter does, and develops
// it: colours, black bars, flashes and whatever is written over it.
import * as THREE from "three";
import { FullScreenQuad } from "three/addons/postprocessing/Pass.js";

const COVER = "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }";
/** Shadows, highlights, contrast and how much color, for each way to grade. */
const GRADES = {
  game: { shadows: [1, 1, 1], highlights: [1, 1, 1], contrast: 1, color: 1 },
  warm: { shadows: [0.94, 0.99, 1.06], highlights: [1.06, 1.0, 0.9], contrast: 1.16, color: 1.14 },
  cold: { shadows: [0.92, 1.0, 1.1], highlights: [0.96, 1.0, 1.06], contrast: 1.18, color: 0.92 },
  noir: { shadows: [1, 1, 1], highlights: [1.02, 1, 0.96], contrast: 1.32, color: 0.08 },
};

export class Lens {
  constructor(renderer, [width, height], { grade, bars }) {
    Object.assign(this, { renderer, width, height });
    this.shot = new THREE.FramebufferTexture(width, height);
    this.shot.minFilter = this.shot.magFilter = THREE.NearestFilter;
    this.sum = new THREE.WebGLRenderTarget(width, height, { type: THREE.FloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    this.out = new THREE.WebGLRenderTarget(width, height, { depthBuffer: false });
    this.outline = new THREE.WebGLRenderTarget(width, height, { samples: 4 });
    this.alone = new THREE.Scene();
    this.alone.matrixWorldAutoUpdate = false;
    this.alone.overrideMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false, fog: false });
    // Light adds up, the numbers in a picture do not.
    this.add = new FullScreenQuad(new THREE.ShaderMaterial({
      depthTest: false, depthWrite: false, toneMapped: false, transparent: true, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendEquation: THREE.AddEquation,
      uniforms: { tShot: { value: this.shot }, tBody: { value: this.outline.texture }, uBody: { value: 0 }, uShare: { value: 1 } }, vertexShader: COVER,
      fragmentShader: "uniform sampler2D tShot, tBody; uniform float uShare, uBody; varying vec2 vUv; void main() { gl_FragColor = vec4(pow(texture2D(tShot, vUv).rgb, vec3(2.2)), uBody * texture2D(tBody, vUv).r) * uShare; }",
    }));
    const { shadows, highlights, contrast, color } = GRADES[grade] ?? GRADES.game;
    this.words = new THREE.CanvasTexture(new OffscreenCanvas(width, height));
    this.words.colorSpace = THREE.NoColorSpace;
    this.words.minFilter = this.words.magFilter = THREE.LinearFilter;
    this.words.generateMipmaps = false;
    this.words.premultiplyAlpha = true;
    this.develop = new FullScreenQuad(new THREE.ShaderMaterial({
      depthTest: false, depthWrite: false, toneMapped: false,
      uniforms: {
        tSum: { value: this.sum.texture }, tWords: { value: this.words }, uShadows: { value: new THREE.Vector3(...shadows) }, uHighlights: { value: new THREE.Vector3(...highlights) }, uContrast: { value: contrast }, uColor: { value: color },
        uGain: { value: 1 }, uKnock: { value: 0 }, uFlash: { value: 0 }, uFade: { value: 0 }, uSeed: { value: 0 }, uGhost: { value: new THREE.Vector4() }, uDot: { value: new THREE.Vector2(1 / width, 1 / height) }, uEdge: { value: grade === "game" ? 0.12 : 0.34 }, uBlood: { value: Number(grade !== "game") }, uWide: { value: width / height }, uBars: { value: bars > width / height ? (1 - width / height / bars) / 2 : 0 },
      },
      vertexShader: COVER,
      fragmentShader: `uniform sampler2D tSum, tWords; uniform vec3 uShadows, uHighlights; uniform vec4 uGhost; uniform vec2 uDot; uniform float uContrast, uColor, uGain, uKnock, uFlash, uFade, uSeed, uEdge, uWide, uBars, uBlood; varying vec2 vUv;
        vec3 at(vec2 uv) { return texture2D(tSum, uv).rgb; }
        void main() {
          vec2 off = vUv - 0.5;
          float round_ = dot(off * vec2(uWide, 1.0), off * vec2(uWide, 1.0));
          // A kill pulls the colors apart at the edges.
          vec2 apart = off * round_ * 0.016 * uKnock;
          vec3 c = vec3(at(vUv - apart).r, at(vUv).g, at(vUv + apart).b);
          c *= 1.0 + 0.16 * uKnock;
          c = pow(max(c, vec3(0.0)), vec3(1.0 / 2.2));
          // Dark shots are lifted from the shadows up, bright skies stay as they are.
          c = 1.0 - pow(1.0 - min(c, vec3(1.0)), vec3(uGain));
          float light = dot(c, vec3(0.2126, 0.7152, 0.0722));
          c = mix(vec3(light), c, uColor);
          c *= mix(uShadows, uHighlights, smoothstep(0.05, 0.85, light));
          vec3 s = clamp(c, 0.0, 1.0);
          vec3 bent = s * s * (3.0 - 2.0 * s);
          c = mix(c, bent, clamp((uContrast - 1.0) * 2.4, 0.0, 1.0));
          // Slow and close up, clouds of blood would glow red.
          float blood = smoothstep(0.68, 0.92, 1.0 - max(c.g, c.b) / max(c.r, 0.001)) * smoothstep(0.2, 0.6, c.r) * uBlood;
          c = mix(c, vec3(0.46, 0.03, 0.025) * c.r, blood * 0.9);
          c *= 1.0 - uEdge * smoothstep(0.18, 1.05, round_);
          // Someone behind a wall: their shape, brighter along its edge.
          if (uGhost.a > 0.0) {
            float here = texture2D(tSum, vUv).a, least = here, most = here;
            for (int step_ = 0; step_ < 12; step_++) {
              float turn_ = float(step_) * 0.5236;
              float near = texture2D(tSum, vUv + vec2(cos(turn_), sin(turn_)) * uDot * uWide * 1.1).a;
              least = min(least, near);
              most = max(most, near);
            }
            c = mix(c, uGhost.rgb, clamp(uGhost.a * (0.2 * here + 0.6 * (most - least)), 0.0, 1.0));
          }
          c = mix(c, vec3(1.0, 0.97, 0.92), uFlash);
          float grain = fract(sin(dot(gl_FragCoord.xy + uSeed, vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
          c += grain * 0.016;
          c *= uFade;
          vec4 words = texture2D(tWords, vUv);
          // Words stand behind the hero, except for the kills in the corner.
          words *= 1.0 - (uGhost.a > 0.0 ? 0.0 : 1.0) * smoothstep(0.1, 0.9, texture2D(tSum, vUv).a) * (1.0 - step(0.7, vUv.x) * step(0.7, vUv.y));
          c = c * (1.0 - words.a) + words.rgb;
          c *= step(uBars, vUv.y) * step(uBars, 1.0 - vUv.y);
          gl_FragColor = vec4(c, 1.0);
        }`,
    }));
  }

  open() {
    this.renderer.setRenderTarget(this.sum);
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.clear();
    this.renderer.setRenderTarget(null);
  }

  /** Adds what is on the canvas right now, and which part of it is `body`. */
  expose(share, body = null, camera = null) {
    const { renderer } = this;
    this.add.material.uniforms.uBody.value = Number(Boolean(body));
    if (body) {
      renderer.setRenderTarget(this.outline);
      renderer.setClearColor(0x000000, 1);
      renderer.clear();
      // Borrowed, not moved: it stays where it is on the stage.
      this.alone.children = [body];
      renderer.render(this.alone, camera);
      this.alone.children = [];
      renderer.setRenderTarget(null);
    }
    renderer.copyFramebufferToTexture(this.shot);
    this.add.material.uniforms.uShare.value = share;
    renderer.autoClear = false;
    renderer.setRenderTarget(this.sum);
    this.add.render(renderer);
    renderer.setRenderTarget(null);
    renderer.autoClear = true;
  }

  /** `words` is a canvas to lay over the picture, `effects` numbers from 0 to 1. */
  finish(words, { knock = 0, flash = 0, fade = 1, seed = 0, gain = 1, ghost = null }) {
    const { uniforms } = this.develop.material;
    this.words.image = words;
    this.words.needsUpdate = true;
    uniforms.uGain.value = gain;
    uniforms.uGhost.value.set(...(ghost ?? [0, 0, 0, 0]));
    Object.assign(uniforms.uKnock, { value: knock });
    Object.assign(uniforms.uFlash, { value: flash });
    Object.assign(uniforms.uFade, { value: fade });
    Object.assign(uniforms.uSeed, { value: seed });
    this.renderer.setRenderTarget(this.out);
    this.develop.render(this.renderer);
    this.renderer.setRenderTarget(null);
  }

  /** Puts the finished frame on the canvas, and gives that. */
  show() {
    this.renderer.setRenderTarget(null);
    this.develop.render(this.renderer);
    return this.renderer.domElement;
  }

  /** The finished frame, bottom row first. */
  async read() {
    const place = [this.out, 0, 0, this.width, this.height, new Uint8Array(this.width * this.height * 4)];
    // Waiting for the graphics card takes a timer, and those of a tab in the background hardly run.
    if (document.hidden) this.renderer.readRenderTargetPixels(...place);
    else await this.renderer.readRenderTargetPixelsAsync(...place);
    return place.at(-1);
  }

  /** How light the finished frame is, from 0 to 1. */
  async light() {
    const pixels = await this.read();
    let [sum, count] = [0, 0];
    for (let at = 0; at < pixels.length; at += 4 * 37) {
      sum += 0.2126 * pixels[at] + 0.7152 * pixels[at + 1] + 0.0722 * pixels[at + 2];
      count += 255;
    }
    return sum / count;
  }

  /** The finished frame as a picture to draw with. */
  async picture() {
    const { width, height } = this;
    const pixels = await this.read();
    const row = width * 4;
    const upright = new Uint8ClampedArray(pixels.length);
    for (let y = 0; y < height; y++) upright.set(pixels.subarray((height - 1 - y) * row, (height - y) * row), y * row);
    return createImageBitmap(new ImageData(upright, width, height));
  }
}
