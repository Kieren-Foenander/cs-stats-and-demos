// The game's own overhead pictures of a map, and where in them things are.
import { api } from "./ui.js";

const SIZE = 1024;
const HEADER = 32;

/** A map's radar, or an error when the game has none for it. */
export async function loadRadar(map) {
  const about = await api(`radar/${map}`);
  const floors = await Promise.all(about.floors.map(async ({ image, top, bottom }) => ({ image: await picture(map, image), top, bottom })));
  return new Radar(about, floors);
}

/** The game stores these as plain pixels, with red and blue swapped. */
async function picture(map, name) {
  if (name.startsWith("/")) return ready(name);
  const reply = await fetch(`/api/texture/${map}/${SIZE}/${name}`);
  if (!reply.ok) throw new Error((await reply.json()).error);
  const buffer = await reply.arrayBuffer();
  const view = new DataView(buffer);
  const [width, height] = [view.getUint32(4, true), view.getUint32(8, true)];
  const pixels = new Uint8ClampedArray(buffer, HEADER, width * height * 4);
  for (let at = 0; at < pixels.length; at += 4) [pixels[at], pixels[at + 2]] = [pixels[at + 2], pixels[at]];
  const canvas = Object.assign(document.createElement("canvas"), { width, height });
  canvas.getContext("2d").putImageData(new ImageData(pixels, width, height), 0, 0);
  return canvas;
}

/** One that was made into an ordinary picture before. */
async function ready(address) {
  const image = Object.assign(new Image(), { src: address });
  await image.decode();
  const canvas = Object.assign(document.createElement("canvas"), { width: image.naturalWidth, height: image.naturalHeight });
  canvas.getContext("2d").drawImage(image, 0, 0);
  return canvas;
}

export class Radar {
  constructor({ x, y, scale }, floors) {
    Object.assign(this, { x, y, scale, floors });
    this.box = this.outline();
  }

  /** A place in the world as a point in the picture, both axes 0 to 1024. */
  point([x, y]) {
    return [(x - this.x) / this.scale, (this.y - y) / this.scale];
  }

  /** Which of `floors` a height belongs to; the first is the highest. */
  floor(z) {
    const found = this.floors.findIndex(({ bottom }) => z >= bottom);
    return found < 0 ? this.floors.length - 1 : found;
  }

  /** The square that holds the whole map: left, top and side, 0 to 1024. */
  outline() {
    const { width, height } = this.floors[0].image;
    let [left, top, right, bottom] = [width, height, 0, 0];
    for (const { image } of this.floors) {
      const { data } = image.getContext("2d").getImageData(0, 0, width, height);
      for (let y = 0; y < height; y += 4) {
        for (let x = 0; x < width; x += 4) {
          if (data[(y * width + x) * 4 + 3] < 40) continue;
          [left, top, right, bottom] = [Math.min(left, x), Math.min(top, y), Math.max(right, x), Math.max(bottom, y)];
        }
      }
    }
    if (right <= left) return [0, 0, SIZE];
    const side = Math.max(right - left, bottom - top) + 24;
    return [(left + right - side) / 2, (top + bottom - side) / 2, side].map((value) => (value * SIZE) / width);
  }

  /** Draws one floor into a square of `size`, returning how to place things on it. */
  draw(context, size, floor = 0, [left, top, side] = this.box) {
    const { image } = this.floors[floor];
    const zoom = size / side;
    const stretch = (SIZE / image.width) * zoom;
    context.drawImage(image, -left * zoom, -top * zoom, image.width * stretch, image.height * stretch);
    return (place) => {
      const [x, y] = this.point(place);
      return [(x - left) * zoom, (y - top) * zoom];
    };
  }
}
