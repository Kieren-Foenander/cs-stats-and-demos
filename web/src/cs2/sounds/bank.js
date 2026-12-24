// The game's sounds as the exporter left them: what each event plays, and the files, read once.
import { chance } from "./curves.js";
import { listSounds } from "./heard.js";
import { ONLOOKER, SHOOTER, VICTIM } from "./names.js";

/** Children of children are the most the game has. */
const DEEPEST = 3;
/** Places in one question about walls; the server refuses to read much more. */
const PLACES = 1000;

export class SoundBank {
  /** `keep` is how many decoded files stay in memory; those not asked for the longest go first. */
  constructor({ base = "/assets", keep = Infinity } = {}) {
    Object.assign(this, { base, keep, book: null, decoded: new Map(), lists: new WeakMap() });
  }

  /** Reads what sounds there are. Fails with words to show when they were never exported. */
  async open() {
    this.opening ??= (async () => {
      const reply = await fetch(`${this.base}/sounds.json`);
      if (!reply.ok) throw new Error("The game's sounds have not been exported yet.");
      this.book = await reply.json();
      return this;
    })();
    this.opening.catch(() => (this.opening = null));
    return this.opening;
  }

  event(name) {
    return this.book.events[name.toLowerCase()];
  }

  /** Every sound of a round, worked out once. */
  soundsOf(round) {
    if (!this.lists.has(round)) this.lists.set(round, listSounds(round, this.book));
    return this.lists.get(round);
  }

  /**
   * What one sound of a round plays for whoever is `viewpoint`, or for someone
   * looking on: `{ event, file, volume, pitch, delay }`, delay in seconds.
   */
  parts(sound, viewpoint) {
    const own = sound.seat !== null && sound.seat === viewpoint, name = this.nameFor(sound, viewpoint);
    if (sound.own && !own) return [];
    // Nobody hears a bullet pass that they fired themselves.
    if (sound.line && own) return [];
    const found = [];
    const gather = (name, delay, depth) => {
      const event = this.event(name);
      if (!event || (event.own && !own)) return;
      const later = delay + (event.delay ?? 0), draw = (what) => chance(name, sound.tick, sound.seat, what);
      const between = ([low, high] = [0, 0], what) => low + (high - low) * draw(what);
      if (event.files) {
        const pitch = (event.pitch ?? 1) + between(event.pitches, "pitch"), volume = Math.max(0, event.volume + between(event.volumes, "volume"));
        found.push({ event, file: event.files[Math.floor(draw("file") * event.files.length)], volume, pitch, delay: later });
      }
      if (depth < DEEPEST) for (const child of event.also ?? []) gather(child, later, depth + 1);
    };
    gather(name, 0, 1);
    return found;
  }

  /** The shooter hears their hits differently, and so does whoever is hit. */
  nameFor({ event, seat, by, weapon }, viewpoint) {
    if (viewpoint === null || !event.endsWith(ONLOOKER)) return event;
    const hit = event.slice(0, -ONLOOKER.length);
    const names = seat === viewpoint ? [hit + VICTIM] : by === viewpoint ? [/knife|bayonet/.test(weapon) && `${hit}.Knife${SHOOTER}`, hit + SHOOTER] : [];
    return names.find((name) => name && this.event(name)) ?? event;
  }

  /** A file, decoded, or null if it cannot be had. */
  sound(file, sampleRate = 48000) {
    const key = `${file} ${sampleRate}`;
    const loading = this.decoded.get(key) ?? this.read(file, sampleRate).catch((problem) => (console.warn(`${file}: ${problem.message}`), null)).then((buffer) => (loading.buffer = buffer));
    this.decoded.delete(key);
    this.decoded.set(key, loading);
    if (this.decoded.size > this.keep) this.decoded.delete(this.decoded.keys().next().value);
    return loading;
  }

  /** The same, but only if it is there already. */
  ready(file, sampleRate = 48000) {
    return this.decoded.get(`${file} ${sampleRate}`)?.buffer ?? null;
  }

  async read(file, sampleRate) {
    const { kind } = this.book, reply = await fetch(`${this.base}/sounds/${file}.${typeof kind === "string" ? kind : kind[file]}`);
    if (!reply.ok) throw new Error("this sound is missing");
    this.decoder = this.decoder?.sampleRate === sampleRate ? this.decoder : new OfflineAudioContext(2, 1, sampleRate);
    return this.decoder.decodeAudioData(await reply.arrayBuffer());
  }

  /** How much walls keep from an ear of each `[source, ear]`, 0 to 1. Nothing where nobody knows. */
  async walls(round, pairs) {
    const answers = [];
    for (let from = 0; from < pairs.length; from += PLACES) answers.push(this.ask(round, pairs.slice(from, from + PLACES)));
    return (await Promise.all(answers)).flat();
  }

  async ask(round, pairs) {
    const nothing = pairs.map(() => 0);
    if (!round.id) return nothing;
    const places = Int16Array.from(pairs.flat(2), Math.round), text = btoa(Array.from(new Uint8Array(places.buffer), (byte) => String.fromCharCode(byte)).join(""));
    const reply = await fetch(`/api/matches/${round.id}/walls/${text.replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "")}`).catch(() => null);
    return reply?.ok ? Array.from(new Uint8Array(await reply.arrayBuffer()), (share) => share / 255) : nothing;
  }
}
