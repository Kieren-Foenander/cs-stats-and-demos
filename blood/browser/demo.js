// Reads demos in the browser: no upload, and the whole file is never in memory.
//
//     const reader = await DemoReader.start(fetch("omarcs.wasm"), { workers: 8 });
//     const { pieces } = await reader.read(file);
//
// `pieces` behind each other are a file of facts, see blood-compare/src/columns.rs.
//
// A demo has a full packet every minute, from where it can be read without what
// came before. They are found with a few looks into the file. Then each worker
// takes the next part nobody has begun, reads it from the file and gives back its
// lists, which are joined here.
import { Program } from "./program.js";
import { Work } from "./work.js";

const [SEND_TABLES, CLASS_INFO, FILE_HEADER, SIGNON, FULL_PACKET] = [4, 5, 1, 8, 13];
const MAGIC = "PBDEMS2\0";
const HEAD = 1 << 17;
const TAIL = 1 << 12;
const PIECE = 1 << 23;
/** A frame that says the demo is over. */
const STOP = new Uint8Array(3);

const bytesOf = async (file, from, to) => new Uint8Array(await file.slice(from, Math.min(to, file.size)).arrayBuffer());

function together(pieces) {
  const all = new Uint8Array(pieces.reduce((size, piece) => size + piece.length, 0));
  let at = 0;
  for (const piece of pieces) {
    all.set(piece, at);
    at += piece.length;
  }
  return all;
}

/** A worker, and what it has been asked. */
class Helper {
  constructor() {
    this.worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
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
    return new Promise((resolve, reject) => {
      const id = (this.last = (this.last ?? 0) + 1);
      this.asked.set(id, { resolve, reject });
      this.worker.postMessage({ id, act, given });
    });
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
}

export class DemoReader {
  /** `source` is the program or a response with it. Without workers everything happens here, so not on a page. */
  static async start(source, { workers = Math.min(navigator.hardwareConcurrency ?? 4, 8) } = {}) {
    const response = await source;
    const module = response instanceof WebAssembly.Module ? response : await WebAssembly.compileStreaming(response);
    const helpers = Array.from({ length: workers }, () => new Helper());
    const [lead] = await Promise.all([Program.start(module), ...helpers.map((helper) => helper.ask("start", module))]);
    return new DemoReader(lead, helpers);
  }

  constructor(lead, helpers) {
    this.lead = lead;
    this.alone = !helpers.length;
    this.helpers = this.alone ? [new Alone(lead)] : helpers;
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

  /** Reads a demo, a `File` or `Blob`. */
  async read(file) {
    if (file.size >= 2 ** 32) throw new Error("this demo is too large");
    const head = await bytesOf(file, 0, HEAD);
    if (![...MAGIC].every((letter, i) => head[i] === letter.charCodeAt(0))) throw new Error("this is not a CS2 demo");
    const parts = (await this.looked(file, head).then((plan) => plan && this.parts(file, plan))) ?? (await this.parts(file, await this.walked(file)));
    if (!parts) throw new Error("this demo is damaged");
    const { lead } = this;
    const joined = lead.join(this.alone ? parts : parts.map((part) => lead.take(part)));
    const spans = lead.spans(joined);
    const shares = (await Promise.all(this.helpers.map((helper) => helper.ask("ticks", spans)))).flat();
    shares.sort(([a], [b]) => a - b);
    let [rows, spotted] = [0, 0];
    for (const [, share] of shares) {
      lead.renumber(joined, share);
      rows += share.count;
      spotted += share.spotted;
    }
    const { bytes, ends } = lead.columns(joined, rows, spotted);
    const pieces = [];
    ends.forEach((end, i) => pieces.push(bytes.subarray(i ? ends[i - 1] : 0, end), ...shares.map(([, { columns }]) => columns[i])));
    pieces.push(bytes.subarray(ends.at(-1)));
    return { pieces: pieces.filter(({ length }) => length), parts: parts.length };
  }

  /** Finds the parts with a few looks. Nothing if the demo is not as they mostly are. */
  async looked(file, head) {
    const { lead } = this;
    const hunts = lead.hunt(head, await bytesOf(file, Math.max(0, file.size - TAIL), file.size), file.size);
    for (let wishes; (wishes = lead.wishes(hunts)).length; ) {
      await Promise.all(wishes.map(async ([hunt, from, to]) => lead.look(hunts, hunt, await bytesOf(file, from, to), from)));
    }
    const full = lead.found(hunts);
    if (!full.length) return null;
    return this.plan(file, [[0, full[0][0]], ...full], full.map(([from]) => from), file.size, false);
  }

  /** Finds the parts by going through all of it. */
  async walked(file) {
    const { lead } = this;
    const walk = lead.walk();
    for (let from = 16; from; ) from = lead.walkOn(walk, await bytesOf(file, from, from + PIECE), from, file.size);
    const { frames, end } = lead.walked(walk);
    // The Rust parser leaves out a frame that reaches the end of the file.
    const whole = frames.filter(([, , to]) => to < file.size);
    const known = whole.filter(([kind]) => [SEND_TABLES, CLASS_INFO, FILE_HEADER, SIGNON, FULL_PACKET].includes(kind));
    const full = whole.filter(([kind]) => kind === FULL_PACKET);
    return this.plan(file, [[0, 16], ...known.map(([, from, to]) => [from, to])], full.map(([, from]) => from), end, true);
  }

  /** `known` are the places that all parts have to know about. */
  async plan(file, known, starts, end, sure) {
    const small = together([...(await Promise.all(known.map(([from, to]) => bytesOf(file, from, to)))), STOP]);
    const from = [0, ...starts];
    return { small, parts: from.map((at, index) => ({ index, from: at, to: from[index + 1] ?? end, sure })) };
  }

  /** Has all parts read. Gives their lists, or nothing if these were not the parts. */
  async parts(file, { small, parts }) {
    const taught = this.helpers.map((helper) => helper.ask("learn", small));
    if (!this.alone) this.lead.learn(small);
    // The longest first, so that no worker is left with one at the end.
    const waiting = [...parts].sort((a, b) => b.to - b.from - (a.to - a.from));
    const lists = [];
    await Promise.all(this.helpers.map(async (helper, i) => {
      await taught[i];
      for (let part; (part = waiting.shift()); ) {
        lists[part.index] = await helper.ask("read", file, part);
        if (!lists[part.index]) waiting.length = 0;
      }
    }));
    return lists.length === parts.length && lists.every(Boolean) ? lists : null;
  }
}
