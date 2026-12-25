import { expect, test } from "bun:test";
import { endOf, hear } from "./hear.js";

const seconds = (count, level) => Array(count).fill(level);

test("a song is over where it fades, not where it takes a breath", () => {
  expect(endOf([...seconds(60, -10), ...seconds(20, -24), ...seconds(60, -10), ...seconds(20, -30)])).toBeWithin(138, 144);
  expect(endOf(seconds(30, -12))).toBe(30);
  expect(endOf([-9])).toBe(1);
});

test("finds the beat of a click", () => {
  const rate = 22050;
  const samples = new Float32Array(rate * 24);
  for (let beat = 0; beat < 48; beat++) for (let at = 0; at < 400; at++) samples[beat * (rate / 2) + at] = Math.sin(at / 3) * (1 - at / 400);
  const { bpm, beats, until } = hear(samples, rate);
  expect(bpm).toBeCloseTo(120, 0);
  expect(beats.length).toBeGreaterThan(40);
  expect(until).toBe(24);
});
