// One running copy of the Blood program. See exports.blood and parcel.blood for
// the other side of these calls. Places in a demo and in memory are plain numbers,
// so a demo has to be smaller than 4 GB.

const [FIRST, SURE] = [1, 2];
const DAMAGED = "this demo is damaged";

/** Bytes a value of each column of the ticks takes, and at the end the numbers of the weapons. */
const TICK_WIDTHS = [4, 2, 8, 1, 1, 4, 4, 4, 4, 4, 4, 4, 2, 2, 1, 8, 4];
/** Which of them does not have a value for each row, and where the weapon in hand is. */
const SPOTTED_BY = 15;
const WEAPON = 13;
const LISTS = 31;

const round = (bytes) => Math.ceil(bytes / 16) * 16;

export class Program {
  static async start(module) {
    const { exports } = await WebAssembly.instantiate(module, {});
    exports.__wasm_call_ctors?.();
    return new Program(exports);
  }

  constructor(exports) {
    this.exports = exports;
    /** What has arrived of a part and was not read yet. */
    this.window = { at: 0, size: 0, used: 0 };
  }

  get memory() {
    return this.exports.memory.buffer;
  }

  bytes(at, length) {
    return new Uint8Array(this.memory, at, length);
  }

  alloc(size) {
    const at = this.exports.blood_alloc(round(size) || 16, 16) >>> 0;
    if (!at) throw new Error("there is not enough memory for this demo");
    return at;
  }

  free(at, size) {
    this.exports.blood_free(at, round(size) || 16);
  }

  /** Calls `act` with the places of lists that take these many bytes, all of them behind each other. */
  among(sizes, act) {
    let end = 0;
    const offsets = sizes.map((size) => {
      const at = end;
      end += round(size);
      return at;
    });
    const at = this.alloc(end);
    try {
      return act(offsets.map((offset) => at + offset), at, end);
    } finally {
      this.free(at, end);
    }
  }

  /** Calls `act` with the place of a copy of `bytes`. */
  lend(bytes, act) {
    return this.among([bytes.length], ([at]) => {
      this.bytes(at, bytes.length).set(bytes);
      return act(at, bytes.length);
    });
  }

  /** Calls `act` with room for so many words, and gives as many of them as it says. */
  words(room, act) {
    return this.among([room * 4], ([at]) => {
      const count = act(at, room);
      return new Uint32Array(this.memory, at, count).slice();
    });
  }

  // Looking for the parts.

  hunt(head, tail, size) {
    return this.lend(head, (at, length) => this.lend(tail, (end, rest) => this.exports.omarcs_hunt(at, length, end, rest, size)));
  }

  /** What to look at next, as `[hunt, from, to]`. */
  wishes(hunts) {
    const words = this.words(3 * 1024, (at, room) => 3 * this.exports.omarcs_wishes(hunts, at, room));
    return Array.from({ length: words.length / 3 }, (_, i) => words.subarray(i * 3, i * 3 + 3));
  }

  /** Gives where the full packet that this hunt is for starts and ends, or zeros if it is not in the piece. */
  look(hunts, hunt, piece, base) {
    return this.words(2, (at, room) => {
      this.lend(piece, (from, length) => this.exports.omarcs_look(hunts, hunt, from, length, base, at, room));
      return room;
    });
  }

  /** Where the full packets are, as `[from, to]`. None if that is not certain. */
  found(hunts) {
    const words = this.words(2 * 1024, (at, room) => 2 * this.exports.omarcs_found(hunts, at, room));
    return Array.from({ length: words.length / 2 }, (_, i) => words.subarray(i * 2, i * 2 + 2));
  }

  // Picking the string tables out of the full packets.

  listed() {
    return this.exports.omarcs_listed();
  }

  /** Notes the tables of full packet `i`. Gives zero if it is broken. */
  list(listed, i, packet) {
    return this.lend(packet, (at, length) => this.exports.omarcs_list(listed, i, at, length));
  }

  /** The tables of all of them, for `learnTables`. */
  tables(listed) {
    return this.written(this.exports.omarcs_tables(listed));
  }

  // Going through the whole demo instead.

  walk() {
    return this.exports.omarcs_walk();
  }

