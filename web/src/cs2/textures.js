// Puts CS2's own compressed textures on the graphics card as they are. The
// local server reads them out of the game's archives.
import * as THREE from "three";
import { download } from "./download.js";

const HEADER = 32;
const FORMATS = {
  1: { block: 8, s3tc: ["COMPRESSED_RGBA_S3TC_DXT1_EXT", "COMPRESSED_SRGB_ALPHA_S3TC_DXT1_EXT"] },
  2: { block: 16, s3tc: ["COMPRESSED_RGBA_S3TC_DXT5_EXT", "COMPRESSED_SRGB_ALPHA_S3TC_DXT5_EXT"] },
  4: { pixel: 4 },
  10: { pixel: 8 },
  19: { block: 16, bptc: ["COMPRESSED_RGB_BPTC_UNSIGNED_FLOAT_EXT", "COMPRESSED_RGB_BPTC_UNSIGNED_FLOAT_EXT"] },
  20: { block: 16, bptc: ["COMPRESSED_RGBA_BPTC_UNORM_EXT", "COMPRESSED_SRGB_ALPHA_BPTC_UNORM_EXT"] },
  21: { block: 16, rgtc: ["COMPRESSED_RED_GREEN_RGTC2_EXT", "COMPRESSED_RED_GREEN_RGTC2_EXT"] },
  27: { block: 8, rgtc: ["COMPRESSED_RED_RGTC1_EXT", "COMPRESSED_RED_RGTC1_EXT"] },
  28: { pixel: 4, swap: true },
  // Numbers of materials, which mean nothing halfway between two.
  33: { pixel: 1, exact: true },
};

/** Milliseconds that things nothing shows are kept, because the next round shows much of the same. */
export const KEPT = 8000;
/** What a graphics card takes in about a millisecond. */
const BYTES = 1.3e6;

export class Textures {
  /** With `turns`, textures wait for theirs before they go to the graphics card. */
  constructor(renderer, map, turns) {
    this.renderer = renderer;
    this.map = map;
    this.turns = turns;
    this.gl = renderer.getContext();
    this.cache = new Map();
    this.lent = new Map();
    this.waiting = [];
    this.active = 0;
    const need = (name) => {
      const extension = this.gl.getExtension(name);
      if (!extension) throw new Error("This browser cannot read CS2's texture formats. Turn on hardware acceleration.");
      return extension;
    };
    this.extensions = {
      bptc: need("EXT_texture_compression_bptc"), rgtc: need("EXT_texture_compression_rgtc"),
      s3tc: { ...constants(need("WEBGL_compressed_texture_s3tc")), ...constants(need("WEBGL_compressed_texture_s3tc_srgb")) },
    };
    this.anisotropy = need("EXT_texture_filter_anisotropic");
  }

  /** One texture. `color` ones are stored gamma encoded. */
  get(name, { color = false, largest = 2048, clamp = false, repeat = false } = {}) {
    const key = keyOf(name, { color, largest, clamp });
    if (!this.cache.has(key)) this.cache.set(key, this.load(name, { color, largest, clamp, repeat }));
    return this.cache.get(key);
  }

  /** For someone who gives all they `get` this way `back`. What nobody has any more goes. */
  lend() {
    const keys = [];
    return {
      get: (name, options) => {
        const key = keyOf(name, options);
        keys.push(key);
        this.lent.set(key, (this.lent.get(key) ?? 0) + 1);
        return this.get(name, options);
      },
      back: () => setTimeout(() => keys.forEach((key) => this.settle(key)), KEPT),
    };
  }

  settle(key) {
    const others = this.lent.get(key) - 1;
    this.lent.set(key, others);
    if (others) return;
    const loading = this.cache.get(key);
    this.cache.delete(key);
    loading?.then((texture) => this.remove(texture), () => {});
  }

  /** One of the caller's own, to `remove` after use. */
  async load(name, { largest, ...options }) {
    const data = await this.fetch(name, largest);
    await this.turns?.next(data.mips.reduce((sum, { bytes }) => sum + bytes.length, 0) / BYTES);
    return this.upload(data, options);
  }

  handle(texture) {
    return this.renderer.properties.get(texture).__webglTexture;
  }

  /** Puts another picture behind a texture, and gives back the one before. */
  swap(texture, handle) {
    const before = this.handle(texture);
    this.renderer.properties.get(texture).__webglTexture = handle;
    return before;
  }

  remove(texture) {
    this.gl.deleteTexture(this.handle(texture));
  }

  /** Browsers stall when hundreds of large requests are open at once. */
  async fetch(name, largest) {
    if (this.active >= 12) await new Promise((next) => this.waiting.push(next));
    this.active++;
    try {
      return parse(await download(`/api/texture/${this.map}/${largest}/${name}`));
    } finally {
      this.active--;
      this.waiting.shift()?.();
    }
  }

  format({ format }, color) {
    const { gl, extensions } = this;
    const kind = FORMATS[format];
    for (const family of ["bptc", "rgtc", "s3tc"]) {
      if (kind[family]) return { internal: extensions[family][kind[family][color ? 1 : 0]] };
    }
    if (format === 10) return { internal: gl.RGBA16F, type: gl.HALF_FLOAT };
    if (format === 33) return { internal: gl.R8, type: gl.UNSIGNED_BYTE, layout: gl.RED };
    return { internal: color ? gl.SRGB8_ALPHA8 : gl.RGBA8, type: gl.UNSIGNED_BYTE };
  }

