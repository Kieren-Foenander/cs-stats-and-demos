// What it takes to read parts of a demo: the share of a worker, or all of it.
import { Program } from "./program.js";

/** The program looks a little further than a part goes. */
const BEHIND = 80;
/** Small enough that more arrives from the file while a piece is read. */
const PIECE = 1 << 18;

export class Work {
  static async start(module) {
    return new Work(await Program.start(module));
  }

  constructor(program) {
    this.program = program;
    /** The rows of the parts read so far, by the number of the part. */
    this.rows = new Map();
  }

  /** Gives the bytes of a part of a file to `act`, piece by piece. */
  async pieces(file, from, to, act) {
    const part = file.slice(from, to);
    const stream = part.stream();
    // Chromium (159) loses a stream that only its reader knows: then this never ends.
    this.reading = { part, stream };
    let had = 0;
    const put = (value) => {
      act(value);
      had += value.length;
    };
    let reader;
    try {
      reader = stream.getReader({ mode: "byob" });
    } catch {
      // Not every browser can use a buffer again.
      for await (const value of stream) put(value);
    }
    for (let buffer = new ArrayBuffer(PIECE); reader; ) {
      const { value, done } = await reader.read(new Uint8Array(buffer));
      if (done) break;
      put(value);
      buffer = value.buffer;
    }
    this.reading = null;
    if (had < to - from) throw new Error("the file ended early");
  }

  learn(small) {
    // There are some left if something went wrong the last time.
    for (const rows of this.rows.values()) this.program.dropRows(rows);
    this.rows.clear();
    this.program.learn(small);
  }

  learnTables(tables) {
    this.program.learnTables(tables);
  }

  /** Reads a part. Gives its lists, or nothing if this is no part. The rows stay here. */
  async read(file, { index, from, to, sure }) {
    const { program } = this;
    const begun = program.begin({ to: to - from, last: file.size - from, first: !index, sure });
    try {
      await this.pieces(file, from, Math.min(to + BEHIND, file.size), (bytes) => program.goOn(begun, bytes));
    } catch (problem) {
      program.giveUp(begun);
      throw problem;
    }
    const part = program.end(begun);
    if (part) this.rows.set(index, part.rows);
    return part?.lists ?? null;
  }

  /** Writes the rows of all parts it has read that lie in rounds. */
  ticks(spans) {
    const all = [...this.rows].map(([index, rows]) => {
      const mine = [];
      for (let i = 0; i < spans.length; i += 4) if (spans[i] === index) mine.push(...spans.subarray(i, i + 4));
      return [index, this.program.ticks(rows, Uint32Array.from(mine))];
    });
    this.rows.clear();
    return all;
  }
}
