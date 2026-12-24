import { expect, test } from "bun:test";
import * as THREE from "three";
import { SoundBank } from "./bank.js";
import { chance, curveAt, heardFrom, paceOf } from "./curves.js";
import { listSounds, whereIs } from "./heard.js";
import { earOf } from "./live.js";
import { decibels, gainOf, limit, peaks } from "./limit.js";
import { Clock, runsOf } from "./mix.js";
import { hashOf, nameOf } from "./names.js";

const still = { at: [0, 0, 0], yaw: 0, pitch: 0 };

test("names of sounds are found again by the hash a Demo has", () => {
  expect(nameOf(hashOf("CT_Concrete.StepLeft"))).toBe("CT_Concrete.StepLeft");
  expect(hashOf("ct_concrete.stepleft")).toBe(hashOf("CT_Concrete.StepLeft"));
  expect(nameOf(1)).toBeFalsy();
});

test("curves go through their points and stay flat outside", () => {
  const curve = [[0, 1, 0, 0], [1000, 0.5, 0, 0], [2000, 0, 0, 0]];
  expect([-5, 0, 1000, 2000, 9000].map((x) => curveAt(curve, x))).toEqual([1, 1, 0.5, 0, 0]);
  expect(curveAt(curve, 500)).toBeCloseTo(0.75);
});

test("what is on the left comes from the left, and behind from behind", () => {
  const from = (at, ear = still) => heardFrom({}, at, ear).from.map((value) => Math.round(value * 100) / 100 + 0);
  expect(from([0, 100, 0])).toEqual([-1, 0, 0]);
  expect(from([-100, 0, 0])).toEqual([0, 0, 1]);
  expect(from([0, 100, 0], { ...still, yaw: 90 })).toEqual([0, 0, -1]);
  // Looking down at it.
  expect(from([0, 0, -100], { ...still, pitch: 90 })).toEqual([0, 0, -1]);
});

test("walls make a sound quieter and duller, if it minds them", () => {
  const [open, behind, through] = [heardFrom({ walls: 1 }, [500, 0, 0], still, 0), heardFrom({ walls: 1 }, [500, 0, 0], still, 1), heardFrom({}, [500, 0, 0], still, 1)];
  expect(behind.gain).toBeLessThan(open.gain / 2);
  expect(behind.cutoff).toBeLessThan(open.cutoff / 2);
  expect(through.gain).toBe(open.gain);
});

test("slow motion pulls sounds down, hurry hardly lifts them", () => {
  expect(paceOf(0.5)).toBe(0.5);
  expect(paceOf(4)).toBeLessThan(2);
});

test("chance is the same every time and spread out", () => {
  expect(chance("a", 1)).toBe(chance("a", 1));
  const mean = Array.from({ length: 2000 }, (_, index) => chance("step", index)).reduce((sum, value) => sum + value) / 2000;
  expect(mean).toBeGreaterThan(0.47);
  expect(mean).toBeLessThan(0.53);
});

test("the limiter keeps peaks under its ceiling and leaves quiet parts alone", () => {
  const rate = 48000, wave = Float32Array.from({ length: rate }, (_, at) => (at > 20000 && at < 24000 ? 3 : 0.3) * Math.sin(at * 0.7)), before = wave.slice();
  const lowered = limit([wave], rate);
  expect(lowered).toBeCloseTo(decibels(gainOf(-1) / 3), 0);
  expect(Math.max(...peaks([wave]))).toBeLessThan(gainOf(-0.8));
  expect(wave.slice(0, 19000)).toEqual(before.slice(0, 19000));
  expect(wave[47000]).toBeCloseTo(before[47000], 2);
});

test("a wave that peaks between samples counts as loud as it gets", () => {
  // A quarter of the rate, an eighth of a turn off: every sample is at 0.707.
  const wave = Float32Array.from({ length: 400 }, (_, at) => Math.sin((Math.PI / 2) * at + Math.PI / 4));
  expect(peaks([wave])[200]).toBeCloseTo(1, 1);
});

