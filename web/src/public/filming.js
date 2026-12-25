// Makes movies in this tab: one video at a time, in a frame that films
// (studio.js), from scripts that a worker writes (writer.js). Also answers the
// questions of an agent, see agent.js.
import { films } from "./shelf.js";
import { connected, pause, readMovies, route, write } from "./site.js";

/** Goes up when the same script would look different, so that clips are filmed again. */
const LOOK = 2;
/** Agents give up on a call that takes too long, so waiting is done in turns, in seconds. */
const PATIENCE = 40;
const NO_GAME = "CS2 is not connected, which has the maps, players and music. Ask the user to choose their CS2 folder on the front page of CS Stats & Demos in their browser.";
const STILLS = "Each picture is marked with the number of its shot and its time in the movie. The last picture of a shot with a kill is just after the kill.";

/** How far each movie is that is being made or waits for its turn, by id. */
const making = new Map();
/** Videos are made one after another, and stills as well. */
const lines = { video: Promise.resolve(), stills: Promise.resolve() };

function inLine(line, act) {
  const turn = lines[line].then(act);
  lines[line] = turn.catch(() => {});
  return turn;
}

/** Has a frame do a job. `hear` gets the steps and frames it is at, and `stopper.stop` ends it early. */
function studio(told, hear = () => {}, stopper = {}) {
  const frame = document.createElement("iframe");
  Object.assign(frame, { src: "/studio.html", className: "studio-frame", title: "Filming", tabIndex: -1, ariaHidden: "true" });
  return new Promise((resolve, reject) => {
    const listen = ({ source, origin, data, ports: [port] }) => {
      if (source !== frame.contentWindow || origin !== location.origin) return;
      if (data.address) return route(data.address, port, true);
      if (data.ready) return source.postMessage({ told }, origin);
      if (data.problem) return end(reject, new Error(data.problem));
      if ("done" in data) return end(resolve, data.done);
      hear(data);
    };
    const end = (how, what) => {
      removeEventListener("message", listen);
      frame.remove();
      how(what);
    };
    stopper.stop = () => end(reject, new Error("It was removed."));
    addEventListener("message", listen);
    document.body.append(frame);
  });
}

/** Half the size and at most 30 frames a second. */
const rougher = (reel) => ({ ...reel, size: reel.size.map((side) => (side >> 2) << 1), fps: Math.min(30, reel.fps) });

