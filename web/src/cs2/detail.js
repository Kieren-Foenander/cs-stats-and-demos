// Full-size textures only for what someone is close enough to, as in the game.
// Everything else on a map is as sharp from smaller ones, in a quarter of the memory.
import * as THREE from "three";

/** Milliseconds a full-size texture stays after its last use. */
const KEPT = 10_000;
/** How long after one look at what is near the next one follows. */
const PAUSE = 150;
/** Triangles to look at to learn how far a surface stretches its textures. */
const SAMPLES = 48;

/** Stands between a map and its Textures, and hands out ones of `size` at first. */
export class Detail {
  constructor(textures, size) {
    Object.assign(this, { textures, size });
    /** What there is to sharpen: by texture, where it shows and how large. */
    this.fine = new Map();
    this.sharp = new Map();
    this.looked = -Infinity;
  }

  async get(name, { largest = 2048, ...options } = {}) {
    const texture = await this.textures.get(name, { ...options, largest: Math.min(largest, this.size) });
    if (texture.userData.skipped && !this.fine.has(texture)) this.fine.set(texture, { load: () => this.textures.load(name, { ...options, largest }), places: [] });
    return texture;
  }

  /** Notes that `mesh` shows these textures; `scales` are how often each set of coordinates repeats them. */
  wear(mesh, { textures, scales }) {
    const wanted = textures.filter((texture) => this.fine.has(texture));
    if (!wanted.length) return;
    // In textures a metre, where they are stretched most.
    const density = Math.min(...scales.map(({ set, scale }) => scale * stretch(mesh.geometry, set)));
    for (const texture of wanted) {
      const { size: [width, height] } = texture.userData;
      this.fine.get(texture).places.push({ mesh, texels: density * Math.min(width, height) });
    }
  }

  /** Whether it is time to look again; people move only so fast. */
  due() {
    return performance.now() > this.looked + PAUSE;
  }

  /**
   * Sharpens what `eyes` need, each `{at, pixels, view}`: where they are, how many pixels a metre covers a metre away,
   * and what they see, if they only look that way. Resolves when all of it is there.
   */
  look(eyes) {
    const now = (this.looked = performance.now());
    const loading = [];
    for (const [texture, { load, places }] of this.fine) {
      const near = places.some(({ mesh, texels }) => eyes.some(({ at, pixels, view }) => {
        const reach = pixels / texels;
        return mesh.geometry.boundingBox.distanceToPoint(at) < reach && (!view || view.intersectsBox(mesh.geometry.boundingBox));
      }));
      const sharp = this.sharp.get(texture);
      if (near && sharp) sharp.used = now;
      else if (near) loading.push(this.sharpen(texture, load, now));
      else if (sharp && now > sharp.used + KEPT) this.blur(texture);
    }
    return Promise.all(loading);
  }

  /** The larger one takes the place of the smaller, which waits underneath. */
  async sharpen(texture, load, now) {
    const entry = { used: now };
    this.sharp.set(texture, entry);
    try {
      const larger = await load();
      if (this.sharp.get(texture) !== entry) return this.textures.remove(larger);
      Object.assign(entry, { larger, smaller: this.textures.swap(texture, this.textures.handle(larger)) });
    } catch (problem) {
      console.warn(problem.message);
    }
  }

  blur(texture) {
    const { larger, smaller } = this.sharp.get(texture);
    this.sharp.delete(texture);
    if (!larger) return;
    this.textures.swap(texture, smaller);
    this.textures.remove(larger);
  }

  dispose() {
    for (const texture of [...this.sharp.keys()]) this.blur(texture);
  }
}

/** How often the least repeated direction of a set of coordinates repeats in a metre. */
function stretch({ index, drawRange: { start, count }, attributes: { position, uv, uv2 } }, set) {
  // Laid out by where things are in the game: once every 64 inches.
  if (set === 0) return 1 / (64 * 0.0254);
  const from = set === 2 ? uv2 : uv;
  const found = [];
  const step = Math.max(1, Math.floor(count / 3 / SAMPLES)) * 3;
  const [a, b, c, normal, along, across] = Array.from({ length: 6 }, () => new THREE.Vector3());
  for (let at = start; at + 2 < start + count; at += step) {
    const corners = [0, 1, 2].map((corner) => index.getX(at + corner));
    [a, b, c].forEach((point, corner) => point.fromBufferAttribute(position, corners[corner]));
    b.sub(a);
    c.sub(a);
    normal.crossVectors(b, c);
    const wide = b.length();
    if (normal.lengthSq() < 1e-10) continue;
    along.copy(b).divideScalar(wide);
    across.crossVectors(normal.normalize(), along);
    const [x, y] = [c.dot(along), c.dot(across)];
    const [u, v] = corners.map((corner) => [from.getX(corner), from.getY(corner)]).reduce(([us, vs], [u, v]) => [[...us, u], [...vs, v]], [[], []]);
    // How both coordinates change along the triangle's first side and across it.
    const slopes = [u, v].map(([first, second, third]) => {
      const run = (second - first) / wide;
      return [run, (third - first - run * x) / y];
    });
    const sum = slopes.flat().reduce((total, value) => total + value * value, 0);
    const area = slopes[0][0] * slopes[1][1] - slopes[0][1] * slopes[1][0];
    const least = Math.sqrt(Math.max(0, (sum - Math.sqrt(Math.max(0, sum * sum - 4 * area * area))) / 2));
    if (least > 1e-4) found.push(least);
  }
  // Leaves out the odd sliver with hardly any picture on it.
  return found.sort((one, other) => one - other)[Math.floor(found.length / 10)] ?? Infinity;
}
