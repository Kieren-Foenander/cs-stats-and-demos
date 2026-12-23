// Paints weapon finishes and gloves with the game's own shaders, once per item,
// into textures that the ordinary materials then use.
import * as THREE from "three";
import { compose, variantOf } from "./composite.js";
import { Textures } from "./textures.js";

const QUAD = new THREE.BufferGeometry();
QUAD.setIndex([0, 1, 2, 2, 1, 3]);
for (const name of ["vPositionSs", "vTexCoord", "vTextureCoords"]) QUAD.setAttribute(name, new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), 2));
QUAD.setAttribute("vColor", new THREE.BufferAttribute(new Float32Array(16).fill(1), 4));

/** Which of the textures it paints are colors; the others hold plain values. */
const COLORS = new Set(["g_tColor"]);
/** How many pixels of one are painted in a go, and about how many milliseconds that takes. */
const STRIP = 2 ** 19;
const PAINTING = 6;
/** How many are painted side by side; what goes into them takes far more memory than they do. */
const LANES = 3;
/** Milliseconds that paint nothing shows is kept. */
const KEPT = 8000;

export class Finishes {
  /** `book` is what the export made of the game's recipes: looks.json. */
  constructor(renderer, map, book, turns) {
    Object.assign(this, { renderer, map, book, turns });
    this.busy = 0;
    this.waiting = [];
    this.programs = new Map();
    this.painted = new Map();
    this.plain = new Map();
    this.camera = new THREE.Camera();
  }

  /**
   * The material of a painted item, in place of the plain one it came with.
   * Materials that take no paint, such as lenses, come back as they are. Give
   * others back with `release` when nothing shows them any more.
   */
  async paint(source, { recipe, seed, wear }, size) {
    const attributes = this.book.targets[source.name];
    if (!attributes || !this.book.recipes[recipe]) return source;
    const key = [source.name, recipe, seed, wear, size].join();
    if (!this.painted.has(key)) {
      const work = this.make(source, attributes, recipe, { seed, wear }, size);
      work.catch(() => this.painted.delete(key));
      this.painted.set(key, { work, users: 0 });
    }
    const entry = this.painted.get(key);
    entry.users++;
    return { ...(await entry.work), key };
  }

  /** Paint stays a moment longer, because the next round shows much of the same. */
  release(key) {
    const entry = this.painted.get(key);
    if (!entry || --entry.users) return;
    setTimeout(() => {
      if (!entry.users && this.painted.get(key) === entry) this.remove(key);
    }, KEPT);
  }

  remove(key) {
    const { work } = this.painted.get(key);
    this.painted.delete(key);
    work.then(({ textures }) => {
      for (const texture of Object.values(textures)) texture.userData?.target?.dispose();
    }, () => {});
  }

  async make(source, attributes, recipe, item, size) {
    if (this.busy >= LANES) await new Promise((next) => this.waiting.push(next));
    else this.busy++;
    // The patterns and masks that go into a finish are only needed to paint it.
    const textures = new Textures(this.renderer, this.map, this.turns);
    try {
      const { textures: wanted, params } = compose(this.book, recipe, { params: { ...source.params, ...source.textures }, attributes }, item);
      const made = { ...source, params: { ...source.params }, textures: { ...source.textures } };
      for (const [name, value] of Object.entries(params)) made[name.startsWith("g_t") ? "textures" : "params"][name] = Array.isArray(value) && value.length === 1 ? value[0] : value;
      await Promise.all(wanted.map(async (texture) => {
        made.textures[texture.name] = await this.run(texture, size, textures);
      }));
      return made;
    } finally {
      textures.dispose();
      const next = this.waiting.shift();
      if (next) next();
      else this.busy--;
    }
  }

