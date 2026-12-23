// Which pieces of a map can be seen from where, taken from the visibility CS2
// works out for every map, so that the site does not draw what walls hide.
// The file's layout follows ValveResourceFormat (MIT), see src/cs2.
import { readFileSync } from "node:fs";

const INCH = 0.0254;
/** How far around a triangle to look for air it can be seen from: the size of the game's own cells. */
const REACH = 8;
/** Triangles are looked up by the blocks they touch, so that neighbours share an answer. */
const BLOCK = 16;

/** Light volumes larger than this cover everything instead of a place on the map, in inches. */
const PLACE = 4000;

/** Finds the lists in a compiled visibility file; `text` is its description. */
export function readVisibility(path, text) {
  const number = (name) => Number(text.match(new RegExp(`${name} = (-?[\\d.]+)`))?.[1]);
  const vector = (name) => text.match(new RegExp(`${name} = \\[([^\\]]+)\\]`))?.[1].split(",").map(Number);
  const clusters = number("m_nBaseClusterCount");
  // Some maps come without any, or with a single cluster that sees itself.
  if (!(clusters > 1) || !text.includes("m_NodeBlock")) return null;
  const file = readFileSync(path);
  const table = 8 + file.readUInt32LE(8);
  let start = null;
  for (let entry = table; entry < table + file.readUInt32LE(12) * 12; entry += 12) {
    if (file.toString("latin1", entry, entry + 4) === "VXVS") start = entry + 4 + file.readUInt32LE(entry + 4);
  }
  if (start === null) return null;
  const list = (name, size, Type) => {
    const [, offset, count] = text.match(new RegExp(`${name} =\\s*{\\s*m_nOffset = (\\d+)\\s*m_nElementCount = (\\d+)`)).map(Number);
    return new Type(new Uint8Array(file.subarray(start + offset, start + offset + count * size)).buffer);
  };
  return {
    clusters, rowBytes: number("m_nPVSBytesPerCluster"), low: vector("m_vMinBounds"), high: vector("m_vMaxBounds"),
    nodes: list("m_NodeBlock", 8, Uint32Array), regions: list("m_RegionBlock", 8, Uint32Array), masks: list("m_MasksBlock", 8, Uint32Array),
    rows: list("m_nVisBlocks", 1, Uint8Array),
  };
}

/**
 * Buildings around the map show above its walls, though by the game's data
 * nothing sees them. No light volume was placed that far out.
 */
function isScenery({ low, high }, places) {
  // The scene's x and z are the game's y and x.
  const [x, y] = [2, 0].map((axis) => (low[axis] + high[axis]) / 2 / INCH);
  return !places.some(({ origin, yaw, low, high }) => {
    const [dx, dy, cos, sin] = [x - origin[0], y - origin[1], Math.cos(yaw), Math.sin(yaw)];
    const [a, b] = [dx * cos + dy * sin, dy * cos - dx * sin];
    return a >= low[0] && a <= high[0] && b >= low[1] && b <= high[1];
  });
}

/** For every cluster of air, one bit for each group that can be seen from it. */
function groupsInSight(visibility, { groups, lighting }, position, indices) {
  const places = lighting.probes.filter(({ low, high }) => high[0] - low[0] < PLACE && high[1] - low[1] < PLACE);
  const scenery = groups.map((group) => places.length > 0 && isScenery(group, places));
  const { clusters, rowBytes, rows } = visibility;
  const words = Math.ceil(clusters / 32);
  const width = Math.ceil(groups.length / 8);
  const seen = new Uint8Array(clusters * width);
  const touched = new Uint32Array(words);
  const visible = Array.from({ length: clusters }, (_, cluster) => new Uint32Array(rows.slice(cluster * rowBytes, cluster * rowBytes + words * 4).buffer));
  groups.forEach(({ start, count }, group) => {
    touched.fill(0);
    const known = new Set();
    const low = [0, 0, 0];
    const high = [0, 0, 0];
    for (let index = start; index < start + count; index += 3) {
      for (let axis = 0; axis < 3; axis++) {
        // The scene's x, y and z are the game's y, z and x.
        const [a, b, c] = [0, 1, 2].map((corner) => position[indices[index + corner] * 3 + (axis + 2) % 3] / INCH);
        low[axis] = Math.floor((Math.min(a, b, c) - REACH) / BLOCK);
        high[axis] = Math.ceil((Math.max(a, b, c) + REACH) / BLOCK);
      }
      const key = `${low},${high}`;
      if (known.has(key)) continue;
      known.add(key);
      touch(visibility, low.map((value) => value * BLOCK), high.map((value) => value * BLOCK), touched);
    }
    const always = scenery[group] || touched.every((word) => word === 0);
    const used = [...touched.keys()].filter((word) => touched[word]);
    for (let cluster = 0; cluster < clusters; cluster++) {
      if (always || used.some((word) => touched[word] & visible[cluster][word])) seen[cluster * width + (group >> 3)] |= 1 << (group & 7);
    }
  });
  return seen;
}

/**
 * Adds to an exported map what the site needs to look itself up: the tree of
 * space, which cluster of air each part of it is in, and what is seen from it.
 */
export function addSight({ description, buffers }, visibility) {
  const { nodes, regions, masks, low, high, clusters } = visibility;
  const [position, order] = [buffers[0], buffers.at(-1)];
  const numbers = (Type, { buffer, byteOffset, byteLength }) => new Type(buffer, byteOffset, byteLength / 4);
  const seen = groupsInSight(visibility, description, numbers(Float32Array, position), numbers(Uint32Array, order));
  description.sight = { low, size: high[0] - low[0], nodes: nodes.length, regions: regions.length, masks: masks.length, clusters };
  buffers.push(...[nodes, regions, masks, seen].map(({ buffer }) => Buffer.from(buffer)));
}

/** Marks the clusters of air that reach into a box. */
function touch({ nodes, regions, masks, low, high }, from, to, touched) {
  const visit = (node, x, y, z, size) => {
    const first = nodes[node * 2];
    const next = first >>> 1;
    if (first & 1) {
      const count = nodes[node * 2 + 1] & 255;
      if (!count) return;
      const [near, far] = cellsInside(x, y, z, size / 4, from, to);
      for (let region = next; region < next + count; region++) {
        const mask = (regions[region * 2 + 1] >>> 8) * 2;
        if (!((masks[mask] & near) | (masks[mask + 1] & far))) continue;
        const cluster = regions[region * 2] & 0x7fff;
        touched[cluster >> 5] |= 1 << (cluster & 31);
      }
      return;
    }
    const half = size / 2;
    for (let part = 0; part < 8; part++) {
      const [px, py, pz] = [x + (part & 1 ? half : 0), y + (part & 2 ? half : 0), z + (part & 4 ? half : 0)];
      if (px < to[0] && from[0] < px + half && py < to[1] && from[1] < py + half && pz < to[2] && from[2] < pz + half) visit(next + part, px, py, pz, half);
    }
  };
  visit(0, ...low, high[0] - low[0]);
}

/** The 4×4×4 cells of a leaf that a box reaches, as two halves of 32 bits. */
function cellsInside(x, y, z, cell, from, to) {
  const halves = [0, 0];
  for (let bit = 0; bit < 64; bit++) {
    const [cx, cy, cz] = [x + (bit & 3) * cell, y + ((bit >> 2) & 3) * cell, z + (bit >> 4) * cell];
    if (cx < to[0] && from[0] < cx + cell && cy < to[1] && from[1] < cy + cell && cz < to[2] && from[2] < cz + cell) halves[bit >> 5] |= 1 << (bit & 31);
  }
  return halves;
}
