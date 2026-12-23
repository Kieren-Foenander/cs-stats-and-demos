// Turns an exported map into one vertex buffer plus a description of how the
// game would draw it: every material's own settings, baked lighting, sky, fog
// and tone mapping. Textures are not touched, the site reads those from CS2.
import { closeSync, openSync, readSync } from "node:fs";
import { surroundings } from "../src/cs2/volumes.js";

const INCH = 0.0254;
/** What each vertex carries, in the order the file stores it. */
export const ATTRIBUTES = [
  ["position", Float32Array, 3], ["uv", Float32Array, 2], ["uv2", Float32Array, 2], ["normal", Int16Array, 3], ["frame", Int16Array, 4],
  ["light", Uint16Array, 2], ["paint", Uint8Array, 4], ["shade", Uint8Array, 4], ["tint", Uint8Array, 4],
];
const CELL = 2048;
const SIZES = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
const ARRAYS = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };

/** Reads geometry and materials without touching the pictures beside them. */
function openGlb(path) {
  const file = openSync(path);
  const head = Buffer.alloc(20);
  readSync(file, head, 0, 20, 0);
  const text = Buffer.alloc(head.readUInt32LE(12));
  readSync(file, text, 0, text.length, 20);
  const gltf = JSON.parse(text);
  const chunk = Buffer.alloc(8);
  readSync(file, chunk, 0, 8, 20 + text.length);
  const body = Buffer.from(new ArrayBuffer(chunk.readUInt32LE(0)));
  readSync(file, body, 0, body.length, 28 + text.length);
  closeSync(file);
  const read = (index) => {
    if (index === undefined) return null;
    const accessor = gltf.accessors[index];
    const view = gltf.bufferViews[accessor.bufferView];
    const Type = ARRAYS[accessor.componentType];
    const width = SIZES[accessor.type];
    const start = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
    const packed = width * Type.BYTES_PER_ELEMENT;
    if (!view.byteStride || view.byteStride === packed) return new Type(body.buffer, start, accessor.count * width);
    const out = new Type(accessor.count * width);
    for (let item = 0; item < accessor.count; item++) {
      out.set(new Type(body.buffer, start + item * view.byteStride, width), item * width);
    }
    return out;
  };
  return { gltf, read };
}

