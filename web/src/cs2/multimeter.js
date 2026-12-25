// The meter in the hand of whoever defuses the bomb, and its two cables. Demos
// do not say where these are, so the cables hang between the hand and the bomb.
import * as THREE from "three";
import { load } from "./looks.js";
import { UPRIGHT } from "./marks.js";
import { INCH, toLinear } from "./surface.js";

/** Where the meter is in the left hand, as every agent has it. */
const GRIP = new THREE.Matrix4().compose(new THREE.Vector3(2.6, 1.4, 0).multiplyScalar(INCH), new THREE.Quaternion(-1, 0, 0, 0).multiply(UPRIGHT), new THREE.Vector3(1, 1, 1));
/** Where the cables go into the bomb, on its `weapon_offset`. */
const CABLES = { cable_a: [2.725911, 5.879148, -2.2122], cable_b: [1.57696, 0.878157, -1.935043] };
const JOINTS = 10;
/** The cable to the second point is yellow, or green for those who have a kit. */
const GREEN = [0.203922, 0.396078, 0.286275, 1];
/** Metres that cables stay above what the bomb stands on. */
const THICK = 0.008;
const TRIES = 60;

/**
 * How a cable of `joints` pieces of a `length` hangs from `from` to `to`, above
 * `floor`. Always worked out from the same start, so a moment looks the same every time.
 */
export function hang(from, to, { length, floor, joints = JOINTS }) {
  const last = joints - 1;
  const slack = Math.max(0, length * last - from.distanceTo(to));
  const points = Array.from({ length: joints }, (_, index) => {
    const share = index / last;
    const point = from.clone().lerp(to, share);
    point.y -= Math.min(slack, 0.6) * 2 * share * (1 - share);
    return point;
  });
  const way = new THREE.Vector3();
  for (let turn = 0; turn < TRIES; turn++) {
    for (let index = 1; index < last; index++) points[index].y = Math.max(floor, points[index].y - 0.004);
    for (let index = 0; index < last; index++) {
      const [a, b] = [points[index], points[index + 1]];
      way.subVectors(b, a);
      const far = way.length() || 1e-6;
      // Both ends are tied down.
      const [left, right] = [index ? 1 : 0, index + 1 < last ? 1 : 0];
      if (left + right) way.multiplyScalar((far - length) / far / (left + right));
      if (left) a.add(way);
      if (right) b.sub(way);
    }
  }
  for (const point of points.slice(1, last)) point.y = Math.max(floor, point.y);
  return points;
}

export class Multimeter {
  constructor(looks, scene) {
    Object.assign(this, { looks, scene, point: [0, 0, 0] });
  }

  /** Resolves once it can be shown. */
  ready() {
    return (this.work ??= this.make());
  }

  async make() {
    const [gltf, bomb] = await Promise.all([load("part-multimeter"), load("weapon-c4")]);
    const { root, materials } = await this.looks.dress(gltf, this.point, { casts: true });
    if (this.gone) return this.looks.free(materials);
    this.materials = materials;
    this.yellow = materials.find(({ name }) => /cable_b/.test(name));
    this.body = root;
    this.body.matrixAutoUpdate = false;
    root.updateMatrixWorld(true);
    this.meter = root.getObjectByName("multimeter");
    this.cables = Object.entries(CABLES).map(([name, at]) => ({ at: new THREE.Vector3(...at).multiplyScalar(INCH), bones: Array.from({ length: JOINTS }, (_, index) => root.getObjectByName(`${name}00${index}`)) }));
    this.length = this.cables[0].bones[1].position.length();
    bomb.scene.updateMatrixWorld(true);
    this.socket = bomb.scene.getObjectByName("weapon_offset").matrixWorld;
  }

  /** `hand` is the bone that holds it, `bomb` where the bomb stands as a matrix of the scene, `kit` whether they have one. */
  show(hand, bomb, kit) {
    if (!this.body) return;
    hand.updateWorldMatrix(true, false);
    this.body.matrix.copy(hand.matrixWorld).multiply(GRIP);
    if (!this.body.parent) this.scene.add(this.body);
    this.body.updateMatrixWorld(true);
    const middle = new THREE.Vector3().setFromMatrixPosition(this.body.matrix);
    this.point.splice(0, 3, middle.z / INCH, middle.x / INCH, middle.y / INCH);
    const floor = new THREE.Vector3().setFromMatrixPosition(bomb).y + THICK;
    const socket = bomb.clone().multiply(this.socket);
    for (const { at, bones } of this.cables) this.lay(bones, hang(bones[0].getWorldPosition(new THREE.Vector3()), at.clone().applyMatrix4(socket), { length: this.length, floor }));
    if (this.kit !== kit) this.paint(kit);
  }

  /** Puts bones along points, each looking at the next, without twisting the cable. */
  lay(bones, points) {
    const turn = bones[0].parent.getWorldQuaternion(new THREE.Quaternion());
    const [along, way, size] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(1, 1, 1)];
    bones.forEach((bone, index) => {
      if (index + 1 < points.length) {
        way.subVectors(points[index + 1], points[index]).normalize();
        turn.premultiply(new THREE.Quaternion().setFromUnitVectors(along.set(1, 0, 0).applyQuaternion(turn), way));
      }
      const inside = new THREE.Matrix4().compose(points[index], turn, size).premultiply(bone.parent.matrixWorld.clone().invert());
      inside.decompose(bone.position, bone.quaternion, bone.scale);
      bone.updateMatrixWorld(false);
    });
  }

  paint(kit) {
    this.kit = kit;
    const tint = this.yellow?.uniforms.uTint?.value;
    if (!tint) return;
    this.plain ??= tint.toArray();
    tint.fromArray(kit ? GREEN : this.plain);
  }

  hide() {
    this.body?.removeFromParent();
  }

  dispose() {
    this.gone = true;
    this.hide();
    if (this.materials) this.looks.free(this.materials);
  }
}