  /** Goes on through a piece that starts at `base`. Gives where to go on from, or zero at the end. */
  walkOn(walk, piece, base, last) {
    return this.lend(piece, (at, length) => this.exports.omarcs_walk_on(walk, at, length, base, last)) >>> 0;
  }

  /** The frames that do not just hold a packet, as `[kind, from, to]`, and where the last frame ends. */
  walked(walk) {
    const count = this.among([4], ([end]) => this.exports.omarcs_walked(walk, 0, 0, end, 1));
    return this.among([count * 12, 4], ([places, end]) => {
      this.exports.omarcs_walked(walk, places, count, end, 1);
      const words = new Uint32Array(this.memory, places, count * 3).slice();
      return {
        frames: Array.from({ length: count }, (_, i) => words.subarray(i * 3, i * 3 + 3)),
        end: new Uint32Array(this.memory, end, 1)[0],
      };
    });
  }

  // Reading the parts.

  /** How much of a demo tells how the rest is written, or zero if `head` is too short. */
  preface(head) {
    return this.lend(head, (at, length) => this.exports.omarcs_preface(at, length)) >>> 0;
  }

  /** Learns what all parts of a demo have in common, instead of what it knew before. */
  learn(small) {
    if (this.learned) this.exports.omarcs_unlearn(this.learned);
    this.learned = this.lend(small, (at, length) => this.exports.omarcs_learn(at, length));
    if (!this.learned) throw new Error(DAMAGED);
  }

  /** Learns the string tables of all full packets, as `tables` gives them. */
  learnTables(tables) {
    if (!this.learned || !this.lend(tables, (at, length) => this.exports.omarcs_learn_tables(this.learned, at, length))) throw new Error(DAMAGED);
  }

  /** Starts to read the part that goes on for `to` bytes, in a demo that goes on for `last`. */
  begin({ to, last, first, sure }) {
    if (!this.learned) throw new Error(DAMAGED);
    this.window.used = 0;
    return this.exports.omarcs_begin(this.learned, to, last, (first ? FIRST : 0) | (sure ? SURE : 0));
  }

  /** Reads on with the next bytes of a part. */
  goOn(begun, bytes) {
    const length = this.window.used + bytes.length;
    if (length > this.window.size) this.widen(2 * length);
    const { at, used } = this.window;
    this.bytes(at + used, bytes.length).set(bytes);
    const read = this.exports.omarcs_go_on(this.learned, begun, at, length) >>> 0;
    // The rest is the start of a frame that goes on in the next bytes.
    this.bytes(at, length).copyWithin(0, read);
    this.window.used = length - read;
  }

  /** Makes room for more bytes of a part at once. */
  widen(size) {
    const { at, size: had, used } = this.window;
    this.window = { at: this.alloc(size), size, used };
    if (!had) return;
    this.bytes(this.window.at, used).set(this.bytes(at, used));
    this.free(at, had);
  }

  /** Forgets a part before its end. */
  giveUp(begun) {
    this.exports.omarcs_give_up(begun);
  }

  /** Ends a part. Gives its lists and its rows, or nothing if it is no part. */
  end(begun) {
    return this.among([8], ([rows]) => {
      const lists = this.exports.omarcs_end(begun, rows, 1);
      return lists ? { lists, rows: new BigUint64Array(this.memory, rows, 1)[0] } : null;
    });
  }

  /** Forgets the lists of a part that nobody will join. */
  dropPart(lists) {
    this.exports.omarcs_drop_part(lists);
  }

  /** Forgets the rows of a part. */
  dropRows(rows) {
    this.exports.omarcs_drop_rows(rows);
  }

  /** The lists of a part, ready for another program. This one forgets them. */
  give(lists) {
    return this.among([LISTS * 4, LISTS * 4, 16], ([counts, sizes, numbers]) => {
      this.exports.omarcs_shape(lists, counts, LISTS, sizes, LISTS, numbers, 4);
      const shape = [counts, sizes, numbers].map((at, i) => new Uint32Array(this.memory, at, i < 2 ? LISTS : 4).slice());
      const lengths = [...shape[0]].map((count, i) => count * shape[1][i]);
      return this.among(lengths, (places, at, size) => {
        // Blood refuses room in which a yes or no is neither, even if it only writes there.
        this.bytes(at, size).fill(0);
        this.exports.omarcs_give(lists, ...places.flatMap((place, i) => [place, shape[0][i]]));
        return { shape, bytes: this.memory.slice(at, at + size) };
      });
    });
  }