async function keyOf(reel, job, clip) {
  // The music and its beats go over all clips in the end.
  const { music, ...shown } = reel;
  const words = new TextEncoder().encode(JSON.stringify([LOOK, job, clip, shown]));
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", words))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

const tracks = (files) => (files ?? []).map((track) => ({ track }));

/** Films all of a movie or a montage, and gives how long it is. */
async function shoot(id, now) {
  now.step = "Choosing the cameras";
  const { reels, starts, music, parts, seconds } = await write("film", id);
  Object.assign(now, { seconds });
  const job = now.draft ? "draft" : "video";
  const clips = reels.map((reel) => (now.draft ? rougher(reel) : reel));
  const single = clips.length === 1 && clips[0].id === id;
  for (const [index, reel] of clips.entries()) {
    if (!making.has(id)) throw new Error("It was removed.");
    const clip = single ? null : { first: index === 0, last: index === clips.length - 1 };
    const key = single ? null : await keyOf(reel, job, clip);
    if (key && (await (await films.get(reel.id, "key.txt"))?.text()) === key) continue;
    await films.delete(reel.id, "key.txt");
    const part = single ? "" : `Clip ${index + 1} of ${clips.length}: `;
    const frames = Math.round(reel.seconds * reel.fps);
    now.step = `${part}Loading the map`;
    await studio({ id: reel.id, job, reel, clip, files: tracks(music) }, ({ step, frame }) => {
      if (step) now.step = part + step;
      if (frame === undefined) return;
      now.step = `${part}Filming`;
      now.progress = (0.97 * (starts[index] + (reel.seconds * (frame + 1)) / frames)) / seconds;
    }, now);
    if (key) await films.set(reel.id, "key.txt", key);
  }
  if (single) await films.delete(id, "clip.mp4");
  else {
    now.step = "Mixing the sound";
    const songs = tracks(music);
    await studio({
      id, job: "mix", seconds, parts, files: [...songs, ...clips.map((reel) => ({ clip: reel.id }))],
      clips: clips.map((reel, index) => ({
        id: reel.id, file: songs.length + index, start: starts[index], enter: reel.shots[0].enter,
        hits: reel.shots.flatMap((shot) => [...shot.kills.map(([second]) => second), ...(shot.caption?.style === "punch" ? [shot.said + 0.06] : [])].map((second) => starts[index] + shot.start + second)),
      })),
    }, () => {}, now);
    await films.set(id, "poster.jpg", await films.get(clips.at(-1).id, "poster.jpg"));
  }
  return seconds;
}

/** Starts making the video of a movie. It goes on by itself; `making` has how far it is. */
function start(id, draft = false) {
  if (!connected()) throw new Error(NO_GAME);
  if (making.has(id)) return;
  const now = { state: "making", step: "Waiting for another movie", progress: 0, message: "", seconds: 0, draft };
  making.set(id, now);
  now.finished = inLine("video", async () => {
    // Removed before it was its turn.
    if (making.get(id) !== now) return;
    const end = { state: "ready", progress: 1, draft };
    try {
      end.seconds = await shoot(id, now);
    } catch (problem) {
      console.warn(problem);
      const full = problem.name === "QuotaExceededError";
      Object.assign(end, { state: "failed", progress: 0, message: full ? "There is no room left for it in this browser. Remove movies or matches you no longer need." : problem.message });
    }
    if (making.get(id) !== now) return;
    await write("movie_status", [id, end, end.state === "ready" ? ["movie.mp4", "poster.jpg"] : []]).finally(() => making.delete(id));
  });
}

/** Addresses of files for pictures and videos, until there is a newer one. */
const addresses = new Map();
async function addressOf(id, name, made) {
  const key = `${id}/${name}`;
  const known = addresses.get(key);
  if (known?.made === made) return known.address;
  const file = await films.get(id, name);
  if (!file) return null;
  if (known) URL.revokeObjectURL(known.address);
  const address = URL.createObjectURL(file);
  addresses.set(key, { made, address });
  return address;
}

const found = async (movie) => {
  const { finished, stop, ...now } = making.get(movie.id) ?? {};
  const [picture, file] = await Promise.all([movie.poster && addressOf(movie.id, "poster.jpg", movie.made), movie.ready && addressOf(movie.id, "movie.mp4", movie.made)]);
  return { ...movie, status: now.state ? now : movie.status, picture, file };
};

/** One of the tools an agent has, straight from the engine. */
async function tool(name, given) {
  const { answer } = await write("agent", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: given } });
  const { content: [{ text }], isError } = answer.result;
  if (isError) throw new Error(text);
  return JSON.parse(text);
}

/** What the pages make movies with, see movies.js. */
export const maker = {
  able: connected,
  list: async () => Promise.all((await readMovies()).movies.map(found)),
  one: async (id) => found(await readMovies(id)),
  async film(id) {
    start(id);
    return maker.one(id);
  },
  make: async (match, moment) => maker.film((await tool("make_movie", { match: match.id, highlights: [moment.id] })).id),
  montage: async (minutes) => maker.film((await tool("make_montage", { minutes })).id),
  async remove(id) {
    const now = making.get(id);
    making.delete(id);
    now?.stop?.();
    const { clips } = await readMovies(id);
    await write("movie_remove", id);
    await Promise.all([id, ...(clips ?? []).map((clip) => clip.id)].map((one) => films.delete(one)));
  },
};