test("a ramp is turned around exactly: when a tick comes by, and how fast", () => {
  const round = {}, ramp = { round, start: 10, seconds: 2, tickAt: (second) => 1000 + 64 * (second < 1 ? second : 1 + (second - 1) * 0.25) };
  const clock = new Clock([ramp]);
  expect(clock.secondAt(1032)).toBeCloseTo(10.5, 3);
  expect(clock.secondAt(1072)).toBeCloseTo(11.5, 3);
  expect(clock.speedAt(10.5)).toBeCloseTo(1, 3);
  expect(clock.speedAt(11.5)).toBeCloseTo(0.25, 3);
});

test("pieces that go on where the last stopped are not cut", () => {
  const round = {}, piece = (start, from) => ({ round, start, seconds: 1, tickAt: (second) => from + second * 64 });
  expect(runsOf([piece(0, 100), piece(1, 164), piece(2, 500), { ...piece(3, 564), round: {} }]).map((run) => run.length)).toEqual([2, 1, 1]);
});

/** A round with one player who stands still and fires a pistol twice. */
function small() {
  const detail = { from: 0, to: 640, fired: [[100, "1", "weapon_deagle"], [130, "1", "weapon_deagle"]], shots: [[100, "1", [0, 0, 64], [1, 0, 0], 500, [-1, 0, 0], "metal"]], damages: [], grenades: [], fires: [], blinds: [], bombs: [], players: {}, sounds: [[90, hashOf("CT_Concrete.StepLeft"), "1", [0, 0, 0]], [90, hashOf("CT_Concrete.StepLeft"), "1", [0, 0, 0]]] };
  const state = { origin: [0, 0, 0], health: 100, duck: 0 };
  return { detail, match: { players: [{}] }, sides: [3], seats: new Map([["1", 0]]), items: new Map(), deaths: new Map(), shots: new Map(), about: { bomb: [], end: 600, winner: "CT" }, ticks: { row: () => state, at: () => state }, track: () => null, steamId: () => "1", chores: () => [[]] };
}

test("a round is its steps, shots, impacts and who won, in order", () => {
  const round = small(), sounds = listSounds(round, { surfaces: { metal: "Metal.Hit" } });
  expect(sounds.map(({ tick }) => tick)).toEqual(sounds.map(({ tick }) => tick).sort((a, b) => a - b));
  expect(sounds.filter(({ event }) => event === "CT_Concrete.StepLeft").length).toBe(1);
  expect(sounds.filter(({ event }) => /deagle/i.test(event)).map(({ tick, seat }) => [tick, seat])).toEqual([[100, 0], [130, 0]]);
  expect(sounds.find(({ event }) => event === "Metal.Hit").at).toEqual([500, 0, 64]);
  expect(sounds.at(-1)).toMatchObject({ tick: 600, ui: true });
});

test("a bullet is heard where it passes the ear", () => {
  const passing = listSounds(small()).find(({ line }) => line);
  expect(whereIs(passing, small(), {}, 100, [200, 50, 64])).toEqual([200, 0, 64]);
});

test("the one who shoots hears the hit differently than those who look on", () => {
  const bank = new SoundBank();
  bank.book = { events: { "hit.onlooker": {}, "hit.victim": {}, "hit.attackerfeedback": {} } };
  const hit = { event: "hit.Onlooker", seat: 1, by: 2, weapon: "ak47" };
  expect([null, 1, 2, 3].map((viewpoint) => bank.nameFor(hit, viewpoint).toLowerCase())).toEqual(["hit.onlooker", "hit.victim", "hit.attackerfeedback", "hit.onlooker"]);
});

test("the ear is where the camera is and faces the same way", () => {
  const camera = new THREE.PerspectiveCamera(), radians = Math.PI / 180, unit = 0.0254;
  // As the replay places it: yaw 30, looking down by 10, at 100, 200, 300.
  camera.position.set(200 * unit, 300 * unit, 100 * unit);
  camera.rotation.set(-10 * radians, 30 * radians + Math.PI, 0, "YXZ");
  camera.updateMatrixWorld();
  const { at, yaw, pitch } = earOf(camera, unit);
  [100, 200, 300].forEach((value, axis) => expect(at[axis]).toBeCloseTo(value));
  expect(yaw).toBeCloseTo(30);
  expect(pitch).toBeCloseTo(10);
});