export function exportWorld(path, lighting) {
  const { gltf, read } = openGlb(path);
  const materials = [];
  const materialIndex = new Map();
  const slot = (material) => {
    const vmat = material?.extras?.vmat;
    if (!vmat || /\/tools\//.test(vmat.Name)) return null;
    // Exported once per tint; the tint travels with the vertices instead.
    if (!materialIndex.has(vmat.Name)) {
      materialIndex.set(vmat.Name, materials.length);
      materials.push({
        name: vmat.Name, shader: vmat.ShaderName.replace(".vfx", ""),
        params: { ...vmat.IntParams, ...vmat.FloatParams, ...vmat.VectorParams }, textures: vmat.TextureParams ?? {},
      });
    }
    return materialIndex.get(vmat.Name);
  };

  const parts = [];
  const visit = (index, parent) => {
    const node = gltf.nodes[index];
    const matrix = multiply(parent, localMatrix(node));
    if (node.mesh !== undefined && node.skin === undefined) {
      for (const primitive of gltf.meshes[node.mesh].primitives) {
        const material = slot(gltf.materials[primitive.material]);
        if (material !== null && (primitive.mode ?? 4) === 4) parts.push({ node, matrix, primitive, material });
      }
    }
    for (const child of node.children ?? []) visit(child, matrix);
  };
  for (const root of gltf.scenes[gltf.scene ?? 0].nodes) visit(root, IDENTITY);

  // Pieces share big vertex lists, so each keeps only the ones it draws.
  const places = new Map();
  for (const part of parts) {
    const indices = read(part.primitive.indices);
    const known = places.get(part.primitive.indices);
    if (known) {
      Object.assign(part, known);
      continue;
    }
    const seen = new Int32Array(gltf.accessors[part.primitive.attributes.POSITION].count).fill(-1);
    const used = [];
    const order = new Uint32Array(indices.length);
    for (let index = 0; index < indices.length; index++) {
      const vertex = indices[index];
      if (seen[vertex] < 0) seen[vertex] = used.push(vertex) - 1;
      order[index] = seen[vertex];
    }
    Object.assign(part, { used, order });
    places.set(part.primitive.indices, { used, order });
  }
  const total = parts.reduce((sum, { used }) => sum + used.length, 0);
  const out = Object.fromEntries(ATTRIBUTES.map(([name, Type, width]) => [name, new Type(total * width)]));
  const groups = new Map();
  let base = 0;
  for (const { node, matrix, primitive, material, used, order: indices } of parts) {
    const { attributes } = primitive;
    const position = read(attributes.POSITION);
    const normal = read(attributes.NORMAL);
    const tangent = read(attributes.TANGENT);
    const uv = read(attributes.TEXCOORD_0);
    const channels = lightmapChannel(node, attributes, read);
    const paint = read(attributes._TEXCOORD_4);
    const color = read(attributes.COLOR_0);
    const tint = gltf.materials[primitive.material].pbrMetallicRoughness?.baseColorFactor ?? [1, 1, 1, 1];
    const tintBytes = tint.map((value, channel) => Math.round(255 * (channel < 3 ? toGamma(value) : value)));
    const count = used.length;
    const [a, b, c, , d, e, f, , g, h, i, , tx, ty, tz] = matrix;
    const mirrored = a * (e * i - f * h) - d * (b * i - c * h) + g * (b * f - c * e) < 0;
    const turn = (x, y, z) => {
      const [u, v, w] = [a * x + d * y + g * z, b * x + e * y + h * z, c * x + f * y + i * z];
      const length = Math.hypot(u, v, w) || 1;
      return [u / length, v / length, w / length];
    };
    for (let place = 0; place < count; place++) {
      const vertex = used[place];
      const at = base + place;
      const [x, y, z] = [position[vertex * 3], position[vertex * 3 + 1], position[vertex * 3 + 2]];
      out.position[at * 3] = a * x + d * y + g * z + tx;
      out.position[at * 3 + 1] = b * x + e * y + h * z + ty;
      out.position[at * 3 + 2] = c * x + f * y + i * z + tz;
      if (normal) {
        const n = turn(normal[vertex * 3], normal[vertex * 3 + 1], normal[vertex * 3 + 2]);
        for (let axis = 0; axis < 3; axis++) out.normal[at * 3 + axis] = Math.round(n[axis] * 32767);
      }
      if (tangent) {
        const t = turn(tangent[vertex * 4], tangent[vertex * 4 + 1], tangent[vertex * 4 + 2]);
        for (let axis = 0; axis < 3; axis++) out.frame[at * 4 + axis] = Math.round(t[axis] * 32767);
        out.frame[at * 4 + 3] = tangent[vertex * 4 + 3] * (mirrored ? -1 : 1) < 0 ? -32767 : 32767;
      }
      for (let axis = 0; axis < 2; axis++) {
        if (uv) out.uv[at * 2 + axis] = uv[vertex * 2 + axis];
        if (channels.second) out.uv2[at * 2 + axis] = channels.second[vertex * 2 + axis];
        if (channels.light) out.light[at * 2 + axis] = Math.round(clamp(channels.light[vertex * 2 + axis]) * 65535);
      }
      for (let channel = 0; channel < 4; channel++) {
        out.paint[at * 4 + channel] = paint ? Math.round(clamp(paint[vertex * 4 + channel]) * 255) : channel === 3 ? 255 : 0;
        out.shade[at * 4 + channel] = color ? color[vertex * 4 + channel] : 255;
        out.tint[at * 4 + channel] = tintBytes[channel];
      }
    }

    // A placed prop is lit as one object, merged pieces of the map by where they are.
    const placed = node.matrix || node.translation;
    let whole = null;
    if (placed) {
      const middle = [0, 1, 2].map((axis) => {
        let [low, high] = [Infinity, -Infinity];
        for (let vertex = 0; vertex < count; vertex++) {
          const value = out.position[(base + vertex) * 3 + axis];
          low = Math.min(low, value);
          high = Math.max(high, value);
        }
        return (low + high) / 2;
      });
      whole = surroundings(source(middle), lighting);
    }
    let last = null;
    let lastKey = null;
    for (let index = 0; index < indices.length; index += 3) {
      const corners = [indices[index], indices[index + (mirrored ? 2 : 1)], indices[index + (mirrored ? 1 : 2)]].map((vertex) => vertex + base);
      const middle = [0, 1, 2].map((axis) => corners.reduce((sum, vertex) => sum + out.position[vertex * 3 + axis], 0) / 3);
      const at = source(middle);
      const near = whole ?? surroundings(at, lighting);
      // Merged pieces without a place in the lightmap all point at its corner.
      const mode = channels.light && corners.some((vertex) => out.light[vertex * 2] || out.light[vertex * 2 + 1]) ? "lightmap" : "probe";
      const key = [material, mode, near.cubemap, mode === "probe" ? near.probe : -1, Math.floor(at[0] / CELL), Math.floor(at[1] / CELL)].join();
      if (key !== lastKey) {
        lastKey = key;
        last = groups.get(key);
        if (!last) {
          last = { material, lightmap: mode === "lightmap", cubemap: near.cubemap, probe: near.probe, indices: [], shadow: true };
          groups.set(key, last);
        }
      }
      last.indices.push(...corners);
    }
    base += count;
  }

  const drawn = [...groups.values()].sort((x, y) => x.material - y.material);
  const order = new Uint32Array(drawn.reduce((sum, group) => sum + group.indices.length, 0));
  let start = 0;
  const described = drawn.map(({ indices, material, lightmap, cubemap, probe }) => {
    order.set(indices, start);
    const low = [Infinity, Infinity, Infinity];
    const high = [-Infinity, -Infinity, -Infinity];
    for (const vertex of indices) {
      for (let axis = 0; axis < 3; axis++) {
        const value = out.position[vertex * 3 + axis];
        low[axis] = Math.min(low[axis], value);
        high[axis] = Math.max(high[axis], value);
      }
    }
    const entry = { material, lightmap, cubemap, probe, start, count: indices.length, low: low.map(round), high: high.map(round) };
    start += indices.length;
    return entry;
  });
  return {
    description: { vertices: total, materials, groups: described, lighting },
    buffers: [...ATTRIBUTES.map(([name]) => out[name]), order].map((list) => padded(list)),
  };
}

/** Lists of floats have to start on a multiple of four. */
function padded(list) {
  const bytes = Buffer.from(list.buffer);
  return bytes.length % 4 ? Buffer.concat([bytes, Buffer.alloc(4 - (bytes.length % 4))]) : bytes;
}

/**
 * Which texture coordinates address the baked lightmap. The game keeps them
 * last; pieces lit by probes instead say so in their name.
 */
function lightmapChannel(node, attributes, read) {
  const [first, last] = [read(attributes.TEXCOORD_1), read(attributes.TEXCOORD_2)];
  const merged = !node.matrix && !node.translation && !/_lp\d+/.test(node.name ?? "");
  if (last) return { second: first, light: merged ? last : null };
  if (first && merged && first.every((value) => value > -0.001 && value < 1.001)) return { second: null, light: first };
  return { second: first, light: null };
}

/** What the level designers placed: lights, fog, sky and so on. */
export function readEntities(text) {
  return text.split("m_connections").slice(1).map((part) => {
    const values = {};
    for (const [, key, value] of part.matchAll(/^\s*([\w.]+) = (.+)$/gm)) values[key] ??= parse(value);
    return values;
  });
}

/**
 * Where a map keeps its distant scenery: a small map of its own, seen by a
 * camera that moves `scale` times slower than you do.
 */
export const backdropName = (entities) => entities.find(({ classname, targetMapName }) => classname === "skybox_reference" && targetMapName)?.targetMapName.replace(/^maps\/|\.vmap$/g, "");
export function backdropView(entities) {
  const { origin = [0, 0, 0], scale = 1 } = entities.find(({ classname }) => classname === "sky_camera") ?? {};
  return { origin, scale };
}

/** Lighting, sky, fog and exposure as the level designers set them. */
export async function readLighting(entities, describe, distant = []) {
  const enabled = (list, name) => list.filter((entity) => entity.classname === name && entity.StartDisabled !== true);
  const all = (name) => enabled(entities, name);
  const [sun] = all("light_environment");
  // The sky you see belongs to the distant scenery; the map's own only lights it.
  const [sky] = [...enabled(distant, "env_sky"), ...all("env_sky")];
  const [gradient] = all("env_gradient_fog");
  const [cubemapFog] = all("env_cubemap_fog");
  const post = all("post_processing_volume").sort((a, b) => Number(b.master ?? 0) - Number(a.master ?? 0))[0];
  const volume = (entity) => ({
    origin: entity.origin, yaw: ((entity.angles?.[1] ?? 0) * Math.PI) / 180, low: entity.box_mins, high: entity.box_maxs,
    level: entity.indoor_outdoor_level ?? 0,
    size: entity.box_maxs.reduce((product, value, axis) => product * (value - entity.box_mins[axis]), 1),
  });
  const combined = all("env_combined_light_probe_volume");
  const cubemaps = [...combined, ...all("env_cubemap_box"), ...all("env_cubemap")]
    .filter((entity) => entity.box_mins && entity.array_index !== undefined)
    .map((entity) => ({ ...volume(entity), layer: entity.array_index }));
  const probes = [...combined, ...all("env_light_probe_volume")]
    .filter((entity) => entity.box_mins && entity.light_probe_size_x)
    .map((entity) => ({
      ...volume(entity),
      count: ["x", "y", "z"].map((axis) => entity[`light_probe_size_${axis}`]),
      atlas: ["x", "y", "z"].map((axis) => entity[`light_probe_atlas_${axis}`] ?? entity[`light_probe_atlas_${axis.toUpperCase()}`]),
    }));
  const named = cubemapFog && [...entities, ...distant].find((entity) => entity.classname === "env_sky" && entity.targetname === cubemapFog.cubemapfogskyentity);
  const haze = Number(cubemapFog?.cubemapfogsource) === 2 ? { skyname: cubemapFog.cubemapfogskymaterial, angles: cubemapFog.angles } : (named ?? sky);
  const describeSky = async (entity) => {
    const material = entity?.skyname && await describe.material(entity.skyname);
    return material ? {
      texture: material.texture, yaw: entity.angles?.[1] ?? 0, tint: (entity.tint_color ?? [255, 255, 255]).map((value) => toLinear(value / 255)),
      brightness: (entity.brightnessscale ?? 1) * 2 ** material.bias,
    } : null;
  };
  return {
    sun: sun && {
      color: sun.color.map((value) => value / 255), brightness: sun.brightness * (sun.brightnessscale ?? 1), angles: sun.angles, channel: Number(sun.bakedshadowindex ?? 0),
    },
    sky: await describeSky(sky),
    gradientFog: gradient && {
      color: gradient.fogcolor.map((value) => value / 255), strength: gradient.fogstrength ?? 1, opacity: gradient.fogmaxopacity ?? 1,
      start: gradient.fogstart, end: gradient.fogend, falloff: gradient.fogfalloffexponent,
      height: gradient.heightfog ? [gradient.fogstartheight, gradient.fogendheight, gradient.fogverticalexponent] : null,
    },
    cubemapFog: cubemapFog && {
      sky: await describeSky(haze),
      start: cubemapFog.cubemapfogstartdistance, end: cubemapFog.cubemapfogenddistance, falloff: cubemapFog.cubemapfogfalloffexponent,
      lodBias: cubemapFog.cubemapfoglodbiase, opacity: cubemapFog.cubemapfogmaxopacity ?? 1,
      height: cubemapFog.cubemapheightfog ? [cubemapFog.cubemapfogheightstart, cubemapFog.cubemapfogheightend, cubemapFog.cubemapfogheightexponent] : null,
    },
    exposure: post?.enableexposure ? [post.minexposure, post.maxexposure] : [1, 1],
    grade: post?.postprocessing ? await describe.grade(post.postprocessing) : null,
    cubemaps,
    probes,
  };
}

/** Tone curve and colour table out of a post processing file. */
export function readGrade(text) {
  const number = (name) => Number(text.match(new RegExp(`${name} = (\\S+)`))?.[1]);
  const curve = ["ExposureBias", "ShoulderStrength", "LinearStrength", "LinearAngle", "ToeStrength", "ToeNum", "ToeDenom", "WhitePoint"].map((name) => number(`m_fl${name}`));
  const table = text.match(/m_colorCorrectionVolumeData =\s*#\[([^\]]*)\]/)?.[1].trim();
  const size = number("m_nColorCorrectionVolumeDim");
  return {
    curve: curve.every(Number.isFinite) ? curve : null,
    bloom: number("m_flScreenBloomStrength") || 0,
    table: table ? { size: size || 32, data: Buffer.from(table.replace(/\s+/g, ""), "hex").toString("base64") } : null,
  };
}

export function readSky(text) {
  const value = (name) => Number(text.match(new RegExp(`m_name = "${name}"\\s*m_flValue = (\\S+)`))?.[1] ?? 0);
  return {
    texture: text.match(/m_name = "g_tSkyTexture"\s*m_pValue = resource:"([^"]+)"/)?.[1],
    bias: value("g_flBrightnessExposureBias") + value("g_flRenderOnlyExposureBias"),
  };
}

function parse(value) {
  const text = value.trim().replace(/^resource(_name)?:/, "");
  if (text === "true" || text === "false") return text === "true";
  if (text.startsWith("[")) return text.slice(1, -1).split(",").map(Number);
  if (text.startsWith('"')) {
    const inner = text.slice(1, -1);
    if (/^-?[\d.]+( -?[\d.]+)+$/.test(inner)) return inner.split(" ").map(Number);
    return inner !== "" && Number.isFinite(Number(inner)) ? Number(inner) : inner;
  }
  return Number(text);
}

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function localMatrix({ matrix, translation: [x, y, z] = [0, 0, 0], rotation: [i, j, k, w] = [0, 0, 0, 1], scale: [a, b, c] = [1, 1, 1] }) {
  return matrix ?? [
    (1 - 2 * (j * j + k * k)) * a, 2 * (i * j + k * w) * a, 2 * (i * k - j * w) * a, 0,
    2 * (i * j - k * w) * b, (1 - 2 * (i * i + k * k)) * b, 2 * (j * k + i * w) * b, 0,
    2 * (i * k + j * w) * c, 2 * (j * k - i * w) * c, (1 - 2 * (i * i + j * j)) * c, 0,
    x, y, z, 1,
  ];
}

function multiply(a, b) {
  const out = new Array(16);
  for (let column = 0; column < 4; column++) {
    for (let row = 0; row < 4; row++) {
      out[column * 4 + row] = [0, 1, 2, 3].reduce((sum, k) => sum + a[k * 4 + row] * b[column * 4 + k], 0);
    }
  }
  return out;
}

/** Exported metres (y up) back to the game's inches (z up). */
const source = ([x, y, z]) => [z / INCH, x / INCH, y / INCH];
const clamp = (value) => Math.min(1, Math.max(0, value));
const round = (value) => Math.round(value * 1000) / 1000;
const toLinear = (value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
const toGamma = (value) => (value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055);
