#!/usr/bin/env bun
// Lists the music kits CS2 has and takes the ones out that a movie wants, for
// this computer only. `music.mjs` writes music/music.json, `music.mjs <kit>` a
// kit's pieces to music/<kit>/: kit.json says which file is which, and beside
// each piece that suits a movie is a .json with its beats and drops.
// `music.mjs --own <file> <output.json>` listens to somebody's own file.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import { promisify } from "node:util";
import { analyse } from "../src/cs2/music/analyse.js";
import { readKeyValues } from "./items.mjs";

const run = promisify(execFile);
const home = homedir();
const data = join(process.env.XDG_DATA_HOME ?? join(home, ".local/share"), "omarcs");
const LIST = "music/music.json";
/** Goes up when `analyse` hears better than before, so that music is listened to again. */
const HEARD = 2;
const HEAD = /^\[\d+\/\d+\] sounds\/music\/(\w+)\/(\w+)\.vsnd_c$/, LENGTH = /^Duration: \S+ \(([\d.]+)\)/m;

/** Pieces that are music for longer than a moment. The rest are stings for a few seconds of a round. */
const WORTH = /^(mainmenu|roundmvpanthem(_\d+)?|bombplanted|startofmatch|endofmatch|chooseteam)$/;
/** Samples a second that are plenty to find beats in. */
const RATE = 22050;
/**
 * Full and loud from the first second, also on small speakers, with a build and
 * a clear drop on a steady beat: picked by measuring all of them above 300 Hz
 * and listening to the best.
 */
const RECOMMENDED = [
  { track: "fool_01/mainmenu", bpm: 110, mood: "bright synth riff over a hard backbeat; a long snare build at 146 into an enormous second drop at 157" },
  { track: "shockone_01/mainmenu", bpm: 175, mood: "fast and aggressive, a build at 143 into its biggest drop at 154" },
  { track: "twerl_01/mainmenu", bpm: 87, mood: "melodic and euphoric, full from the start" },
  { track: "isoxo_01/mainmenu", bpm: 126, mood: "driving: one held breath, then the drop and no let-up" },
  { track: "skog_01/mainmenu", bpm: 110, mood: "heavy and dense, a short quiet start and then a wall of sound to the end" },
  { track: "selectiveresponse_01/mainmenu", bpm: 150, mood: "relentless: fades to nothing, then four hits a bar at full force" },
  { track: "seanmurray_01/mainmenu", bpm: 145, mood: "cinematic: machines and a growl that open into a full orchestra" },
  { track: "noisia_01/mainmenu", bpm: 86, mood: "dark and sparse, with almost nothing small speakers can play in its first half minute" },
];

/** Every kit, `{ kit, name, pieces: { mainmenu: seconds, … } }`, by name. */
export function readKits(items, words, sounds) {
  const names = new Map([...words.matchAll(/^\s*"(musickit_\w+)"\s+"((?:[^"\\]|\\.)*)"/gim)].map(([, key, name]) => [key.toLowerCase(), name.trim()]));
  const called = new Map(Object.values(readKeyValues(items).items_game.music_definitions).map(({ name, loc_name: key }) => [name, names.get(key?.slice(1).toLowerCase())]));
  const kits = new Map();
  for (const part of sounds.split(/^(?=\[\d+\/\d+\] )/m)) {
    const [, kit, piece] = HEAD.exec(part.split("\n", 1)[0].trim()) ?? [], [, seconds] = LENGTH.exec(part) ?? [];
    if (!kit || !seconds) continue;
    if (!kits.has(kit)) kits.set(kit, { kit, name: called.get(kit) ?? kit, pieces: {} });
    kits.get(kit).pieces[piece] = Math.round(seconds * 100) / 100;
  }
  return [...kits.values()].sort((a, b) => a.name.localeCompare(b.name));
}

const pick = (kits) => RECOMMENDED.flatMap((choice) => {
  const [name, piece] = choice.track.split("/"), kit = kits.find((kit) => kit.kit === name);
  return kit?.pieces[piece] ? [{ ...choice, name: kit.name, seconds: kit.pieces[piece] }] : [];
});

async function list({ vrf, output, folder }) {
  const [sounds] = await Promise.all([vrf(["-f", "sounds/music/", "-e", "vsnd_c", "-b", "DATA"]), vrf(["-o", folder, "-f", "scripts/items/items_game.txt,resource/csgo_english.txt"])]);
  const [items, words] = await Promise.all(["scripts/items/items_game.txt", "resource/csgo_english.txt"].map((name) => readFile(join(folder, name), "utf8")));
  const kits = readKits(items, words, sounds.stdout);
  const recommended = pick(kits);
  await mkdir(join(output, "music"), { recursive: true });
  await put(join(output, LIST), JSON.stringify({ recommended, kits }));
  console.log(`${LIST}: ${kits.length} kits`);
}

