// Opens demos the way they come. Valve packs them with bzip2, which takes one
// core half a minute, but its blocks know nothing of each other. So pieces of
// the file go to several workers, while the rest is still being downloaded.

/** Packed bytes for one turn of a worker, and how much further its last block may reach. */
const [OWN, MORE] = [4 << 20, 5 << 18];
const workers = () => Math.min(8, Math.max(1, navigator.hardwareConcurrency - 1));

/** The pieces of a file or a download. `along` hears which part of it is there. */
export async function* piecesOf(stream, size, along = () => {}) {
  // Safari cannot walk through a stream by itself.
  const reader = stream.getReader();
  try {
    let had = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      yield value;
      along((had += value.length) / size);
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}

/** Gives the pieces to hand to the engine and their size together. `module` is the compiled engine. */
export async function unpack(pieces, size, module) {
  const { value: first, done } = await pieces.next();
  if (done) throw new Error("this file is empty");
  const all = (async function* () { yield first; yield* pieces; })();
  if (String.fromCharCode(...first.subarray(0, 3)) !== "BZh") return { pieces: all, size };
  const crew = new Crew(module);
  try {
    const parts = await crew.unpack(all);
    const whole = parts.reduce((sum, { length }) => sum + length, 0);
    // Each part is let go once it is handed over.
    return { size: whole, pieces: (function* () { while (parts.length) yield parts.shift(); })() };
  } finally {
    crew.end();
  }
}

class Crew {
  parts = [];

  constructor(module) {
    this.all = Array.from({ length: workers() }, () => {
      const worker = new Worker("/unpacker.js", { type: "module" });
      worker.postMessage({ module });
      return worker;
    });
  }

  async unpack(pieces) {
    let held = new Uint8Array(OWN + MORE);
    let had = 0;
    for await (let piece of pieces) {
      while (had + piece.length > held.length) {
        held.set(piece.subarray(0, held.length - had), had);
        piece = piece.subarray(held.length - had);
        const next = new Uint8Array(held.length);
        next.set(held.subarray(OWN));
        // No more than two turns for each worker, so a fast download does not pile up.
        await this.parts[this.parts.length - 2 * this.all.length];
        this.give(held, OWN);
        [held, had] = [next, MORE];
      }
      held.set(piece, had);
      had += piece.length;
    }
    this.give(held.slice(0, had), had);
    return Promise.all(this.parts);
  }

  give(bytes, own) {
    const worker = this.all[this.parts.length % this.all.length];
    const { port1: port, port2: theirs } = new MessageChannel();
    const part = new Promise((resolve, reject) => {
      port.onmessage = ({ data: { bytes, problem } }) => {
        port.close();
        problem === undefined ? resolve(bytes) : reject(new Error(problem));
      };
      worker.onerror = () => reject(new Error("the demo could not be unpacked"));
    });
    // Whoever waits for all parts is told.
    part.catch(() => {});
    this.parts.push(part);
    worker.postMessage({ bytes, own }, [theirs, bytes.buffer]);
  }

  end() {
    for (const worker of this.all) worker.terminate();
  }
}
