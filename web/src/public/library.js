// The visitor's matches: reads demos with the engine, keeps what comes of it and
// answers for them the way the desktop app's server does.
import { demos, facts, kept, matches, persist, scripts } from "./shelf.js";
import { piecesOf, unpack } from "./unpack.js";

/** Ticks in one file of the match that comes with the website, see tools/sample.mjs. */
const CHUNK = 4096;

const read = async (address) => {
  const reply = await fetch(address);
  if (!reply.ok) throw new Error("this match is not here");
  return reply;
};

/** A match that comes with the website, already read. */
class Sample {
  constructor(id) {
    this.base = `/sample/${id}`;
  }

  json = (name) => read(`${this.base}/${name}.json`).then((reply) => reply.json());

  async about(path, query) {
    if (path === "ticks") return this.ticks(new URLSearchParams(query));
    return this.json(path || "report");
  }

  /** Cut out of the files that have all of the match. */
  async ticks(asked) {
    const { first, last, width } = await (this.size ??= this.json("ticks"));
    const [from, to] = ["from", "to"].map((name) => Number(asked.get(name)));
    const all = new Uint8Array((to - from + 1) * width);
    const wanted = [];
    for (let chunk = Math.floor((Math.max(from, first) - first) / CHUNK); first + chunk * CHUNK <= Math.min(to, last); chunk++) wanted.push(chunk);
    await Promise.all(wanted.map(async (chunk) => {
      const bytes = new Uint8Array(await (await (this.chunks[chunk] ??= read(`${this.base}/ticks-${chunk}.bin`))).clone().arrayBuffer());
      const start = first + chunk * CHUNK;
      const skip = Math.max(0, from - start) * width;
      all.set(bytes.subarray(skip, Math.max(skip, Math.min(bytes.length, (to + 1 - start) * width))), Math.max(0, start - from) * width);
    }));
    return all;
  }

  chunks = {};
}

/** The demo of a match share code, which the website's server passes on from Valve. */
async function fromValve(code) {
  const reply = await fetch(`/demo/${encodeURIComponent(code)}`);
  if (!reply.ok) throw new Error((await reply.json().catch(() => ({}))).error ?? "The demo could not be fetched.");
  const { headers, body } = reply;
  return { stream: body, size: Number(headers.get("content-length")), name: headers.get("x-name"), played: headers.get("x-played-at") };
}

/** All of a demo in one piece, which is what its checksum takes. */
async function together({ pieces, size }) {
  const all = new Uint8Array(size);
  let had = 0;
  for await (const piece of pieces) {
    if (had + piece.length > size) throw new Error("the file changed while it was read");
    all.set(piece, had);
    had += piece.length;
  }
  if (had < size) throw new Error("the file ended early");
  return all;
}

/** Goes up when the engine wants to know more of a demo than before, so that those from before are read again. */
const FACTS = 1;

/** Whether a demo is not packed any more. */
const isDemo = (bytes) => new TextDecoder().decode(bytes.subarray(0, 7)) === "PBDEMS2";

