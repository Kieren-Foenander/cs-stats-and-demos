// What it takes to read parts of a demo: the share of a worker, or all of it.
import { Program } from "./program.js";

/** Small enough that more arrives from the file while a piece is read. */
const PIECE = 1 << 18;

export class Work {
  static async start(module) {
    return new Work(await Program.start(module));
  }

  constructor(program) {
    this.program = program;
  }

  /** Gives the bytes of a part to `act`, piece by piece. `demo` is a file, or the bytes themselves. */
  async pieces(demo, from, to, act) {
    if (Array.isArray(demo)) {
      for (const bytes of demo) for (let at = 0; at < bytes.length; at += PIECE) act(bytes.subarray(at, at + PIECE));
      return;
    }
    const part = demo.slice(from, to);
    const stream = part.stream();
    // Chromium (159) loses a stream that only its reader knows: then this never ends.
    this.reading = { part, stream };
    let had = 0;
    let [reader, buffer] = [null, null];
    try {
      reader = stream.getReader({ mode: "byob" });
      buffer = new ArrayBuffer(PIECE);
    } catch {
      // Not every browser can use a buffer again.
      reader = stream.getReader();
    }
    for (;;) {
      const { value, done } = await (buffer ? reader.read(new Uint8Array(buffer)) : reader.read());
      if (done) break;
      act(value);
      had += value.length;
      if (buffer) buffer = value.buffer;
    }
    this.reading = null;
    if (had < to - from) throw new Error("the file ended early");
  }

  makeUp() {
    return this.program.makeUp();
  }

  learn(small) {
    this.program.learn(small);
  }

  learnTables(tables) {
    this.program.learnTables(tables);
  }

  /** Reads a part. Gives its lists and its rows, or nothing if this is no part. */
  async read(demo, { index, from, to, behind, last, sure }) {
    const { program } = this;
    const begun = program.begin({ to: to - from, last: last - from, first: !index, sure });
    try {
      await this.pieces(demo, from, behind, (bytes) => program.goOn(begun, bytes));
    } catch (problem) {
      program.giveUp(begun);
      throw problem;
    }
    return program.end(begun);
  }
}
