// What an owner puts on a gun: stickers, a counter, a name, a charm. Each
// function returns the materials it made.
import * as THREE from "three";
import { INCH } from "./surface.js";

/** Small parts are modelled the way three.js stands, bones the way the game does. */
const UPRIGHT = new THREE.Quaternion(0.5, 0.5, 0.5, 0.5);
const DIGITS = 6;

/** Adds stickers to `root`, over the `meshes` of the gun and by its `places` for them. */
export async function addStickers({ game, textures }, root, meshes, places, stickers) {
  const kits = await readStickers();
  return (await Promise.all(stickers.map(async ({ place, kit, wear, offset, rotation }) => {
    if (!places?.[place] || !kits?.kits[kit]) return [];
    const [across, down, scale, turns] = places[place];
    const angle = turns * 2 * Math.PI + THREE.MathUtils.degToRad(rotation);
    const [c, s] = [Math.cos(angle) * scale, Math.sin(angle) * scale];
    const [x, y] = [across + offset[0] + 0.5, down + offset[1] + 0.5];
    const turn = [c, -s, s, c];
    const move = [0.5 - c * x + s * y, 0.5 - s * x - c * y];
    const params = { ...kits.usual, ...kits.kits[kit], g_flSticker0Wear: wear };
    const material = game.modelMaterial({ name: "sticker", shader: "csgo_weapon_sticker", params, textures: params, turn, move }, { textures });
    await material.userData.ready;
    for (const mesh of meshes) {
      const index = under(mesh.geometry, turn, move);
      if (!index) continue;
      // The same points as the gun, but only the triangles under the sticker.
      const { position, normal, frame, skinIndex, skinWeight, uv1 } = mesh.geometry.attributes;
      const geometry = new THREE.BufferGeometry().setIndex(index);
      for (const [key, attribute] of Object.entries({ position, normal, frame, skinIndex, skinWeight, uv: uv1 })) if (attribute) geometry.setAttribute(key, attribute);
      const sticker = mesh.isSkinnedMesh ? new THREE.SkinnedMesh(geometry, material) : new THREE.Mesh(geometry, material);
      if (mesh.isSkinnedMesh) sticker.bind(mesh.skeleton, mesh.bindMatrix);
      root.add(sticker);
    }
    return [material];
  }))).flat();
}

/** The number on a counter, as the game lights its digits. */
export function setCount(root, count) {
  root.traverse(({ isMesh, geometry, material }) => {
    if (!isMesh || !/_display/.test(material.name)) return;
    const uv = geometry.attributes.uv.clone();
    for (let i = 0; i < uv.count; i++) {
      const place = Math.floor(uv.getX(i)) - 1;
      const left = Math.floor(count / 10 ** (DIGITS - 1 - place));
      // The first picture is an unlit zero, for in front of the number.
      const picture = left || place === DIGITS - 1 ? 1 + (left % 10) : 0;
      uv.setX(i, uv.getX(i) - Math.floor(uv.getX(i)) + (picture - place) / 16);
    }
    geometry.setAttribute("uv", uv);
  });
}

/** Hangs a small part from a point the gun has for it. */
export function attach(root, part, { bone, at, turn }) {
  part.position.fromArray(at).multiplyScalar(INCH);
  part.quaternion.fromArray(turn).multiply(UPRIGHT);
  root.getObjectByName(bone)?.add(part);
}

/** Writes a name on its plate. */
export function addName({ game, textures }, plate, name) {
  const box = new THREE.Box3().setFromObject(plate, true);
  const [height, width] = [box.max.y - box.min.y, box.max.z - box.min.z];
  const canvas = document.createElement("canvas");
  canvas.height = 64;
  canvas.width = Math.round((canvas.height * width) / height);
  const pen = canvas.getContext("2d");
  pen.font = `600 ${canvas.height * 0.44}px "Barlow Condensed", "Arial Narrow", sans-serif`;
  pen.textAlign = "center";
  pen.textBaseline = "middle";
  pen.fillStyle = "#d8d4cc";
  // The lower part of the plate has print of its own.
  pen.fillText(name, canvas.width / 2, canvas.height * 0.4, canvas.width * 0.9);
  const ink = new THREE.CanvasTexture(canvas);
  Object.assign(ink, { flipY: false, colorSpace: THREE.SRGBColorSpace, anisotropy: 8, userData: { average: [0, 0, 0] } });
  const material = game.modelMaterial({ name: "name", shader: "csgo_weapon", params: { F_TRANSLUCENT: 1, F_OVERLAY: 1, g_flMetalness: 0 }, textures: { g_tColor: ink } }, { textures });
  material.addEventListener("dispose", () => ink.dispose());
  const sheet = new THREE.PlaneGeometry(width, height).rotateY(Math.PI / 2);
  sheet.setAttribute("frame", new THREE.Float32BufferAttribute(new Array(4).fill([0, 0, -1, 1]).flat(), 4));
  sheet.attributes.uv.array.forEach((value, i, all) => i % 2 && (all[i] = 1 - value));
  const text = new THREE.Mesh(sheet, material);
  box.getCenter(text.position).setX(box.max.x + 0.0001);
  plate.add(text);
  return material;
}

/** The triangles of a mesh that a sticker covers. */
function under({ index, attributes: { uv1 } }, turn, move) {
  if (!uv1) return null;
  const at = Array.from({ length: uv1.count }, (_, i) => {
    const [u, v] = [uv1.getX(i), uv1.getY(i)];
    return [turn[0] * u + turn[1] * v + move[0], turn[2] * u + turn[3] * v + move[1]];
  });
  const inside = [];
  for (let i = 0; i < index.count; i += 3) {
    const corners = [index.getX(i), index.getX(i + 1), index.getX(i + 2)];
    const outside = [0, 1].some((axis) => corners.every((corner) => at[corner][axis] < 0) || corners.every((corner) => at[corner][axis] > 1));
    if (!outside) inside.push(...corners);
  }
  return inside.length ? inside : null;
}

let reading;
function readStickers() {
  return (reading ??= fetch("/assets/stickers.json").then((reply) => (reply.ok ? reply.json() : null)));
}
