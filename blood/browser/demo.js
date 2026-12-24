// Reads demos in the browser: no upload, and the whole file is never in memory.
//
//     const reader = await DemoReader.start(fetch("omarcs.wasm"), { workers: 8 });
//     const { pieces } = await reader.read(file);
//
// `pieces` behind each other are a file of facts, see blood-compare/src/columns.rs.
// A demo that had to be unpacked goes in the same way, as a list of its bytes. Do
// not make a `Blob` of them: that copies them twice, and Chromium runs out of room
// for the next one.
//
// A demo has a full packet every minute, from where it can be read without what
// came before. They are found with a few looks into the file. Then each worker
// takes the next part nobody has begun, reads it from the file and gives back what
// it found. The lists in that are joined here. The rows of the players, by far the
// most there is, are finished then: it only has to be said which lie in rounds.
import { DAMAGED, Program } from "./program.js";
import { Work } from "./work.js";

const [SEND_TABLES, CLASS_INFO, FILE_HEADER, SIGNON, FULL_PACKET] = [4, 5, 1, 8, 13];
const MAGIC = "PBDEMS2\0";
/** Twice what a demo needs to tell how it is written. */
const HEAD = 1 << 18;
const TAIL = 1 << 12;
const PIECE = 1 << 23;
/** The program looks a little further than a part goes. */
const BEHIND = 80;
/** A frame that says the demo is over. */
const STOP = new Uint8Array(3);

async function bytesOf(file, from, to) {
  const end = Math.min(to, file.size);
  return file instanceof Held ? together(file.between(from, end)) : new Uint8Array(await file.slice(from, end).arrayBuffer());
}

function together(pieces) {
  const all = new Uint8Array(pieces.reduce((size, piece) => size + piece.length, 0));
  let at = 0;
  for (const piece of pieces) {
    all.set(piece, at);
    at += piece.length;
  }
  return all;
}

/** A demo in memory, which stands in for a file. */
class Held {
  constructor(pieces) {
    this.pieces = pieces;
    this.size = pieces.reduce((size, { length }) => size + length, 0);
  }

  /** What lies between two places, still in pieces and not copied. */
  between(from, to) {
    let end = 0;
    return this.pieces.flatMap((piece) => {
      const start = end;
      end += piece.length;
      return start < to && end > from ? [piece.subarray(Math.max(0, from - start), to - start)] : [];
    });
  }
}

/** A worker, and what it has been asked. */
class Helper {
  constructor(script) {
    this.worker = new Worker(script, { type: "module" });
    this.asked = new Map();
    this.worker.onmessage = ({ data: { id, answer, problem } }) => {
      const { resolve, reject } = this.asked.get(id);
      this.asked.delete(id);
      if (problem) reject(new Error(problem));
      else resolve(answer);
    };
    this.worker.onerror = ({ message }) => {
      for (const { reject } of this.asked.values()) reject(new Error(message || "a worker stopped"));
      this.asked.clear();
    };
  }

  ask(act, ...given) {
    return this.send(act, given, []);
  }

  /** The same, but `moved` are buffers in it that are gone here then. */
  send(act, given, moved) {
    return new Promise((resolve, reject) => {
      const id = (this.last = (this.last ?? 0) + 1);
      this.asked.set(id, { resolve, reject });
      this.worker.postMessage({ id, act, given }, moved);
    });
  }

  /** Reads a part of a demo. A worker can open a file itself, but not look into this memory. */
  read(demo, part) {
    if (!(demo instanceof Held)) return this.ask("read", demo, part);
    const bytes = demo.between(part.from, part.behind).map((piece) => piece.slice());
    return this.send("read", [bytes, part], bytes.map(({ buffer }) => buffer));
  }
}

/** The same without a worker. */
class Alone {
  constructor(program) {
    this.work = new Work(program);
  }

  async ask(act, ...given) {
    return this.work[act](...given);
  }

  read(demo, part) {
    return this.ask("read", demo instanceof Held ? demo.between(part.from, part.behind) : demo, part);
  }
}

