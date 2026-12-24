import { expect, test } from "bun:test";
import { readKits } from "../../../tools/music.mjs";
import { ducking, master } from "../music.js";
import { gainOf, peaks } from "../sounds/limit.js";
import { analyse } from "./analyse.js";
import { loudness } from "./loudness.js";

const RATE = 48000;

/** Clicks at a tempo, deeper at the start of each bar, with a loud tone under them from `drop` on. */
function clicks({ bpm, first, bars, drop }) {
  const beat = 60 / bpm, track = new Float32Array(Math.round((first + bars * 4 * beat + 1) * RATE));
  for (let index = 0; index < bars * 4; index++) {
    const from = Math.round((first + index * beat) * RATE), level = 0.4;
    for (let at = 0; at < 2400; at++) track[from + at] += level * Math.exp(-at / 500) * Math.sin(at * (index % 4 ? 0.12 : 0.012));
  }
  for (let at = Math.round((first + drop * 4 * beat) * RATE); at < track.length; at++) track[at] += 0.2 * Math.sin(at * 0.03);
  return track;
}

test("finds the tempo, the beats, the bars and the drop of a click track", () => {
  const { bpm, steady, beats, downbeats, drops, best } = analyse(clicks({ bpm: 137.3, first: 0.4, bars: 24, drop: 12 }), RATE);
  expect(bpm).toBeCloseTo(137.3, 1);
  expect(steady).toBe(true);
  for (const at of beats) expect(Math.abs(((at - 0.4) / (60 / 137.3) + 0.5) % 1 - 0.5) * (60 / 137.3)).toBeLessThan(0.01);
  expect(downbeats[0]).toBeCloseTo(0.4, 2);
  expect(best).toBeCloseTo(0.4 + (12 * 4 * 60) / 137.3, 1);
  expect(drops).toEqual([best]);
});

test("loudness is what the standard says: a tone of 997 Hz at full scale is -3 LUFS", () => {
  const tone = Float32Array.from({ length: 5 * RATE }, (_, at) => Math.sin((2 * Math.PI * 997 * at) / RATE));
  expect(loudness([tone], RATE)).toBeCloseTo(-3.01, 1);
  expect(loudness([tone, tone], RATE)).toBeCloseTo(0, 1);
  expect(loudness([new Float32Array(RATE)], RATE)).toBe(-Infinity);
});

test("a mix ends up at its loudness without going over", () => {
  const side = () => Float32Array.from({ length: 6 * RATE }, (_, at) => 0.05 * Math.sin(at * 0.05) + (at % 24000 < 300 ? 0.5 * Math.sin(at * 0.4) : 0));
  const channels = [side(), side()];
  expect(master(channels, RATE)).toBeCloseTo(-14, 0);
  expect(Math.max(...peaks([channels[0].slice(0, 100000)]))).toBeLessThan(gainOf(-0.8));
});

test("music steps back just before a shot and comes back after it", () => {
  const level = ducking(RATE, RATE, [0.5]);
  expect(level[0.48 * RATE]).toBe(1);
  expect(level[0.5 * RATE]).toBeCloseTo(gainOf(-6), 3);
  expect(level[0.9 * RATE]).toBe(1);
});

test("music kits get the names people know", () => {
  const items = '"items_game"\n{\n"music_definitions"\n{\n"3"\n{\n"name" "a_01"\n"loc_name" "#musickit_a_01"\n}\n}\n}\n', words = '"musickit_a_01"\t\t"Someone, Something"\n"musickit_a_01_desc" "No"';
  const sounds = "[1/3] sounds/music/kill_01.vsnd_c\nDuration: 00:00:01 (1.47)\n[2/3] sounds/music/a_01/mainmenu.vsnd_c\nDuration: 00:02:09 (129.8286)\n[3/3] sounds/music/b_01/mainmenu.vsnd_c\nDuration: 00:00:09 (9)\n";
  expect(readKits(items, words, sounds)).toEqual([{ kit: "b_01", name: "b_01", pieces: { mainmenu: 9 } }, { kit: "a_01", name: "Someone, Something", pieces: { mainmenu: 129.83 } }]);
});
