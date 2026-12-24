import { expect, test } from "bun:test";
import { fall, lying, unpack } from "./cs2/ragdoll.js";

const STRAIGHT = [0, 0, 0, 1, 0, 0, 0, 1];
const at = (x) => [x, ...STRAIGHT.slice(1)];
const part = (bone, mass) => ({ bone, mass, inertia: 7, damping: 2, radius: 4, ends: [[2, 0, 0], [16, 0, 0]] });
/** Three rods in a row, upright. */
const body = {
  parts: [part("pelvis", 50), part("spine", 40), part("head_0", 12)],
  joints: [[0, 1], [1, 2]].map(([a, b]) => ({ a, b, frameA: at(18), frameB: at(0), swing: 0.5, twist: [-0.5, 0.5], friction: 0.3 })),
};
const UP = [0, -Math.SQRT1_2, 0, Math.SQRT1_2];
const bones = [10, 28, 46].map((z) => ({ at: [0, 0, z], turned: UP }));
const ground = [-500, -500, 0, 500, -500, 0, 0, 900, 0];
const apart = (a, b) => Math.hypot(...a.map((value, axis) => value - b[axis]));

test("a body starts as it stood and ends lying on the ground", () => {
  const fell = fall(body, { bones, ground, hit: { at: [0, 0, 50], push: [-15000, 0, 0] } });
  lying(fell, 0).forEach((bone, index) => expect(apart(bone.at, bones[index].at)).toBeLessThan(0.01));
  const rest = lying(fell, 1e6);
  for (const { at } of rest) expect(at[2]).toBeWithin(2, 9);
  // Pushed that way, and still in one piece.
  expect(rest[2].at[0]).toBeLessThan(-20);
  for (const index of [1, 2]) expect(Math.abs(apart(rest[index].at, rest[index - 1].at) - 18)).toBeLessThan(0.7);
});

test("a fall is the same however it is looked at", () => {
  const [forwards, jumped] = [0, 1].map(() => fall(body, { bones, ground, velocity: [200, 0, 0] }));
  for (let tick = 0; tick < 40; tick += 0.5) lying(forwards, tick);
  expect(lying(jumped, 39.5)).toEqual(lying(forwards, 39.5));
  // Looking ahead does not work out more than was asked for.
  expect(forwards.frames.length).toBeLessThan(42);
});

test("without any ground it stops at the floor", () => {
  const rest = lying(fall(body, { bones, velocity: [80, 0, 0], floor: -100 }), 1e6);
  for (const { at } of rest) expect(at[2]).toBeWithin(-98, -90);
});

test("reads packed ground", () => {
  const text = btoa(String.fromCharCode(...new Uint8Array(new Int16Array([4, -8, 1]).buffer)));
  expect(unpack(text, [100, 200, 300])).toEqual([101, 198, 300.25]);
});