export class DemoReader {
  /**
   * `source` is the program or a response with it. Without workers everything
   * happens here, so not on a page. `script` is where `worker.js` went, if a bundler
   * has moved it. Unless `warm` says no, it then warms up.
   */
  static async start(source, { workers = Math.min(navigator.hardwareConcurrency ?? 4, 8), script = new URL("./worker.js", import.meta.url), warm = true } = {}) {
    const response = await source;
    const module = response instanceof WebAssembly.Module ? response : await WebAssembly.compileStreaming(response);
    const helpers = Array.from({ length: workers }, () => new Helper(script));
    const [lead] = await Promise.all([Program.start(module), ...helpers.map((helper) => helper.ask("start", module))]);
    const reader = new DemoReader(module, lead, helpers);
    if (warm) reader.warm();
    return reader;
  }

  constructor(module, lead, helpers) {
    this.module = module;
    this.lead = lead;
    this.alone = !helpers.length;
    this.helpers = this.alone ? [new Alone(lead)] : helpers;
  }

  /**
   * Reads a short demo that nobody played, unless a real one came first. Browsers
   * compile the parts of a program well only once they are used a lot. This way
   * that has happened before anybody has chosen a file.
   */
  warm() {
    this.warmed = this.helpers[0].ask("makeUp").then((demo) => this.line || this.read(new Blob([demo]))).catch(() => {});
  }

  /** Bytes of memory that all copies of the program take. */
  async memory() {
    const theirs = this.alone ? [] : await Promise.all(this.helpers.map((helper) => helper.ask("memory")));
    return theirs.reduce((sum, size) => sum + size, this.lead.memory.byteLength);
  }

  /** Ends the workers, and with them gives back their memory. */
  stop() {
    for (const { worker } of this.helpers) worker?.terminate();
  }

  /**
   * Reads a demo: a `File`, a `Blob`, or a list of `Uint8Array`s that are the demo
   * one behind the other. One demo after the other, if there are several.
   */
  read(demo) {
    const file = Array.isArray(demo) ? new Held(demo) : demo;
    const result = (this.line ?? Promise.resolve()).then(() => this.facts(file)).catch(async (problem) => {
      // A damaged demo can stop the program in the middle of something.
      await this.renew();
      throw problem instanceof WebAssembly.RuntimeError ? new Error(DAMAGED, { cause: problem }) : problem;
    });
    this.line = result.catch(() => {});
    return result;
  }

  /** Starts all copies of the program again. */
  async renew() {
    this.lead = await Program.start(this.module);
    if (this.alone) this.helpers = [new Alone(this.lead)];
    else await Promise.all(this.helpers.map((helper) => helper.ask("start", this.module)));
  }

  async facts(file) {
    if (file.size >= 2 ** 32) throw new Error("this demo is too large");
    const [head, tail] = await Promise.all([bytesOf(file, 0, HEAD), bytesOf(file, Math.max(0, file.size - TAIL), file.size)]);
    if (![...MAGIC].every((letter, i) => head[i] === letter.charCodeAt(0))) throw new Error("this is not a CS2 demo");
    const parts = (await this.looked(file, head, tail)) ?? (await this.walked(file));
    if (!parts) throw new Error(DAMAGED);
    const { lead } = this;
    const joined = lead.join(parts.map(({ lists }) => lists));
    const [before, behind] = lead.complete(joined);
    const spans = lead.spans(joined);
    parts.forEach(({ rows }, i) => lead.numberWeapons(joined, rows, spans.filter(({ part }) => part === i)));
    const rows = spans.reduce((sum, { from, to }) => sum + to - from, 0);
    const seen = spans.reduce((sum, { seenFrom, seenTo }) => sum + seenTo - seenFrom, 0);
    // Only now is it known in which rounds they lie.
    const rounds = new Uint16Array(rows);
    let row = 0;
    for (const { round, from, to } of spans) rounds.fill(round, row, (row += to - from));
    const columns = Program.cut(parts.map(({ rows }) => rows), spans);
    columns.splice(1, 0, [new Uint8Array(rounds.buffer)]);
    const pieces = [before, ...lead.heads(joined, rows, seen).flatMap((head, i) => [head, ...columns[i]]), behind];
    return { pieces: pieces.filter(({ length }) => length), parts: parts.length };
  }

