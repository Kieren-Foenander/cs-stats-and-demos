// The part of CS Stats & Demos that reads demos, running inside the visitor's browser.
// See crates/omarcs/src/browser.rs for the other side of these calls.
const [PROBLEM, JSON_REPLY] = [0, 1];
const text = new TextDecoder();
const OK = 0;
const UNKNOWN = 52;
const [MISSING, CUT_SHORT] = [1, 2];

/** The little that Rust's standard library asks of a system: a clock, chance and somewhere to complain. */
function system(memory) {
  const view = () => new DataView(memory().buffer);
  return {
    clock_time_get(_, __, at) {
      view().setBigUint64(at, BigInt(Math.round((performance.timeOrigin + performance.now()) * 1e6)), true);
      return OK;
    },
    random_get(at, length) {
      // Browsers give at most this much at once.
      for (let from = 0; from < length; from += 65536) crypto.getRandomValues(new Uint8Array(memory().buffer, at + from, Math.min(65536, length - from)));
      return OK;
    },
    environ_sizes_get(count, size) {
      view().setUint32(count, 0, true);
      view().setUint32(size, 0, true);
      return OK;
    },
    environ_get: () => OK,
    fd_write(_, parts, count, written) {
      let [words, length] = ["", 0];
      for (let part = 0; part < count; part++) {
        const [at, size] = [view().getUint32(parts + part * 8, true), view().getUint32(parts + part * 8 + 4, true)];
        words += text.decode(new Uint8Array(memory().buffer, at, size));
        length += size;
      }
      console.warn(words.trimEnd());
      view().setUint32(written, length, true);
      return OK;
    },
    proc_exit(code) {
      throw new Error(`the demo reader stopped (${code})`);
    },
    sched_yield: () => OK,
  };
}

/** Hands over pieces of the game's files. `game` fills bytes from a file of the CS2 folder and says how many it could. */
function folder(memory, game) {
  return {
    read_at(name, length, at, to, size) {
      const path = text.decode(new Uint8Array(memory().buffer, name, length));
      const had = game?.(path, at, new Uint8Array(memory().buffer, to, size)) ?? null;
      if (had === null) return MISSING;
      return had === size ? OK : CUT_SHORT;
    },
  };
}

/**
 * `source` is the compiled module, or a response with it. `game(path, at, to)`
 * fills `to` from a file of the CS2 folder and gives how many bytes it could,
 * or null if there is no such file.
 */
export async function start(source, game) {
  let exports = null;
  // Anything else it could ask for, such as files, does not exist here.
  const wasi = new Proxy(system(() => exports.memory), { get: (known, name) => known[name] ?? (() => UNKNOWN), has: () => true });
  const imports = { wasi_snapshot_preview1: wasi, game: folder(() => exports.memory, game) };
  const { instance } = source instanceof Response || source instanceof Promise ? await WebAssembly.instantiateStreaming(source, imports) : { instance: await WebAssembly.instantiate(source, imports) };
  exports = instance.exports;
  exports._initialize?.();

  function take(at) {
    const [kind, length] = new Uint32Array(exports.memory.buffer.slice(at, at + 8));
    const body = new Uint8Array(exports.memory.buffer, at + 8, length);
    try {
      if (kind === PROBLEM) throw new Error(text.decode(body));
      return kind === JSON_REPLY ? JSON.parse(text.decode(body)) : body.slice();
    } finally {
      exports.done(at);
    }
  }
  /** Hands over bytes, words or plain data. */
  function call(name, given) {
    const bytes = given instanceof Uint8Array ? given : new TextEncoder().encode(typeof given === "string" ? given : JSON.stringify(given));
    const at = exports.room(bytes.length);
    new Uint8Array(exports.memory.buffer, at, bytes.length).set(bytes);
    return take(exports[name](at, bytes.length));
  }
  return {
    call,
    /** Copies a file in piece by piece, so it is never in memory twice. */
    async read(pieces, size) {
      const at = exports.room(size);
      let had = 0;
      for await (const piece of pieces) {
        if (had + piece.length > size) throw new Error("the file changed while it was read");
        new Uint8Array(exports.memory.buffer, at + had, piece.length).set(piece);
        had += piece.length;
      }
      if (had < size) throw new Error("the file ended early");
      return take(exports.read_demo(at, size));
    },
    /** Takes what the parser found in a demo: the demo's checksum, and a file of facts in pieces. */
    facts(checksum, pieces) {
      const size = pieces.reduce((sum, { length }) => sum + length, checksum.length);
      const at = exports.room(size);
      const room = new Uint8Array(exports.memory.buffer, at, size);
      let had = new TextEncoder().encodeInto(checksum, room).written;
      for (const piece of pieces) {
        room.set(piece, had);
        had += piece.length;
      }
      return take(exports.read_facts(at, size));
    },
    memory: () => exports.memory.buffer.byteLength,
  };
}