const hex = (bytes) => [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");

export class Library {
  /**
   * `engine` gives the running engine, `parser` the one that goes through demos, and
   * `module` is a promise of what more engines can be started from.
   */
  constructor(engine, parser, module) {
    this.engine = engine;
    this.parser = parser;
    this.module = module;
    /** Whether CS2 is there, which knows what was behind a wall. */
    this.walls = false;
    /** The id and player of the demo the engine has open. */
    this.open = null;
    this.line = Promise.resolve();
    this.samples = new Map();
  }

  /** One demo at a time: the engine has room for no more. */
  inTurn(act) {
    const turn = this.line.then(act);
    this.line = turn.catch(() => {});
    return turn;
  }

  /** Has the parser go through a demo, as `unpack` gives it, and the engine open what it found. Gives who played, and what is kept of it. */
  async read(demo) {
    const engine = await this.engine();
    const given = await together(demo);
    const whole = isDemo(given) ? given : engine.call("unpacked", given);
    let found;
    try {
      found = await (await this.parser()).read([whole]);
    } catch (problem) {
      // The engine can read demos as well. It takes ten times as long, and says what is wrong if it cannot either.
      console.warn(`The parser gave up: ${problem.message}`);
      return { about: await engine.read([whole], whole.length), facts: null };
    }
    const about = engine.facts(hex(await crypto.subtle.digest("SHA-256", whole)), found.pieces);
    const size = await facts.keep(about.id, found.pieces);
    return { about, facts: size && { size, version: FACTS } };
  }

  /** Reads a new demo, a file or the one of a match share code. Gives its id, map and who played in it. */
  add({ file, code, playedAt }, tell) {
    return this.inTurn(async () => {
      const { stream, size, name, played = playedAt } = code ? await fromValve(code) : { stream: file.stream(), size: file.size, name: file.name };
      tell({ size });
      persist();
      this.open = null;
      const [key, state] = [crypto.randomUUID(), {}];
      const pieces = demos.keep(key, piecesOf(stream, size, (part) => tell({ part })), state);
      const { about, facts: known } = await this.read(await unpack(pieces, size, await this.module));
      const before = await matches.get(about.id);
      if (before?.file) await demos.delete(before.file);
      this.open = { id: about.id, player: null };
      this.found = { id: about.id, map: about.map, players: about.players, file: state.kept ? key : null, facts: known, name, size, playedAt: played };
      return this.found;
    });
  }

  /** Makes the report of the demo just added, or of one from before, for one of its players. */
  see({ id, player }) {
    return this.inTurn(async () => {
      const match = this.found?.id === id ? this.found : await matches.get(id);
      if (!match) throw new Error("this match is not in this browser");
      await this.bring(match);
      const seen = (await this.engine()).call("see_as", { steamId: player, playedAt: match.playedAt, name: match.name });
      this.open = { id, player };
      await matches.set({ ...match, player, ...seen });
      await kept.set("player", player);
      this.together = null;
      this.found = null;
      return { id };
    });
  }

  /** Has a match open in the engine. */
  async bring(match) {
    if (this.open?.id === match.id) return;
    const known = match.facts?.version === FACTS && (await facts.get(match.id).catch(() => null));
    if (known) {
      this.open = null;
      (await this.engine()).facts(match.report.checksum, [new Uint8Array(await known.arrayBuffer())]);
      this.open = { id: match.id, player: null };
      return;
    }
    if (!match.file) throw new Error("There was no room to keep this demo in the browser. Add it again to watch it.");
    this.open = null;
    const file = await demos.get(match.file).catch(() => { throw new Error("The browser has cleaned up this demo. Add it again to watch it."); });
    const read = await this.read(await unpack(piecesOf(file.stream(), file.size), file.size, await this.module));
    this.open = { id: match.id, player: null };
    match.facts = read.facts;
    if (read.facts && (await matches.get(match.id))) await matches.set(match);
  }

  /** Reads matches again that movies cannot be made of yet. Gives whether there were any. */
  prepare() {
    return this.inTurn(async () => {
      const old = (await matches.all()).filter((match) => match.file && match.facts?.version !== FACTS);
      for (const match of old) {
        this.open = null;
        await this.bring(match).catch(({ message }) => console.warn(message));
      }
      return old.length > 0;
    });
  }

  /** The movies there are, or all about one. Scripts are only read here; `Writer` changes them. */
  async movies(id) {
    const engine = await this.engine();
    engine.call("movies_open", { files: await scripts.all(), matches: [] });
    return engine.call("movies", id);
  }

  /** Lets the page know when some time has passed: its own clock hardly runs while it is in the background. */
  wait(milliseconds) {
    return new Promise((done) => setTimeout(done, milliseconds));
  }

  async remove({ id }) {
    const match = await matches.get(id);
    if (match?.file) await demos.delete(match.file);
    await facts.delete(id);
    await matches.delete(id);
    this.together = null;
  }

  /** Who played in a match that is kept here, and as whom it is seen. Nothing for the one that comes with the website. */
  async whose({ id }) {
    const { players, player } = (await matches.get(id)) ?? {};
    return players ? { players, player } : null;
  }

  /** What all matches say about the player together. */
  async insights() {
    this.together ??= (async () => {
      const all = (await matches.all()).filter(({ insights }) => insights).sort((a, b) => a.playedAt.localeCompare(b.playedAt));
      const { all: view, ones } = (await this.engine()).call("coach", Object.fromEntries(all.map(({ id, insights }) => [id, insights])));
      return { ones, all: { ...view, progress: { total: all.length, ready: all.length, missing: {}, working: false }, order: all.map(({ id }) => id) } };
    })();
    this.together.catch(() => (this.together = null));
    return this.together;
  }

  async sample(id) {
    this.known ??= read("/sample/index.json").then((reply) => reply.json(), () => []);
    if (!(await this.known).includes(id)) return null;
    if (!this.samples.has(id)) this.samples.set(id, new Sample(id));
    return this.samples.get(id);
  }

  async answer(address) {
    const [path, query = ""] = address.split("?");
    const [, , what, id, ...rest] = path.split("/");
    if (what === "matches" && !id) {
      const all = await matches.all();
      return { matches: all.map(({ headline }) => headline).sort((a, b) => b.playedAt.localeCompare(a.playedAt)) };
    }
    if (what === "insights" && !id) return (await this.insights()).all;
    if (what === "insights" && id === "progress") return (await this.insights()).all.progress;
    // The match that comes with the website gives way to the visitor's own copy of it.
    const match = await matches.get(id);
    const sample = !match && (await this.sample(id));
    if (what === "insights") return sample ? sample.json("insights") : ((await this.insights()).ones[id] ?? { missing: "gone" });
    if (what !== "matches") throw new Error(`there is no ${path} here`);
    if (sample) return sample.about(rest.join("/"), query);
    if (!match) throw new Error("This match is not in this browser.");
    if (!rest.length) return match.report;
    return this.inTurn(async () => {
      await this.bring(match);
      const engine = await this.engine();
      // Matches from before CS2 was connected get to know its walls the first time they are watched.
      const blind = this.walls && !match.insights.geometry && this.open.walls === undefined;
      if (this.open.player !== match.player || blind) {
        const seen = engine.call("see_as", { steamId: match.player, playedAt: match.playedAt, name: match.name });
        this.open = { id: match.id, player: match.player, walls: this.walls ? seen.insights.geometry : undefined };
        if (seen.insights.geometry && !match.insights.geometry) {
          await matches.set({ ...match, ...seen });
          this.together = null;
        }
      }
      return engine.call("ask", `${rest.join("/")}${query && `?${query}`}`);
    });
  }
}
