// Reads a file of facts, whole or in pieces. The format is that of
// blood-compare/src/columns.rs: named columns behind each other.
const TYPES = { b: Uint8Array, h: Uint16Array, u: Uint32Array, i: Int32Array, q: BigUint64Array, f: Float32Array };
const MAGIC = "OCFACTS1";
const text = new TextDecoder();

/** Gives the bytes of some pieces, one stretch after the other. */
class Pieces {
  constructor(pieces) {
    this.pieces = pieces;
    [this.piece, this.at, this.left] = [0, 0, pieces.reduce((size, { length }) => size + length, 0)];
  }

  /** The next bytes, in a buffer of their own. */
  take(length) {
    if (length > this.left) throw new Error("the facts are cut short");
    this.left -= length;
    const all = new Uint8Array(length);
    for (let had = 0; had < length; ) {
      const piece = this.pieces[this.piece];
      const part = piece.subarray(this.at, this.at + length - had);
      all.set(part, had);
      had += part.length;
      this.at += part.length;
      if (this.at === piece.length) [this.piece, this.at] = [this.piece + 1, 0];
    }
    return all;
  }
}

function strings(bytes, count) {
  const ends = new Uint32Array(bytes.buffer, 0, count);
  return Array.from(ends, (end, i) => text.decode(bytes.subarray(count * 4 + (i ? ends[i - 1] : 0), count * 4 + end)));
}

/** All columns by name, as arrays of numbers or of strings. */
export function columns(pieces) {
  const from = new Pieces(pieces);
  if (text.decode(from.take(MAGIC.length)) !== MAGIC) throw new Error("these are no facts");
  const all = {};
  while (from.left) {
    const name = text.decode(from.take(new Uint16Array(from.take(2).buffer)[0]));
    const kind = text.decode(from.take(1));
    const [count, size] = new BigUint64Array(from.take(16).buffer);
    const bytes = from.take(Number(size));
    all[name] = kind === "t" ? strings(bytes, Number(count)) : new TYPES[kind](bytes.buffer);
  }
  return all;
}
