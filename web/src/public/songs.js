// The visitor's own songs for their movies: the files, and where the beats and
// drops in them are. Both stay in this browser.
import { decode, mono } from "../cs2/music.js";
import { audio, scripts } from "./shelf.js";
import { listen, write } from "./site.js";

/** What their tracks start with, and where the engine writes down what was heard (library.rs). */
export const OWN = "own/";
const HEARD = /^songs\/(.+)\.json$/;
/** Samples a second that are plenty to find beats in. */
const RATE = 22050;
/** Seconds. A whole set would not fit in memory. */
const [SHORTEST, LONGEST] = [10, 900];

const nameOf = (file) => file.replace(/\.\w+$/, "").replace(/[_\s]+/g, " ").trim();

/** `[{ id, name, seconds, bpm }]`, the first added first. */
export async function songs() {
  const files = Object.entries(await scripts.all());
  return files.flatMap(([path, [, text]]) => (HEARD.test(path) ? [{ id: path.match(HEARD)[1], ...JSON.parse(text) }] : [])).sort((a, b) => (a.id < b.id ? -1 : 1));
}

let last = 0;
/** Ids sort by when they were made. */
const newId = () => (last = Math.max(last + 1, Date.now())).toString(36);

export async function addSong(file) {
  const name = nameOf(file.name);
  const sound = await decode(await file.arrayBuffer(), RATE).catch(() => null);
  if (!sound) throw new Error(`${file.name} is not a song this browser can play.`);
  if (sound.duration < SHORTEST) throw new Error(`${name} is too short for a movie.`);
  if (sound.duration > LONGEST) throw new Error(`${name} is longer than ${LONGEST / 60} minutes.`);
  const about = await listen(mono(sound), RATE);
  const id = newId();
  try {
    await audio.set(id, file);
    await write("song_keep", [id, { name, seconds: sound.duration, ...about }]);
  } catch (problem) {
    await audio.delete(id);
    throw problem.name === "QuotaExceededError" ? new Error("There is no room left for it in this browser.") : problem;
  }
}

export async function removeSong(id) {
  await write("song_remove", id);
  await audio.delete(id);
}