  upload(data, { color = false, clamp = false, repeat = false } = {}) {
    const { gl } = this;
    const target = data.cube ? gl.TEXTURE_CUBE_MAP : data.volume ? gl.TEXTURE_3D : gl.TEXTURE_2D;
    const texture = gl.createTexture();
    const state = this.renderer.state;
    state.activeTexture(gl.TEXTURE0);
    state.bindTexture(target, texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    const { internal, type, layout = gl.RGBA } = this.format(data, color);
    // Told the whole size at once, the driver takes less memory than when mips come one by one.
    if (data.volume) gl.texStorage3D(target, data.mips.length, internal, data.width, data.height, data.depth);
    else gl.texStorage2D(target, data.mips.length, internal, data.width, data.height);
    const send = (face, level, width, height, depth, bytes) => {
      if (data.volume) {
        if (type) gl.texSubImage3D(face, level, 0, 0, 0, width, height, depth, gl.RGBA, type, bytes);
        else gl.compressedTexSubImage3D(face, level, 0, 0, 0, width, height, depth, internal, bytes);
      } else if (type) gl.texSubImage2D(face, level, 0, 0, width, height, layout, type, type === gl.HALF_FLOAT ? new Uint16Array(bytes.slice().buffer) : bytes);
      else gl.compressedTexSubImage2D(face, level, 0, 0, width, height, internal, bytes);
    };
    data.mips.forEach(({ width, height, depth, bytes }, level) => {
      if (!data.cube) return send(target, level, width, height, depth, bytes);
      const face = bytes.length / 6;
      for (let side = 0; side < 6; side++) send(gl.TEXTURE_CUBE_MAP_POSITIVE_X + side, level, width, height, 1, bytes.subarray(side * face, (side + 1) * face));
    });
    const wrap = !repeat && (clamp || data.cube || data.volume) ? gl.CLAMP_TO_EDGE : gl.REPEAT;
    gl.texParameteri(target, gl.TEXTURE_MAX_LEVEL, data.mips.length - 1);
    gl.texParameteri(target, gl.TEXTURE_WRAP_S, wrap);
    gl.texParameteri(target, gl.TEXTURE_WRAP_T, wrap);
    if (data.volume) gl.texParameteri(target, gl.TEXTURE_WRAP_R, wrap);
    const between = FORMATS[data.format].exact ? gl.NEAREST : gl.LINEAR;
    gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, between);
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, data.mips.length > 1 ? gl.LINEAR_MIPMAP_LINEAR : between);
    if (target === gl.TEXTURE_2D && !clamp) gl.texParameterf(target, this.anisotropy.TEXTURE_MAX_ANISOTROPY_EXT, 8);
    state.unbindTexture();
    return this.adopt(texture, data);
  }

  /** Hands a finished texture to three.js, which then only has to bind it. */
  adopt(texture, { cube, volume, skipped, average = [0.5, 0.5, 0.5], format, width, height, depth }) {
    const wrapper = cube ? new THREE.CubeTexture() : volume ? new THREE.Data3DTexture() : new THREE.Texture();
    const properties = this.renderer.properties.get(wrapper);
    properties.__webglTexture = texture;
    properties.__webglInit = true;
    wrapper.version = 0;
    wrapper.userData = { average, single: format === 27, twoChannel: format === 21, size: [width, height, depth], skipped };
    return wrapper;
  }

  /** The map's reflection probes come as one file, one cube each. */
  async cubes(name) {
    const data = await this.fetch(name, 256);
    return Array.from({ length: data.depth }, (_, layer) => this.upload({
      ...data, depth: 1, volume: false,
      mips: data.mips.map((mip) => {
        const size = mip.bytes.length / data.depth;
        return { ...mip, bytes: mip.bytes.subarray(layer * size, (layer + 1) * size) };
      }),
    }));
  }

  dispose() {
    for (const loading of this.cache.values()) {
      loading.then((texture) => this.remove(texture), () => {});
    }
  }
}

const keyOf = (name, { color = false, largest = 2048, clamp = false } = {}) => [name, color, clamp, largest].join();

function parse(buffer) {
  const view = new DataView(buffer);
  const format = view.getUint8(0);
  const kind = view.getUint8(1);
  const [width, height, depth] = [4, 8, 12].map((at) => view.getUint32(at, true));
  const average = [16, 20, 24].map((at) => view.getFloat32(at, true)).map((value) => (Number.isFinite(value) ? value : 0.5));
  const [cube, volume, skipped] = [Boolean(kind & 1), Boolean(kind & 2), kind >> 2];
  const { block, pixel, swap } = FORMATS[format];
  const mips = [];
  let at = HEADER;
  for (let level = 0; level < view.getUint16(2, true); level++) {
    const size = { width: Math.max(1, width >> level), height: Math.max(1, height >> level), depth: volume ? Math.max(1, depth >> level) : depth };
    const plane = block ? Math.ceil(size.width / 4) * Math.ceil(size.height / 4) * block : size.width * size.height * pixel;
    const length = plane * size.depth * (cube ? 6 : 1);
    const bytes = new Uint8Array(buffer, at, length);
    if (swap) for (let index = 0; index < length; index += 4) [bytes[index], bytes[index + 2]] = [bytes[index + 2], bytes[index]];
    mips.push({ ...size, bytes });
    at += length;
  }
  return { format, cube, volume, skipped, width, height, depth, average, mips };
}

/** Extension constants live on the prototype, which spreading would miss. */
function constants(extension) {
  const values = {};
  for (const key in extension) values[key] = extension[key];
  return values;
}
