import { expect, test } from "bun:test";
import * as THREE from "three";
import { hang } from "./multimeter.js";

const from = new THREE.Vector3(0, 1, 0), length = 0.13662;

test("a cable ends in the hand and in the bomb, above the ground", () => {
  const to = new THREE.Vector3(0.5, 0.05, 0.2), points = hang(from, to, { length, floor: 0.01 });
  expect(points[0].distanceTo(from)).toBeLessThan(1e-9);
  expect(points.at(-1).distanceTo(to)).toBeLessThan(1e-9);
  for (const [index, point] of points.slice(1).entries()) {
    expect(point.y).toBeGreaterThanOrEqual(0.01);
    expect(Math.abs(point.distanceTo(points[index]) - length)).toBeLessThan(0.02);
  }
});

test("a cable moves no more than its ends do", () => {
  const at = (x) => hang(from, new THREE.Vector3(x, 0.05, 0), { length, floor: 0.01 });
  const [a, b] = [at(0.5), at(0.502)];
  a.forEach((point, index) => expect(point.distanceTo(b[index])).toBeLessThan(0.01));
});
