// The frames of all the sheets in one table the shader can look up, and the ramps some layers use for a picture.
// After ValveResourceFormat's ParticleSheetCache and MaterialLoader (MIT).
import * as THREE from "three";

const WIDE = 512, PAIRS = WIDE / 2, SAMPLES = 1024, MOST = 65535;

/** `sheets` as effects.json lists them: `{sequences: [{id, clamp, time, frames: [[shown, 8 places]]}]}` by picture. */
export class Sheets {
  constructor(sheets) {
    this.sheets = sheets;
    this.rows = new Map();
    let row = 0;
    for (const [name, { sequences = [] }] of Object.entries(sheets)) {
      this.rows.set(name, { first: row, count: sequences.length, order: new Map(sequences.map(({ id }, index) => [id, index])) });
      row += 3 * sequences.length;
    }
    const height = Math.max(3, row), texels = new Uint16Array(WIDE * height * 4);
    for (const [name, { sequences = [] }] of Object.entries(sheets)) {
      sequences.forEach((sequence, index) => write(texels, this.rows.get(name).first + 3 * index, sequence));
    }
    this.texture = new THREE.DataTexture(texels, WIDE, height, THREE.RGBAIntegerFormat, THREE.UnsignedShortType);
    this.texture.internalFormat = "RGBA16UI";
    this.texture.needsUpdate = true;
  }

  of(name) {
    return this.rows.get(name) ?? { first: 0, count: 0 };
  }

  dispose() {
    this.texture.dispose();
  }
}

function write(texels, row, { clamp, time, frames }) {
  const scale = clamp ? SAMPLES - 1 : SAMPLES, starts = [];
  let gone = 0;
  for (const [shown] of frames) {
    starts.push((gone / (time > 0 ? time : 1)) * scale);
    gone += shown;
  }
  const set = (line, column, ...values) => texels.set(values.map((value) => Math.max(0, Math.min(MOST, Math.floor(value)))), ((row + line) * WIDE + column) * 4);
  const single = frames.length === 1;
  const moment = (pair) => {
    if (single) return 0;
    const sample = Math.floor((pair / PAIRS) * SAMPLES);
    return clamp ? Math.min(sample, SAMPLES - 1) : sample % SAMPLES;
  };
  const places = frames.map(([, cx, cy, dx, dy, ux, uy, vx, vy]) => {
    const [width, height] = [vx - ux || 1, vy - uy || 1];
    return { at: [ux, uy], size: [width, height], window: [(cx - ux) / width, (cy - uy) / height, (dx - ux) / width, (dy - uy) / height] };
  });
  const narrow = ({ at, size }, window) => [at[0] + window[0] * size[0], at[1] + window[1] * size[1], at[0] + window[2] * size[0], at[1] + window[3] * size[1]].map((value) => value * MOST);
  for (let pair = 0; pair < PAIRS; pair++) {
    const now = resample(starts, scale, moment(pair), clamp);
    let next = 1;
    if (pair < PAIRS - 1 || clamp) {
      const after = resample(starts, scale, moment(pair + 1), clamp);
      if (after.a === now.a) next = after.blend;
    }
    set(0, pair * 2, now.blend * MOST, gone * 16, clamp ? MOST : 0, next * MOST);
    if (!frames.length) continue;
    const [a, b] = [places[now.a], places[now.b]];
    const window = [0, 1, 2, 3].map((k) => (k < 2 ? Math.min : Math.max)(a.window[k], b.window[k]));
    set(1, pair * 2, ...narrow(a, window));
    set(1, pair * 2 + 1, ...window.map((value) => value * MOST));
    set(2, pair * 2, ...narrow(b, window));
  }
}

function resample(starts, scale, sample, clamp) {
  const count = starts.length, last = count - 1;
  let begun = 0;
  while (begun < count && starts[begun] <= sample) begun++;
  if (!begun) return { a: 0, b: count > 1 ? 1 : 0, blend: 0 };
  if (begun < count) return { a: begun - 1, b: begun, blend: (sample - starts[begun - 1]) / (starts[begun] - starts[begun - 1]) };
  if (clamp) return { a: count > 1 ? count - 2 : last, b: last, blend: 1 };
  return { a: last, b: 0, blend: (sample - starts[last]) / (scale - starts[last] + starts[0]) };
}

/** A strip of colors between `stops`, as `{m_flPosition, m_Color}`. */
export function gradient(stops = [], clamp) {
  const sorted = stops.map(({ m_flPosition: at = 0, m_Color: color = [255, 255, 255] }) => ({ at: Math.min(1, Math.max(0, at)), color })).sort((a, b) => a.at - b.at);
  const texels = new Uint8Array(64 * 4).fill(255);
  for (let x = 0; x < 64; x++) {
    const at = x / 64, next = sorted.findIndex((stop) => stop.at > at);
    const after = sorted.at(next), before = next > 0 ? sorted[next - 1] : after;
    if (!after) break;
    const share = after === before || after.at === before.at ? 0 : (at - before.at) / (after.at - before.at);
    for (let k = 0; k < 3; k++) texels[x * 4 + k] = before.color[k] + (after.color[k] - before.color[k]) * share;
  }
  const texture = new THREE.DataTexture(texels, 64, 1);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.wrapS = clamp ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  texture.needsUpdate = true;
  return texture;
}
