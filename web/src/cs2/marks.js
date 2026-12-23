// What an owner puts on a gun: stickers, a counter, a name, a charm. Each
// function returns the materials it made.
import * as THREE from "three";
import { INCH } from "./surface.js";

/** Small parts are modelled the way three.js stands, bones the way the game does. */
const UPRIGHT = new THREE.Quaternion(0.5, 0.5, 0.5, 0.5);
const DIGITS = 6;
/** Milliseconds it takes to cut a sticker's shape out of a gun. */
const PATCHING = 2;

/** Adds stickers to `root`, over the `meshes` of the gun and by its `places` for them. */
export async function addStickers({ game, textures, turns }, root, meshes, places, stickers) {
  const kits = await readStickers();
  return (await Promise.all(stickers.map(async ({ place, kit, wear, offset, rotation }) => {
    if (!places?.[place] || !kits?.kits[kit]) return [];
    const [across, down, scale, round] = places[place];
    const angle = round * 2 * Math.PI + THREE.MathUtils.degToRad(rotation);
    const [c, s] = [Math.cos(angle) * scale, Math.sin(angle) * scale];
    const [x, y] = [across + offset[0] + 0.5, down + offset[1] + 0.5];
    const turn = [c, -s, s, c];
    const move = [0.5 - c * x + s * y, 0.5 - s * x - c * y];
    const params = { ...kits.usual, ...kits.kits[kit], g_flSticker0Wear: wear };
    const material = game.modelMaterial({ name: "sticker", shader: "csgo_weapon_sticker", params, textures: params, turn, move }, { textures });
    await material.userData.ready;
    await turns.next(PATCHING);
    for (const mesh of meshes) {
      const geometry = patch(mesh.geometry, turn, move);
      if (!geometry) continue;
      material.addEventListener("dispose", () => geometry.dispose());
      const sticker = mesh.isSkinnedMesh ? new THREE.SkinnedMesh(geometry, material) : new THREE.Mesh(geometry, material);
      if (mesh.isSkinnedMesh) sticker.bind(mesh.skeleton, mesh.bindMatrix);
      root.add(sticker);
    }
    return [material];
  }))).flat();
}

/** The number on a counter, as the game lights its digits. */
export function setCount(root, count) {
  root.traverse((mesh) => {
    if (!mesh.isMesh || !/_display/.test(mesh.material.name)) return;
    // Every counter shares one shape until now.
    const geometry = (mesh.geometry = mesh.geometry.clone());
    mesh.material.addEventListener("dispose", () => geometry.dispose());
    const { uv } = geometry.attributes;
    for (let i = 0; i < uv.count; i++) {
      const place = Math.floor(uv.getX(i)) - 1;
      const left = Math.floor(count / 10 ** (DIGITS - 1 - place));
      // The first picture is an unlit zero, for in front of the number.
      const picture = left || place === DIGITS - 1 ? 1 + (left % 10) : 0;
      uv.setX(i, uv.getX(i) - Math.floor(uv.getX(i)) + (picture - place) / 16);
    }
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
  const sheet = new THREE.PlaneGeometry(width, height).rotateY(Math.PI / 2);
  material.addEventListener("dispose", () => {
    ink.dispose();
    sheet.dispose();
  });
  sheet.setAttribute("frame", new THREE.Float32BufferAttribute(new Array(4).fill([0, 0, -1, 1]).flat(), 4));
  sheet.attributes.uv.array.forEach((value, i, all) => i % 2 && (all[i] = 1 - value));
  const text = new THREE.Mesh(sheet, material);
  box.getCenter(text.position).setX(box.max.x + 0.0001);
  plate.add(text);
  return material;
}

/** The part of a mesh that a sticker covers, as a shape of its own. */
function patch({ index, attributes: { position, normal, frame, skinIndex, skinWeight, uv1 } }, turn, move) {
  if (!uv1) return null;
  // Which of the four sides of the sticker each corner is past.
  const past = new Uint8Array(uv1.count);
  for (let i = 0; i < uv1.count; i++) {
    const [u, v] = [uv1.getX(i), uv1.getY(i)];
    const [x, y] = [turn[0] * u + turn[1] * v + move[0], turn[2] * u + turn[3] * v + move[1]];
    past[i] = (x < 0) | ((x > 1) << 1) | ((y < 0) << 2) | ((y > 1) << 3);
  }
  const used = new Map();
  const triangles = [];
  for (let i = 0; i < index.count; i += 3) {
    const corners = [index.getX(i), index.getX(i + 1), index.getX(i + 2)];
    if (past[corners[0]] & past[corners[1]] & past[corners[2]]) continue;
    for (const corner of corners) {
      if (!used.has(corner)) used.set(corner, used.size);
      triangles.push(used.get(corner));
    }
  }
  if (!triangles.length) return null;
  const geometry = new THREE.BufferGeometry().setIndex(triangles);
  for (const [name, from] of Object.entries({ position, normal, frame, skinIndex, skinWeight, uv: uv1 })) {
    if (!from) continue;
    const list = new (name === "skinIndex" ? Uint16Array : Float32Array)(used.size * from.itemSize);
    for (const [corner, place] of used) for (let part = 0; part < from.itemSize; part++) list[place * from.itemSize + part] = from.getComponent(corner, part);
    geometry.setAttribute(name, new THREE.BufferAttribute(list, from.itemSize));
  }
  return geometry;
}

let reading;
function readStickers() {
  return (reading ??= fetch("/assets/stickers.json").then((reply) => (reply.ok ? reply.json() : null)));
}