  program(shader, params) {
    const { vs, ps } = this.book.shaders[shader];
    const [vertex, fragment] = [vs, ps].map((stage) => variantOf(stage, params).id);
    const key = [shader, vertex, fragment].join();
    if (!this.programs.has(key)) {
      const parts = [vs.programs[vertex], ps.programs[fragment]];
      const inputs = { ...parts[0].inputs, ...parts[1].inputs };
      const material = new THREE.RawShaderMaterial({
        glslVersion: THREE.GLSL3, vertexShader: parts[0].text, fragmentShader: parts[1].text, depthTest: false, depthWrite: false, blending: THREE.NoBlending,
        uniforms: {
          stored: { value: false },
          ...Object.fromEntries(Object.keys(inputs).map((name) => [`p_${name}`, { value: new THREE.Vector4() }])),
          ...Object.fromEntries(Object.keys(parts[1].textures).map((name) => [name, { value: null }])),
        },
      });
      const quad = new THREE.Mesh(QUAD, material);
      quad.frustumCulled = false;
      this.programs.set(key, { quad, inputs, textures: parts[1].textures, ready: this.renderer.compileAsync(quad, this.camera) });
    }
    return this.programs.get(key);
  }

  async run({ name, shader, params }, size, textures) {
    const program = this.program(shader, params);
    const [maps] = await Promise.all([
      Promise.all(Object.entries(program.textures).map(async ([slot, about]) => [slot, await (about.layers ? this.stack(about, params, size, textures) : this.input(params[slot], about, size, textures))])),
      program.ready,
    ]);
    const color = COLORS.has(name);
    const target = new THREE.WebGLRenderTarget(size, size, {
      colorSpace: color ? THREE.SRGBColorSpace : THREE.NoColorSpace, depthBuffer: false, generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, anisotropy: 8,
    });
    target.scissorTest = true;
    const rows = Math.min(size, STRIP / size);
    for (let row = 0; row < size; row += rows) {
      await this.turns.next(PAINTING);
      // Others may have painted with the same program in the meantime.
      const { uniforms } = program.quad.material;
      uniforms.stored.value = !color;
      for (const [slot, otherwise] of Object.entries(program.inputs)) uniforms[`p_${slot}`].value.fromArray([...[params[slot] ?? otherwise].flat().map(Number), 0, 0, 0]);
      for (const [slot, texture] of maps) uniforms[slot].value = texture;
      target.scissor.set(0, row, size, rows);
      target.texture.generateMipmaps = row + rows >= size;
      this.draw(program.quad, target);
    }
    for (const [, texture] of maps) texture.userData.stack?.dispose();
    target.texture.userData = { average: [0.5, 0.5, 0.5], target };
    return target.texture;
  }

  draw(quad, target, layer) {
    const before = this.renderer.getRenderTarget();
    this.renderer.setRenderTarget(target, layer);
    this.renderer.render(quad, this.camera);
    this.renderer.setRenderTarget(before);
  }

  /** Several textures as the layers of one. */
  async stack({ layers, ...about }, params, size, textures) {
    const images = await Promise.all(layers.map((name) => this.input(params[name], about, size, textures)));
    const target = new THREE.WebGLArrayRenderTarget(size, size, images.length, {
      colorSpace: about.color ? THREE.SRGBColorSpace : THREE.NoColorSpace, depthBuffer: false, generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping,
    });
    this.copy ??= new THREE.Mesh(QUAD, new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false, uniforms: { image: { value: null } },
      vertexShader: "in vec2 vTexCoord; out vec2 at; void main() { at = vTexCoord; gl_Position = vec4(vTexCoord * 2.0 - 1.0, 0.0, 1.0); }",
      fragmentShader: "precision highp float; uniform sampler2D image; in vec2 at; out vec4 color; void main() { color = texture(image, at); }",
    }));
    this.copy.frustumCulled = false;
    await this.turns.next(PAINTING);
    images.forEach((image, layer) => {
      target.texture.generateMipmaps = layer === images.length - 1;
      this.copy.material.uniforms.image.value = image;
      this.draw(this.copy, target, layer);
    });
    target.texture.userData = { stack: target };
    return target.texture;
  }

  async input(name, { color, plain }, size, textures) {
    const texture = name && (await textures.get(name, { color, largest: size }).catch(() => null));
    if (texture) return texture;
    const key = plain.join();
    if (!this.plain.has(key)) {
      const single = new THREE.DataTexture(new Uint8Array(plain.map((value) => value * 255)), 1, 1);
      single.needsUpdate = true;
      this.plain.set(key, single);
    }
    return this.plain.get(key);
  }

  dispose() {
    for (const key of [...this.painted.keys()]) this.remove(key);
    for (const { quad } of this.programs.values()) quad.material.dispose();
    for (const single of this.plain.values()) single.dispose();
    this.copy?.material.dispose();
  }
}
