// Takes the sounds a round can hold out of the game: the files, how loud each is
// from how far, and which ones reloading, drawing and throwing make when.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { WANTED } from "../src/cs2/sounds/names.js";
import { files, parse } from "./kv3.mjs";

const run = promisify(execFile);
const EVENTS = "soundevents/";
/** Files of sound events that are read; the rest is music, voices and other maps. */
const BOOKS = [...["weapons", "player", "footsteps", "physics", "world"].map((name) => `game_sounds_${name}`), "vo/announcer/game_sounds_cs2_classic"];
const SURFACES = "surfaceproperties/surfaceproperties.vsurf";
/** What people do that has sounds of its own in the animation. */
const MOVES = ["draw", "reload", "reload_empty", "shoot1", "pullpin", "throw_overhand", "throw_underhand", "plant", "light_miss1", "light_hit1", "light_backstab", "heavy_hit1", "heavy_backstab"];
/** Nobody hears the difference above this many bits a second. */
const BITRATE = { 1: "96k", 2: "160k" };
/** How many files are packed at once. */
const LANES = 8;

/**
 * Writes sounds.json at `target` with the sounds beside it in `sounds/`.
 * `guns` is where the first-person animations of every gun are: folder and ending, by name.
 */
export async function exportSounds(target, folder, archive, guns, vrf) {
  const print = async (paths, block = ["-b", "DATA"]) => (await vrf(folder, ["-i", archive, "-f", paths.join(","), ...block])).stdout;
  const [books, clips, surfaces, mixer] = await Promise.all([
    print(BOOKS.map((name) => `${EVENTS}${name}.vsndevts_c`)), readClips(print, guns), print([`${SURFACES}_c`]).then(readSurfaces),
    vrf(folder, ["-i", archive, "-o", folder, "-f", "scripts/soundmixers.txt"]).then(() => readFile(join(folder, "scripts/soundmixers.txt"), "utf8")).then(readMixer),
  ]);
  const known = new Map([...files(books)].flatMap(([, book]) => Object.entries(book)).map(([name, event]) => [name.toLowerCase(), event]));
  const events = {}, wanted = new Set();
  const gather = (name) => {
    const key = name.toLowerCase(), event = known.get(key);
    if (!event || events[key]) return;
    const read = readEvent(event, mixer);
    // Some only exist to be silent.
    if (!read) return;
    events[key] = read;
    read.files?.forEach((file) => wanted.add(file));
    read.also?.forEach(gather);
  };
  for (const name of [...WANTED, ...Object.values(surfaces), ...Object.values(clips).flatMap((moves) => Object.values(moves).flat().map(([, name]) => name))]) gather(name);
  const size = await pack([...wanted], { target, folder, archive, vrf });
  const text = JSON.stringify({ kind: size.kind, events, clips, surfaces });
  await writeFile(`${target}.part`, text);
  await rename(`${target}.part`, target);
  return size.bytes + text.length;
}

/** What the browser needs of a sound event, with short names for what most of them have. */
function readEvent(event, mixer) {
  const list = (value) => [value ?? []].flat().filter(Boolean);
  const paths = list(event.vsnd_files_track_01).filter((path) => !path.includes("common/null")).map((path) => path.replace(/^sounds\/|\.vsnd$/g, ""));
  const volume = round((event.volume ?? 1) * (mixer[event.mixgroup] ?? 1));
  const also = event.enable_child_events === false ? [] : list(event.soundevent_01).map((name) => name.toLowerCase());
  if (!(paths.length && volume) && !also.length) return null;
  const random = (name) => {
    const [low = 0, high = 0] = [event[`${name}_random_min`], event[`${name}_random_max`]];
    return low || high ? [round(low), round(high)] : undefined;
  };
  const curve = (name, wanted = event[`use_${name}_mapping_curve`]) => (wanted && event[`${name}_mapping_curve`]?.length ? event[`${name}_mapping_curve`].map((point) => point.slice(0, 4).map(round)) : undefined);
  const offset = event.position_offset?.some(Boolean) ? event.position_offset : undefined;
  return {
    files: volume && paths.length ? paths : undefined, volume, also: also.length ? also : undefined,
    pitch: event.pitch === 1 ? undefined : event.pitch, pitches: random("pitch"), volumes: random("volume"), delay: event.delay || undefined,
    distance: curve("distance_volume", true), stereo: curve("distance_unfiltered_stereo"), time: curve("time_volume"),
    offset, walls: event.occlusion_intensity || undefined, dulls: event.distance_effect_mix || undefined,
    // The rest moves along with whoever makes it.
    stays: event.use_world_position || undefined, own: list(event.metadata).includes("localplayeronly") || undefined,
  };
}

