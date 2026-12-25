import { expect, test } from "bun:test";
import { Round } from "./round.js";

/** Someone who fires an AWP at 100, has the pistol out from 102 to 111, and then the AWP again. */
function quickSwitch() {
  const held = [[0, 1], [102, 2], [111, 1]];
  const detail = { from: 0, to: 1000, grenades: [], items: { 1: { name: "AWP" }, 2: { name: "USP-S" } }, players: { me: { held } }, fired: [[100, "me", "weapon_awp"], [300, "me", "weapon_awp"]] };
  const about = { number: 1, live: 0, officialEnd: 1000, kills: [], players: [{ steamId: "me", side: "CT" }], bomb: [] };
  return new Round({ players: [{ steamId: "me" }] }, about, detail, null);
}

test("only the gun that fired kicks, not the one taken out after it", () => {
  const round = quickSwitch();
  expect(round.kicked(0, 101)).toBe(1);
  expect(round.kicked(0, 102)).toBe(Infinity);
  expect(round.kicked(0, 110.5)).toBe(Infinity);
  // Back in their hands it does not fire again either.
  expect(round.kicked(0, 112)).toBe(Infinity);
  expect(round.kicked(0, 304)).toBe(4);
  expect(round.fired(0, 110)).toBe(10);
});
