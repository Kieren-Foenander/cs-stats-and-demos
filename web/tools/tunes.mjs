#!/usr/bin/env bun
// Writes down where the beats and drops of the music are that suits movies, for
// the public website: `bun tools/tunes.mjs`. The music itself is not in there; a
// visitor's own CS2 has it. Needs CS2 on this computer, like music.mjs.
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const music = join(process.env.OMARCS_ASSETS ?? join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local/share"), "omarcs/web/v2"), "music");
/** What montage.rs puts one after another. */
const FOR_MONTAGES = ["juelz_01", "knock2_01", "isoxo_01", "knock2_02", "fool_01", "shockone_01"].map((kit) => ({ track: `${kit}/mainmenu` }));

execFileSync("bun", ["tools/music.mjs"], { cwd: root, stdio: "inherit" });
const { recommended } = await Bun.file(join(music, "music.json")).json();
const wanted = [...recommended, ...FOR_MONTAGES.filter(({ track }) => !recommended.some((one) => one.track === track))];
execFileSync("bun", ["tools/music.mjs", ...wanted.map(({ track }) => track.split("/")[0])], { cwd: root, stdio: "inherit" });
const tunes = await Promise.all(wanted.map(async ({ track, mood }) => {
  const { heard, ...tune } = await Bun.file(join(music, `${track}.json`)).json();
  return { track, mood, ...tune };
}));
await Bun.write(`${root}../crates/omarcs/src/movie/tunes.json`, `[\n${tunes.map((tune) => JSON.stringify(tune)).join(",\n")}\n]\n`);
console.log(`${tunes.length} tunes`);
