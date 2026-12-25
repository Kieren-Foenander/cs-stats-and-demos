// What stands in for the desktop app's server on the public website: the workers
// that read demos and CS2, and who of them answers what.
import { airOf } from "../cs2/air.js";
import { downloadWith } from "../cs2/download.js";
import { forget } from "../ui.js";
import { searchEntry, searchFiles, searchHandle } from "./install.js";
import { kept } from "./shelf.js";

const worker = () => new Worker("/worker.js", { type: "module" });
/** A part of a map, or of the scenery around it. */
const MAP = /^\/assets\/((?:de|cs|ar)_\w+?)(-sky)?\.(json|bin)$/;
/** Anything else people wear, hold or hear, by what the engine calls it. */
const THING = /^\/assets\/(?:([\w-]+)\.glb|sounds\/([\w/-]+)\.\w+)$/;
/** More of them mostly wait for the page, which hands everything to the graphics card. */
const CREW = 4;
const events = new EventTarget();
let library = null;
/** Who unpacks textures, models and sounds. There are hundreds for a map, so they take turns. */
let crew = [];
let turn = 0;
/** The map each frame has asked for: the page, and the studio while it films. */
const maps = new Map();
/** Who writes movies; most visits do without. */
let writer = null;
/** The files of CS2 once it has been found, and the folder from last time while it may not be read yet. */
let files = null;
let waiting = null;

export const connected = () => files !== null;
export const known = () => waiting !== null;
/** Calls `tell` when CS2 is found or let go. Returns how to stop that. */
export function onGame(tell) {
  events.addEventListener("game", tell);
  return () => events.removeEventListener("game", tell);
}

/** Asks for a texture or a model without a detour through the service worker, which would copy it. `ask` passes it on. */
export const straight = (ask) => (path) => /^\/api\/texture\/|\.glb$/.test(path) ? new Promise((resolve) => {
  const { port1: port, port2: theirs } = new MessageChannel();
  port.onmessage = ({ data: { status, body } }) => {
    port.close();
    resolve({ ok: status === 200, buffer: typeof body === "string" ? new TextEncoder().encode(body) : body.buffer });
  };
  ask(path, theirs);
}) : null;

export async function open() {
  if (!("serviceWorker" in navigator)) throw new Error("This browser cannot run CS Stats & Demos here. A private window may be why.");
  library = worker();
  downloadWith(straight(route));
  navigator.serviceWorker.addEventListener("message", ({ data: { address }, ports: [port] }) => route(address, port));
  navigator.serviceWorker.startMessages();
  await navigator.serviceWorker.register("/sw.js");
  const { active } = await navigator.serviceWorker.ready;
  if (!navigator.serviceWorker.controller) {
    const looked = new Promise((done) => navigator.serviceWorker.addEventListener("controllerchange", done, { once: true }));
    active.postMessage("claim");
    await looked;
  }
  const handle = await kept.get("game").catch(() => null);
  if (!handle) return;
  waiting = handle;
  if ((await handle.queryPermission({ mode: "read" })) === "granted") await searchHandle(handle).then(use).catch(() => {});
}

const fromGame = (asked, ports) => crew[turn++ % crew.length].postMessage(asked, ports);
const say = (port, status, value) => port.postMessage({ status, type: "application/json", body: JSON.stringify(value) });