const round = (value) => Math.round(value * 1e5) / 1e5;

/** How loud the game plays each group of sounds. */
function readMixer(text) {
  return Object.fromEntries(parse(text).SoundMixers.Default_Mix.map(({ mixgroup, vol }) => [mixgroup, vol]));
}

/** What a bullet sounds like going into every surface. */
function readSurfaces(text) {
  const [[, data]] = files(text);
  const list = Object.values(data).find(Array.isArray) ?? [];
  return Object.fromEntries(list.filter(({ audiosounds }) => audiosounds?.bulletimpact).map(({ surfacePropertyName, audiosounds }) => [surfacePropertyName.toLowerCase(), audiosounds.bulletimpact]));
}

/** The sounds of every gun's animations: `[second, name]`, by gun and what is done with it. */
async function readClips(print, guns) {
  const path = (folder, move, ending) => `animation/anims/viewmodel/${folder}/${move}_${ending}.vnmclip_c`;
  const text = await print(Object.values(guns).flatMap(([folder, ending]) => MOVES.map((move) => path(folder, move, ending))));
  const heard = new Map();
  // The poses make these large, so only the end of each is looked at.
  for (const part of text.split(/^(?=\[\d+\/\d+\] )/m)) {
    const [, file] = /^\[\d+\/\d+\] (\S+)/.exec(part) ?? [], [, length] = /m_flDuration = ([\d.]+)/.exec(part) ?? [];
    if (!file || !length) continue;
    const events = [...part.matchAll(/_class = "CNmSoundEvent"\s+m_flStartTime =\s+\{\s+m_flValue = ([\d.e-]+)[\s\S]*?m_name = "([^"]*)"/g)];
    if (events.length) heard.set(file, events.map(([, share, name]) => [Math.round(share * length * 1000) / 1000, name]));
  }
  return Object.fromEntries(Object.entries(guns).map(([gun, [folder, ending]]) => [gun, Object.fromEntries(MOVES.map((move) => [move, heard.get(path(folder, move, ending))]).filter(([, events]) => events))]));
}

/** Exports sounds and makes them small if ffmpeg is there; it does not have to be. */
export async function pack(names, { target, folder, archive, vrf, into = "sounds", bitrate = BITRATE }) {
  await vrf(folder, ["-i", archive, "-o", folder, "-d", "-f", names.map((name) => `sounds/${name}.vsnd_c`).join(","), "--threads", "8", "-q"]);
  const small = await run("ffmpeg", ["-hide_banner", "-encoders"]).then(({ stdout }) => stdout.includes("libopus"), () => false);
  const waiting = [...names], kinds = {}, missing = [];
  let bytes = 0;
  await Promise.all(Array.from({ length: LANES }, async () => {
    for (let name = waiting.pop(); name; name = waiting.pop()) {
      const made = ["wav", "mp3"].map((kind) => join(folder, "sounds", `${name}.${kind}`)).find(existsSync);
      if (!made) {
        missing.push(name);
        continue;
      }
      const kind = small ? "ogg" : made.split(".").pop(), file = join(dirname(target), into, `${name}.${kind}`);
      await mkdir(dirname(file), { recursive: true });
      if (small) await squeeze(made, `${file}.part`, bitrate);
      else await copyFile(made, `${file}.part`);
      await rename(`${file}.part`, file);
      if (kind !== "ogg") kinds[name] = kind;
      bytes += (await stat(file)).size;
    }
  }));
  if (missing.length) console.warn(`sounds: the game has no ${missing.join(", ")}`);
  return { bytes, kind: small ? "ogg" : kinds };
}

async function squeeze(from, to, bitrate) {
  const channels = await readFile(from).then((bytes) => (bytes.toString("latin1", 0, 4) === "RIFF" ? bytes.readUInt16LE(22) : 2));
  await run("ffmpeg", ["-v", "error", "-y", "-i", from, "-map", "0:a", "-c:a", "libopus", "-b:a", bitrate[channels] ?? bitrate[2], "-f", "ogg", to]);
}