async function take(kit, { vrf, output, folder }) {
  await vrf(["-o", folder, "-d", "-f", `sounds/music/${kit}/`, "-e", "vsnd_c", "--threads", "8", "-q"]);
  const from = join(folder, "sounds/music", kit), to = join(output, "music", kit);
  const made = (await readdir(from)).filter((name) => /\.(mp3|wav)$/.test(name));
  await mkdir(to, { recursive: true });
  // As the game has them: they are as small as they can be without losing more.
  await Promise.all(made.map(async (name) => {
    await copyFile(join(from, name), join(to, `${name}.part`));
    await rename(join(to, `${name}.part`), join(to, name));
  }));
  await put(join(to, "kit.json"), JSON.stringify({ kit, files: Object.fromEntries(made.map((name) => [name.replace(/\.\w+$/, ""), name])) }));
  console.log(`${kit}: ${made.length} pieces`);
}

/** Listens to every piece of a kit that suits a movie, one after the other. */
async function study({ kit, name }, output) {
  const folder = join(output, "music", kit), { files } = JSON.parse(await readFile(join(folder, "kit.json"), "utf8"));
  for (const [piece, file] of Object.entries(files)) {
    const target = join(folder, `${piece}.json`);
    if (WORTH.test(piece) && !(await heard(target))) await listen(join(folder, file), target, name);
  }
}

const heard = async (target) => existsSync(target) && JSON.parse(await readFile(target, "utf8")).heard === HEARD;

/** Writes what `analyse` hears in a file: `{ name, seconds, bpm, beats, drops, best }`. */
async function listen(file, target, name) {
  const { stdout } = await run("ffmpeg", ["-v", "error", "-i", file, "-map", "0:a:0", "-ac", "1", "-ar", String(RATE), "-f", "f32le", "-"], { encoding: "buffer", maxBuffer: 1 << 30 }).catch((problem) => {
    throw new Error(problem.code === "ENOENT" ? "Finding the beat of music needs ffmpeg." : `${file} is not music that can be read.`);
  });
  const samples = new Float32Array(stdout.buffer.slice(stdout.byteOffset, stdout.byteOffset + (stdout.length & ~3))), short = (value) => Math.round(value * 1000) / 1000;
  const { bpm, beats, drops, best } = analyse(samples, RATE);
  await put(target, JSON.stringify({ heard: HEARD, name, seconds: short(samples.length / RATE), bpm, beats: beats.map(short), drops: drops.map(short), best: best === null ? null : short(best) }));
}

/** What a file says it is called, or else its own name. */
async function titleOf(file) {
  const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "format_tags=artist,title", "-of", "json", file]).catch(() => ({ stdout: "{}" }));
  const { artist, title } = JSON.parse(stdout).format?.tags ?? {};
  return title ? [artist, title].filter(Boolean).join(", ") : basename(file, extname(file));
}

async function own(file, target) {
  if (!file || !target) throw new Error("Usage: music.mjs --own <file> <output.json>");
  if (!existsSync(file)) throw new Error(`There is no file ${file}.`);
  await mkdir(dirname(target), { recursive: true });
  await listen(file, target, await titleOf(file));
}

async function put(target, text) {
  await writeFile(`${target}.part`, text);
  await rename(`${target}.part`, target);
}

async function main(kits) {
  const pak = [".local/share/Steam", ".steam/steam"].map((steam) => join(home, steam, "steamapps/common/Counter-Strike Global Offensive/game/csgo/pak01_dir.vpk")).find(existsSync);
  const exporter = process.env.OMARCS_VRF ?? join(data, "vrf-21.2/Source2Viewer-CLI"), output = process.env.OMARCS_ASSETS ?? join(data, "web/v2");
  if (!pak) throw new Error("Could not find a local CS2 install.");
  if (!existsSync(exporter)) throw new Error(`Missing ${exporter}. Run \`omarcs serve\` once to install it.`);
  const odd = kits.find((kit) => !/^\w+$/.test(kit));
  if (odd) throw new Error(`Not a music kit: ${odd}`);
  await mkdir(output, { recursive: true });
  const since = (await stat(pak)).mtimeMs, fresh = async (name) => ((await stat(join(output, name)).catch(() => null))?.mtimeMs ?? 0) > since;
  const folder = await mkdtemp(join(output, ".work-"));
  // The exporter leaves a log where it runs.
  const tools = { output, folder, vrf: (args) => run(exporter, ["-i", pak, ...args], { cwd: folder, maxBuffer: 1 << 28 }) };
  try {
    if (!(await fresh(LIST))) await list(tools);
    const { kits: known, recommended } = JSON.parse(await readFile(join(output, LIST), "utf8"));
    // Taste changes more often than the game does.
    if (JSON.stringify(recommended) !== JSON.stringify(pick(known))) await put(join(output, LIST), JSON.stringify({ recommended: pick(known), kits: known }));
    for (const name of kits) {
      const kit = known.find(({ kit }) => kit === name);
      if (!kit) throw new Error(`The game has no music kit called ${name}.`);
      if (!(await fresh(`music/${name}/kit.json`))) await take(name, tools);
      // Without ffmpeg there is still the music, only not its beat.
      await study(kit, output).catch((problem) => console.warn(problem.message));
    }
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

const [first, ...rest] = process.argv.slice(2);
if (import.meta.main) await (first === "--own" ? own(...rest) : main(process.argv.slice(2))).catch((problem) => {
  console.error(problem.message);
  process.exit(1);
});
