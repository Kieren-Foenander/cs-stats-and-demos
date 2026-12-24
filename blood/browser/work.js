// What it takes to read parts of a demo: the share of a worker, or all of it.
import { Program } from "./program.js";

/** The program looks a little further than a part goes. */
const BEHIND = 80;
const PIECE = 1 << 20;

/** Copies a part of a file to where `at` is in the program's memory. */
async function copy(program, file, from, to, at) {
  const stream = file.slice(from, to).stream();
  let had = 0;
  const put = (value) => {
    program.bytes(at + had, value.length).set(value);
    had += value.length;
  };
  let reader;
  try {
    reader = stream.getReader({ mode: "byob" });
  } catch {
    // Not every browser can reuse a buffer.
    for await (const value of stream) put(value);
  }
  for (let buffer = new ArrayBuffer(PIECE); reader; ) {
    const { value, done } = await reader.read(new Uint8Array(buffer));
    if (done) break;
    put(value);
    buffer = value.buffer;
  }
  if (had < to - from) throw new Error("the file ended early");
}

export class Work {
  static async start(module) {
    return new Work(await Program.start(module));
  }

  constructor(program) {
    this.program = program;
    /** The rows of the parts read so far, by the number of the part. */
    this.rows = new Map();
  }

  learn(small) {
    this.rows.clear();
    this.program.learn(small);
  }

  /** Reads a part. Gives its lists, or nothing if this is no part. The rows stay here. */
  async read(file, { index, from, to, sure }) {
    const until = Math.min(to + BEHIND, file.size);
    const at = this.program.roomFor(until - from);
    await copy(this.program, file, from, until, at);
    const part = this.program.read({ length: until - from, to: to - from, last: file.size - from, first: !index, sure });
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
