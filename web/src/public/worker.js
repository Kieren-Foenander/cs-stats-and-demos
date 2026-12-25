// Runs the Rust part of CS Stats & Demos off the page. One of these has the demos, one
// writes movies, some have the pictures of the game, and each map gets one that
// ends when it is handed over, because WebAssembly never gives memory back.
import { DemoReader } from "../../../blood/browser/demo.js";
import { hear } from "../cs2/music/hear.js";
import { start } from "./engine.js";
import { Library } from "./library.js";
import { Writer } from "./writer.js";

/** The files of the visitor's CS2, by their place in its folder. */
let files = new Map();
/** What was found in the demos that movies are made of. */
const found = new Map();
const reader = new FileReaderSync();

/** What the engine calls while it works, so it cannot wait for a promise. */
function game(path, at, to) {
  const file = files.get(path) ?? found.get(path);
  if (!file) return null;
  const bytes = new Uint8Array(reader.readAsArrayBuffer(file.slice(at, at + to.length)));
  to.set(bytes);
  return bytes.length;
}

const compiled = WebAssembly.compileStreaming(fetch("/omarcs.wasm"));
// Whoever needs it is told; nobody may need it.
compiled.catch(() => {});
let engine = null;
const ready = () => (engine ??= compiled.then((module) => start(module, game)));
/** The parser, which starts Workers of its own and is only needed where the demos are. */
let parser = null;
const startParser = () => (parser ??= DemoReader.start(fetch("/parser.wasm"), { script: "/parts.js" }));
const library = new Library(ready, startParser, compiled);
const writer = new Writer(() => compiled.then((module) => start(module, game)), found);

/** Who does what the page asks for, by the role it asks. */
const workers = { demos: library, writer, music: { hear: async ({ samples, rate }) => hear(samples, rate) } };

const json = (value) => ({ status: 200, type: "application/json", body: JSON.stringify(value) });
const bytes = (body) => ({ status: 200, type: "application/octet-stream", body });

const roles = {
  /** Anything about the matches in this browser. */
  demos: async (address) => {
    // It warms up while the visitor looks for a file.
    startParser().catch(() => (parser = null));
    const answer = await library.answer(address);
    return answer instanceof Uint8Array ? bytes(answer) : json(answer);
  },
  /** About a match that is being filmed. */
  writer: async (address) => {
    const [, id, rest] = address.match(/^\/api\/matches\/(\w+)\/(.+)$/);
    const answer = await writer.call({ name: "movie_ask", given: [id, rest] });
    return answer instanceof Uint8Array ? bytes(answer) : json(answer);
  },
  /** A texture, or a small picture the website does not have. */
  game: async (address) => {
    const answer = (await ready()).call("game", address.replace(/^\/api\//, ""));
    if (!(answer instanceof Uint8Array)) return json(answer);
    const type = address.startsWith("/api/icon/") ? "image/svg+xml" : address.startsWith("/api/art/") ? "image/png" : null;
    return type ? { ...bytes(answer), type } : bytes(answer);
  },
  map: (address) => worldPart(address),
};

let world = null;
/** The description or the lists of a map or of the scenery around it. */
async function worldPart(address) {
  const [, name, sky, kind] = address.match(/^\/assets\/(\w+)(-sky)?\.(json|bin)$/);
  world ??= ready().then((engine) => ({ ...engine.call("open_map", name), left: new Set() }));
  const [{ call }, { map, scenery, left }] = await Promise.all([ready(), world]);
  const part = sky ? scenery : map;
  if (kind === "json") return json(part.description);
  if (!left.size) [map, scenery].forEach((one) => one && left.add(one));
  let next = 0;
  return {
    status: 200, type: "application/octet-stream",
    piece() {
      if (next < part.lists.length) return call("map_list", [Boolean(sky), next++]);
      left.delete(part);
      return null;
    },
    // Every part has been handed over, so this worker can go.
    after: () => left.size || postMessage("done"),
  };
}

/** Answers on `port`: all at once, or a piece each time it is asked for one. */
async function reply(port, asked) {
  const { piece, after, ...head } = await Promise.resolve().then(asked).catch(({ message }) => ({ status: 404, type: "application/json", body: JSON.stringify({ error: message }) }));
  port.onmessage = () => {
    try {
      const bytes = piece();
      port.postMessage({ bytes }, bytes ? [bytes.buffer] : []);
      if (!bytes) after();
    } catch ({ message }) {
      port.postMessage({ problem: message });
    }
  };
  port.postMessage(head, head.body instanceof Uint8Array ? [head.body.buffer] : []);
}

addEventListener("message", ({ data, ports: [port] }) => {
  if (data.files) {
    files = data.files;
    library.walls = true;
    writer.changed();
  }
  if (data.address) reply(port, () => roles[data.role](data.address));
  // Something to do, with news of how far it is.
  if (data.act) {
    workers[data.role][data.act](data.given, (news) => port.postMessage({ news }))?.then(
      (done) => port.postMessage({ done }), ({ message }) => port.postMessage({ problem: message }));
  }
});