/** Answers what the page asks the network for, or what the `studio` in a frame of it does. */
export function route(address, port, studio = false) {
  if (address === "/api/settings") return say(port, 200, {});
  if (address.startsWith("/api/scene/")) return say(port, 200, { status: files ? "ready" : "flat" });
  if (/^\/api\/(texture|icon|art|radar)\//.test(address)) return files ? fromGame({ role: "game", address }, [port]) : say(port, 404, { error: "CS2 is not connected" });
  if (MAP.test(address)) return world(address, port, studio);
  if (THING.test(address)) {
    const [, figure, sound] = address.match(THING);
    const heard = sound?.startsWith("air/") ? airOf(sound.slice(4)) : sound;
    return files ? fromGame({ role: "game", address: figure ? `/api/figure/${figure}` : `/api/sound/${heard}` }, [port]) : say(port, 404, { error: "CS2 is not connected" });
  }
  if (studio && address.startsWith("/api/matches/")) return writer.postMessage({ role: "writer", address }, [port]);
  if (address.startsWith("/api/")) return library.postMessage({ role: "demos", address }, [port]);
  say(port, 404, { error: `there is no ${address}` });
}

/** Each map gets a worker of its own, which ends once it has handed everything over. */
function world(address, port, studio) {
  if (!files) return say(port, 404, { error: "CS2 is not connected" });
  const [, name] = address.match(MAP);
  let map = maps.get(studio);
  if (map?.name !== name || map.asked.has(address)) {
    doneWithMap(studio);
    map = { name, worker: worker(), asked: new Set() };
    maps.set(studio, map);
    map.worker.postMessage({ files });
    map.worker.onmessage = () => doneWithMap(studio);
  }
  map.asked.add(address);
  map.worker.postMessage({ role: "map", address }, [port]);
}

/** Lets the worker of a map go, and its memory with it. */
function doneWithMap(studio) {
  maps.get(studio)?.worker.terminate();
  maps.delete(studio);
}

function use(found) {
  files = found;
  waiting = null;
  if (!crew.length) crew = Array.from({ length: Math.min(CREW, Math.max(1, navigator.hardwareConcurrency >> 1)) }, worker);
  for (const one of crew) one.postMessage({ files });
  library.postMessage({ files });
  writer?.postMessage({ files });
  doneWithMap(false);
  forget();
  events.dispatchEvent(new Event("game"));
}

/** Whether the browser can remember the folder for the next visit. */
export const canPick = () => "showDirectoryPicker" in window;

export async function pickGame() {
  const handle = await showDirectoryPicker({ id: "cs2", mode: "read" });
  use(await searchHandle(handle));
  await kept.set("game", handle).catch(() => {});
}

/** Asks for the folder of last time again. */
export async function reconnect() {
  if ((await waiting.requestPermission({ mode: "read" })) !== "granted") return;
  use(await searchHandle(waiting));
}

export const gameFromFiles = (list) => use(searchFiles(list));
export const gameFromEntry = async (entry) => use(await searchEntry(entry));

/** Has a worker do something, `tell` hears how far it is. */
function act(name, given, tell = () => {}, who = library, role = "demos") {
  const { port1: port, port2: theirs } = new MessageChannel();
  return new Promise((resolve, reject) => {
    port.onmessage = ({ data: { news, done, problem } }) => {
      if (news) return tell(news);
      port.close();
      problem === undefined ? resolve(done) : reject(new Error(problem));
    };
    who.postMessage({ act: name, given, role }, [theirs]);
  });
}

let alone = null;
/**
 * Resolves to whether this is the tab that makes movies, and keeps others from it for as long as it is open. With
 * `steal` it takes over from another one, which hears of it through `onTaken`.
 */
export function claim(steal = false) {
  if (steal) alone = null;
  return (alone ??= new Promise((resolve) => {
    navigator.locks.request("omarcs-movies", steal ? { steal } : { ifAvailable: true }, (lock) => {
      if (!lock) alone = null;
      resolve(lock !== null);
      return lock && new Promise(() => {});
    }).catch(() => {
      alone = null;
      writer?.terminate();
      writer = null;
      events.dispatchEvent(new Event("taken"));
    });
  }));
}
export const onTaken = (tell) => events.addEventListener("taken", tell);

/** One of the calls about movies in browser.rs. */
export async function write(name, given) {
  if (!(await claim())) throw new Error("CS Stats & Demos is open in another tab, which makes the movies. Go on there, or close it.");
  if (!writer) {
    writer = worker();
    if (files) writer.postMessage({ files });
  }
  return act("call", { name, given }, undefined, writer, "writer");
}
/** Finds the beats and drops of a song. That takes a second, so somebody else does it who then goes. */
export function listen(samples, rate) {
  const ear = worker();
  return act("hear", { samples, rate }, undefined, ear, "music").finally(() => ear.terminate());
}
/** What movies are written from is not what it was. */
const rewrite = () => writer?.postMessage({ act: "changed", role: "writer" });

/** The movies there are, or one by its id. */
export const readMovies = (id = "") => act("movies", id);
export const pause = (milliseconds) => act("wait", milliseconds);
/** Gets matches from before there were movies ready for them. */
export const prepareMatches = () => act("prepare").then((some) => some && rewrite());

export const addDemo = (file, tell) => act("add", { file, playedAt: new Date(file.lastModified).toISOString() }, tell);
export const addShared = (code, tell) => act("add", { code }, tell);
/** Whether this copy of the website can fetch the demo of a match share code. */
export const canShare = () => fetch("/demo/ready").then((reply) => reply.json()).then(({ ready }) => ready === true, () => false);
export async function seeAs(id, player) {
  const seen = await act("see", { id, player });
  rewrite();
  forget();
  return seen;
}
export const playersOf = (id) => act("whose", { id });
export async function removeMatch(id) {
  await act("remove", { id });
  rewrite();
  forget();
}
export const lastPlayer = () => kept.get("player").catch(() => null);