  /** Asks all workers for the same. */
  all(act, ...given) {
    const answers = Promise.all(this.helpers.map((helper) => helper.ask(act, ...given)));
    // Whoever waits for it hears of a problem. Nobody may get there, because of another one.
    answers.catch(() => {});
    return answers;
  }

  /** Finds the parts with a few looks and reads them. Nothing if the demo is not as they mostly are. */
  async looked(file, head, tail) {
    const { lead } = this;
    const preface = lead.preface(head);
    if (!preface) return null;
    const small = together([head.subarray(0, preface), STOP]);
    // That can be learned before anybody knows where the parts are.
    const learned = this.all("learn", small);
    const full = await this.hunt(file, head, tail);
    if (!full) return null;
    const tables = this.all("learnTables", full.tables);
    const parts = this.parts(file, small, full.starts, file.size, false);
    await Promise.all([learned, tables, parts]);
    return parts;
  }

  /** Finds the full packets with a few looks, and the string tables in them. Nothing if that is not certain. */
  async hunt(file, head, tail) {
    const { lead } = this;
    const hunts = lead.hunt(head, tail, file.size);
    const listed = lead.listed();
    const cut = [];
    let sound = true;
    const list = (hunt, packet) => void (sound = lead.list(listed, hunt, packet) && sound);
    for (let wishes; (wishes = lead.wishes(hunts)).length; ) {
      await Promise.all(wishes.map(async ([hunt, from, to]) => {
        const piece = await bytesOf(file, from, to);
        const [start, end] = lead.look(hunts, hunt, piece, from);
        if (!end) return;
        const had = piece.subarray(start - from, end - from);
        // It often reaches further than the look that found it.
        if (end > to) cut.push(bytesOf(file, to, end).then((rest) => list(hunt, together([had, rest]))));
        else list(hunt, had);
      }));
    }
    await Promise.all(cut);
    const tables = lead.tables(listed);
    const full = lead.found(hunts);
    // The Rust parser leaves out a frame that reaches the end of the file.
    if (!sound || !full.length || full.some(([, to]) => to >= file.size)) return null;
    return { starts: full.map(([from]) => from), tables };
  }

  /** The same by going through all of the demo. */
  async walked(file) {
    const { lead } = this;
    const walk = lead.walk();
    for (let from = 16; from; ) from = lead.walkOn(walk, await bytesOf(file, from, from + PIECE), from, file.size);
    const { frames, end } = lead.walked(walk);
    const whole = frames.filter(([, , to]) => to < file.size);
    const known = whole.filter(([kind]) => [SEND_TABLES, CLASS_INFO, FILE_HEADER, SIGNON, FULL_PACKET].includes(kind));
    const pieces = await Promise.all([[0, 16], ...known.map(([, from, to]) => [from, to])].map(([from, to]) => bytesOf(file, from, to)));
    const small = together([...pieces, STOP]);
    const learned = this.all("learn", small);
    const starts = whole.filter(([kind]) => kind === FULL_PACKET).map(([, from]) => from);
    const parts = this.parts(file, small, starts, end, true);
    await Promise.all([learned, parts]);
    return parts;
  }

  /** Reads all parts: up to the first full packet, and from each one to the next. Nothing if that is not where they are. */
  async parts(file, small, full, end, sure) {
    const { lead } = this;
    const parts = [0, ...full].map((from, index) => {
      const to = full[index] ?? end;
      return { index, from, to, behind: Math.min(to + BEHIND, file.size), last: file.size, sure };
    });
    // The longest first, so that no worker is left with one at the end.
    const waiting = [...parts].sort((a, b) => b.to - b.from - (a.to - a.from));
    const read = [];
    const giveUp = (problem) => {
      waiting.length = 0;
      throw problem;
    };
    await Promise.all([
      ...this.helpers.map(async (helper) => {
        for (let part; (part = waiting.shift()); ) {
          const found = await helper.read(file, part).catch(giveUp);
          if (found) read[part.index] = this.alone ? found : { ...found, lists: lead.take(found.lists) };
          else waiting.length = 0;
        }
      }),
      // Joining them takes that too, but not before all are there.
      (async () => this.alone || lead.learn(small))(),
    ]);
    if (parts.every((_, i) => read[i])) return read;
    for (const part of read) if (part) lead.dropPart(part.lists);
    return null;
  }
}