/** Whether closing the tab would stop a movie that is being made. */
export const busy = () => making.size > 0;

const facts = (value) => ({ content: [{ type: "text", text: JSON.stringify(value) }] });
const base64 = async (blob) => new Uint8Array(await blob.arrayBuffer()).toBase64?.() ?? new Promise((resolve) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result.split(",")[1]);
  reader.readAsDataURL(blob);
});

async function look({ id, shots = [], each = 2 }) {
  if (!connected()) throw new Error(NO_GAME);
  const { clips, script } = await readMovies(id);
  if (clips) throw new Error(`${id} is a montage; look at its clips one by one, such as ${clips[0].id}.`);
  const wrong = shots.find((shot) => !(shot >= 1 && shot <= script.shots.length));
  if (wrong !== undefined) throw new Error(`there is no shot ${wrong}; the movie has ${script.shots.length}`);
  const { reels: [reel] } = await write("film", id);
  const picture = await inLine("stills", () => studio({ id, job: "stills", reel, only: shots, each: Math.max(1, Math.min(6, each)), files: [] }));
  return { content: [{ type: "image", data: await base64(picture), mimeType: "image/jpeg" }, { type: "text", text: STILLS }] };
}

async function status({ id, wait = 0 }) {
  const { finished } = making.get(id) ?? {};
  if (finished && wait > 0) await Promise.race([finished, pause(Math.min(wait, PATIENCE) * 1000)]);
  const { ready, status: { state, step, progress, message, seconds, draft } } = await maker.one(id);
  return facts({
    id, status: { state, step, progress, message, seconds, draft },
    // Until a new one is done there may still be an older one, which is not what the agent waits for.
    ...(ready && state !== "making" && { video: `${location.origin}/#/movies/${id}`, note: "The video is on that page, in the browser of the user. They can watch and save it there." }),
    ...(state === "making" && document.hidden && { hint: "The tab of CS Stats & Demos is in the background, where browsers slow it down. It films faster while it is visible." }),
  });
}

/** Tools that have to do with pictures; the engine knows the others. */
const own = {
  async list_movies() {
    const { movies } = await readMovies();
    return facts(movies.map((movie) => {
      const { finished, stop, ...now } = making.get(movie.id) ?? {};
      return now.state ? { ...movie, status: { ...movie.status, ...now } } : movie;
    }));
  },
  look_at_movie: look,
  movie_status: status,
  async render_movie({ id, draft = false }) {
    // Says so if there is no such movie.
    await readMovies(id);
    start(id, draft);
    return status({ id });
  },
};
/** These choose cameras in the map, which takes the walls of the game. */
const IN_MAP = new Set(["make_movie", "make_montage", "edit_movie", "edit_montage"]);

/** Work an agent has not waited for, by number. */
const later = new Map();
let count = 0;

/** Gives the answer, or the number to ask for it by if that takes longer than an agent waits. */
async function soon(number, work) {
  const late = Symbol("late");
  const first = await Promise.race([work, pause(PATIENCE * 1000).then(() => late)]);
  if (first !== late) return first;
  later.set(number, work);
  return facts({ working: number, next: "This is not finished yet. Call wait_for with this number." });
}

async function use(name, given) {
  if (name === "wait_for") {
    const { working } = given;
    const work = later.get(working);
    if (!work) throw new Error(`nothing with the number ${working} is being done`);
    later.delete(working);
    return soon(working, work);
  }
  if (IN_MAP.has(name) && !connected()) throw new Error(NO_GAME);
  const work = own[name] ? own[name](given) : write("agent", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: given } }).then(({ answer }) => answer.result);
  // Whoever asks for it later hears of a problem then.
  work.catch(() => {});
  return soon(++count, work);
}

/** Answers a call of an agent the way the Model Context Protocol wants it. */
export const callTool = (name, given = {}) => use(name, given).catch(({ message }) => ({ content: [{ type: "text", text: message }], isError: true }));
