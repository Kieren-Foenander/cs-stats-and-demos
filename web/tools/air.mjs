#!/usr/bin/env bun
// Takes what a map sounds like when nothing happens out of the game, for this
// computer only. `air.mjs <map>` writes sounds/air/<map>.ogg.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { airOf } from "../src/cs2/air.js";

const run = promisify(execFile);
const home = homedir();
const [map] = process.argv.slice(2);
if (!/^\w+$/.test(map ?? "")) throw new Error("Usage: air.mjs <map>");
const data = join(process.env.XDG_DATA_HOME ?? join(home, ".local/share"), "omarcs");
const pak = [".local/share/Steam", ".steam/steam"].map((steam) => join(home, steam, "steamapps/common/Counter-Strike Global Offensive/game/csgo/pak01_dir.vpk")).find(existsSync);
if (!pak) throw new Error("Could not find a local CS2 install.");
const output = join(process.env.OMARCS_ASSETS ?? join(data, "web/v2"), "sounds/air");
await mkdir(output, { recursive: true });
const folder = await mkdtemp(join(output, ".work-"));
try {
  const bed = airOf(map);
  await run(process.env.OMARCS_VRF ?? join(data, "vrf-21.2/Source2Viewer-CLI"), ["-i", pak, "-o", folder, "-d", "-f", `sounds/${bed}.vsnd_c`, "-q"], { cwd: folder });
  const from = join(folder, "sounds", bed.split("/").slice(0, -1).join("/"));
  const [made] = (await readdir(from)).filter((name) => /\.(mp3|wav)$/.test(name));
  if (!made) throw new Error(`The game has no ${bed}.`);
  const part = join(folder, "air.ogg");
  await run("ffmpeg", ["-v", "error", "-i", join(from, made), "-map", "0:a:0", "-ac", "2", "-ar", "48000", "-c:a", "libvorbis", "-q:a", "5", part]);
  await rename(part, join(output, `${map}.ogg`));
} finally {
  await rm(folder, { recursive: true, force: true });
}
