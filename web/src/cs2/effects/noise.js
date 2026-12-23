// Noise as the particle engine makes it, after ValveResourceFormat's Particles/Utils/Noise.cs (MIT).

import { CURL, PERM_X, PERM_Y, PERM_Z } from "./tables.js";

const { imul, floor, abs } = Math;
const turn = (value, bits) => (value << bits) | (value >>> (32 - bits));
const mix = (a, b, t) => a + (b - a) * t;

function hash(x, y, z) {
  let k = imul((x + (y << 10) + (z << 20)) | 0, 0xcc9e2d51) & 0x7fffffff;
  k = imul(turn(k, 15), 0x1b873593) & 0x7fffffff;
  const h = (imul(turn(k, 13), 5) + 0xe6546b64) | 0;
  const scaled = imul((h ^ (h >> 16)) & 0x7fffffff, 0x04b2ae35);
  return ((scaled ^ (scaled >> 16)) & 0xffff) / 65535;
}

/** Smoothly changing noise from -1 to 1. */
export function value(x, y, z) {
  const ix = floor(x), iy = floor(y), iz = floor(z);
  const fx = x - ix, fy = y - iy, fz = z - iz;
  const low = mix(
    mix(hash(ix, iy, iz), hash(ix + 1, iy, iz), fx),
    mix(hash(ix, iy + 1, iz), hash(ix + 1, iy + 1, iz), fx),
    fy,
  );
  const high = mix(
    mix(hash(ix, iy, iz + 1), hash(ix + 1, iy, iz + 1), fx),
    mix(hash(ix, iy + 1, iz + 1), hash(ix + 1, iy + 1, iz + 1), fx),
    fy,
  );
  return (mix(low, high, fz) - 0.5) * 2;
}

function hashBytes(x, y, z) {
  let k = imul((x + (y << 10) + (z << 20)) | 0, 0xcc9e2d51) & 0x7fffffff;
  k = imul(turn(k, 15), 0x1b873593) & 0x7fffffff;
  k = turn(k, 13) & 0x7fffffff;
  const mixed = imul(k, 0x04b2ae35);
  return mixed ^ (mixed >> 16);
}

/** Three of them at once, into `out`. */
export function valueVector(x, y, z, out) {
  const ix = floor(x), iy = floor(y), iz = floor(z);
  const fx = x - ix, fy = y - iy, fz = z - iz;
  out[0] = out[1] = out[2] = 0;
  for (let corner = 0; corner < 8; corner++) {
    const cx = corner & 1, cy = (corner >> 1) & 1, cz = corner >> 2;
    const weight = (cx ? fx : 1 - fx) * (cy ? fy : 1 - fy) * (cz ? fz : 1 - fz);
    const bytes = hashBytes(ix + cx, iy + cy, iz + cz);
    out[0] += weight * ((bytes & 255) * (2 / 255) - 1);
    out[1] += weight * (((bytes >> 8) & 255) * (2 / 255) - 1);
    out[2] += weight * (((bytes >> 16) & 255) * (2 / 255) - 1);
  }
  return out;
}

const float = new Float32Array(3);
const bits = new Uint32Array(float.buffer);
const samples = [new Float64Array(3), new Float64Array(3), new Float64Array(3)];

function curlSample(x, y, z, out) {
  float[0] = x + 32768;
  float[1] = y + 32768;
  float[2] = z + 32768;
  const ix = (bits[0] >> 8) & 255, iy = (bits[1] >> 8) & 255, iz = (bits[2] >> 8) & 255;
  const fx = (bits[0] & 255) / 256, fy = (bits[1] & 255) / 256, fz = (bits[2] & 255) / 256;
  out[0] = out[1] = out[2] = 0;
  for (let corner = 0; corner < 8; corner++) {
    const cx = corner & 1, cy = (corner >> 1) & 1, cz = corner >> 2;
    const weight = (cx ? fx : 1 - fx) * (cy ? fy : 1 - fy) * (cz ? fz : 1 - fz);
    const row = (PERM_X[(ix + cx) & 255] + iy) & 255;
    const cell = (PERM_Y[(row + cy) & 255] + iz) & 255;
    const at = PERM_Z[(cell + cz) & 255] * 3;
    out[0] += weight * CURL[at];
    out[1] += weight * CURL[at + 1];
    out[2] += weight * CURL[at + 2];
  }
  return out;
}

/** A swirling direction field, into `out`. */
export function curl(x, y, z, out) {
  const [first, second, third] = samples;
  curlSample(x, y, z, first);
  curlSample(x + 43.256, y - 67.89, z + 1338.2, second);
  curlSample(x - 86.6, y - 1035.12, z + 3677.18, third);
  out[0] = third[1] - second[2];
  out[1] = first[2] - third[0];
  out[2] = second[0] - first[1];
  return out;
}

/** The noise a number input may ask for, from its lowest to its highest output. */
export function noiseInput(def) {
  const low = def.m_flNoiseOutputMin ?? 0, high = def.m_flNoiseOutputMax ?? 1;
  const scale = (def.m_flNoiseScale ?? 0.1) * 0.1;
  const rate = def.m_vecNoiseOffsetRate ?? [0, 0, 0];
  const offset = def.m_flNoiseOffset ?? 0;
  const octaves = Math.min(4, Math.max(1, def.m_nNoiseOctaves ?? 1));
  const divisor = [1, 1.5, 1.75, 1.875][octaves - 1];
  const swirl = [0, 0, 0];
  const sample = def.m_nNoiseType === "PF_NOISE_TYPE_CURL" ? (x, y, z) => curl(x, y, z, swirl)[0] : value;
  return (x, y, z, age) => {
    const px = (x + 1) * scale + rate[0] * age * 0.1 + offset;
    const py = (y + 1) * scale + rate[1] * age * 0.1 + offset;
    const pz = (z + 1) * scale + rate[2] * age * 0.1 + offset;
    let sum = 0;
    for (let i = 0, f = 1; i < octaves; i++, f *= 2) sum += sample(px * f, py * f, pz * f);
    sum /= divisor;
    let shaped = sum * 0.5 + 0.5;
    if (def.m_nNoiseModifier === "PF_NOISE_MODIFIER_LINES") shaped = Math.sin(sum * 3 * Math.PI) ** 2;
    else if (def.m_nNoiseModifier === "PF_NOISE_MODIFIER_CLUMPS") shaped = 2.5 * abs(sum) - 0.5;
    else if (def.m_nNoiseModifier === "PF_NOISE_MODIFIER_RINGS") shaped = (abs(Math.sin(sum * Math.PI)) + 0.25) / 1.25;
    return low + Math.min(1, Math.max(0, shaped)) * (high - low);
  };
}