  /** Takes what another program gave. */
  take({ shape: [counts, sizes, numbers], bytes }) {
    return this.among([numbers.byteLength, bytes.byteLength], ([told, at]) => {
      new Uint32Array(this.memory, told, numbers.length).set(numbers);
      this.bytes(at, bytes.byteLength).set(new Uint8Array(bytes));
      let place = at;
      const places = [...counts].flatMap((count, i) => {
        const here = place;
        place += round(count * sizes[i]);
        return [here, count];
      });
      return this.exports.omarcs_take(told, numbers.length, ...places);
    });
  }

  // Joining them.

  /** Joins the lists of all parts, which it then forgets, as far as it takes to know the rounds. */
  join(lists) {
    return this.among([lists.length * 8], ([at]) => {
      new BigUint64Array(this.memory, at, lists.length).set(lists);
      return this.exports.omarcs_join(this.learned, at, lists.length);
    });
  }

  /** Which ticks of which part lie in which round: four words each, sorted by part. */
  spans(joined) {
    const count = this.exports.omarcs_spans(joined, 0, 0);
    return this.words(count * 4, (at) => 4 * this.exports.omarcs_spans(joined, at, count));
  }

  /** Writes the rows of a part that lie in these spans, a list of bytes for each column. */
  ticks(rows, spans) {
    return this.among([spans.length * 4, 12], ([at, counts]) => {
      new Uint32Array(this.memory, at, spans.length).set(spans);
      const ticks = this.exports.omarcs_ticks(rows, at, spans.length / 4, counts, 3);
      const [count, spotted, weapons] = new Uint32Array(this.memory, counts, 3);
      const lengths = TICK_WIDTHS.map((_, i) => (i < SPOTTED_BY ? count : i === SPOTTED_BY ? spotted : weapons));
      return this.among(lengths.map((length, i) => length * TICK_WIDTHS[i]), (places, start, size) => {
        this.exports.omarcs_ticks_give(ticks, ...places.flatMap((place, i) => [place, lengths[i]]));
        const bytes = this.memory.slice(start, start + size);
        const columns = places.map((place, i) => new Uint8Array(bytes, place - start, lengths[i] * TICK_WIDTHS[i]));
        return { count, spotted, weapons: new Uint32Array(bytes, places.at(-1) - start, weapons), columns: columns.slice(0, -1) };
      });
    });
  }

  /** Numbers the weapons in the rows of a part like those of the parts before it. */
  renumber(joined, { weapons, columns }) {
    const numbers = this.among([weapons.byteLength, weapons.length * 2], ([at, out]) => {
      new Uint32Array(this.memory, at, weapons.length).set(weapons);
      this.exports.omarcs_weapons(joined, at, weapons.length, out, weapons.length);
      return new Uint16Array(this.memory, out, weapons.length).slice();
    });
    if (numbers.every((number, i) => number === i)) return;
    const { buffer, byteOffset, byteLength } = columns[WEAPON];
    const held = new Uint16Array(buffer, byteOffset, byteLength / 2);
    for (let row = 0; row < held.length; row++) held[row] = numbers[held[row]];
  }

  /** Finds all other facts. Gives the columns in front of those of the rows, and the ones behind. */
  complete(joined) {
    this.exports.omarcs_complete(this.learned, joined);
    return [0, 1].map((behind) => this.written(this.exports.omarcs_columns(joined, behind)));
  }

  /** What stands in front of the values in each column of the rows, and where the values belong. It then forgets the facts. */
  heads(joined, rows, spotted) {
    return this.among([SPOTTED_BY * 4 + 4], ([at]) => {
      const heads = this.exports.omarcs_heads(joined, rows, spotted, at, SPOTTED_BY + 1);
      const ends = new Uint32Array(this.memory, at, SPOTTED_BY + 1).slice();
      return { bytes: this.written(heads), ends };
    });
  }

  /** Bytes the program has written, which it then forgets. */
  written(bytes) {
    const size = this.exports.omarcs_size(bytes) >>> 0;
    return this.among([size], ([at]) => {
      this.exports.omarcs_bytes(bytes, at, size);
      return this.bytes(at, size).slice();
    });
  }
}
