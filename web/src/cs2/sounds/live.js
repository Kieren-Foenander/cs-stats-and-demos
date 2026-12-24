// The sound of a round while it is being watched. Sounds are given to the
// browser a moment before they are due, so that a slow picture does not make
// them late, and then follow whoever makes them.
import { SECOND } from "../../round.js";
import { paceOf } from "./curves.js";
import { hearing } from "./heard.js";
import { FAINT, HEADROOM } from "./mix.js";
import { SHOTS, WORKED_OUT } from "./names.js";
import { Voice } from "./voice.js";

/** Seconds a sound is started ahead, and in which its file is fetched before that. */
const AHEAD = 0.12, FETCH = 6;
/** Ticks the picture may be off from where it should be before that counts as a jump. */
const JUMP = 12;
/** Seconds it goes quiet in after a pause or a jump, and in which something that ends does. */
const HUSH = 0.05, ENDS = 0.12;
/** The most that sounds at once; only a big fight gets there. */
const MOST = 72;
/** Seconds between two looks at where everything is, and at which walls are in between. */
const FOLLOW = 1 / 40, WALLS = 0.15;
/** Decoded files kept: a few minutes of a round. */
const KEEP = 320;
/** When time runs faster than this, only what matters is played. */
const HURRIED = 2;
const MATTERS = new Set([...Object.values(SHOTS).flat(), WORKED_OUT.explode, WORKED_OUT.planted, WORKED_OUT.defused, WORKED_OUT.CT, WORKED_OUT.T, "BaseGrenade.Explode", "Flashbang.Explode"]);

export class LiveSound {
  constructor(bank, { volume = 1 } = {}) {
    Object.assign(this, { bank, volume, voices: new Set(), walls: new Map(), next: 0, playing: false, round: null });
    bank.keep = KEEP;
  }

  /** Makes the browser's sound output. Only works after a click or a key. */
  open() {
    if (this.context) return this.context.resume();
    this.context = new AudioContext({ latencyHint: "interactive" });
    // Fights are louder than any one sound; this holds them down.
    this.held = new DynamicsCompressorNode(this.context, { threshold: -6, knee: 4, ratio: 16, attack: 0.002, release: 0.12 });
    this.master = new GainNode(this.context, { gain: this.volume });
    this.held.connect(this.master).connect(this.context.destination);
    return this.context.resume();
  }

  setVolume(volume) {
    this.volume = volume;
    this.master?.gain.setTargetAtTime(volume, this.context.currentTime, 0.02);
    if (!volume) this.hush();
  }

  /** Once a picture: which tick is on screen, how fast it goes, whose eyes they are and where the ear is. */
  update({ round, tick, speed, playing, viewpoint, ear }) {
    if (!this.volume || this.context?.state !== "running" || !this.bank.book) return;
    const now = this.context.currentTime, due = this.tick + (now - this.at) * SECOND * this.speed;
    const jumped = round !== this.round || speed !== this.speed || viewpoint !== this.viewpoint || Math.abs(tick - due) > JUMP * Math.max(1, speed);
    if (!playing) return this.playing && this.hush();
    if (!this.playing || jumped) this.begin(round, tick, speed, viewpoint, now);
    // Pictures come unevenly; what is heard should not.
    else [this.tick, this.at] = [due + (tick - due) * 0.05, now];
    this.start(ear, now);
    if (now - this.followed >= FOLLOW) this.follow(ear, now);
    if (now - this.asked >= WALLS) this.askWalls(ear, now);
  }

  /** From here on: what already sounds and goes on, such as a fire, and all that is still to come. */
  begin(round, tick, speed, viewpoint, now) {
    this.hush();
    if (round !== this.round) this.walls.clear();
    Object.assign(this, { round, tick, speed, viewpoint, at: now, playing: true, followed: 0, asked: 0 });
    this.sounds = this.bank.soundsOf(round);
    const next = this.sounds.findIndex((sound) => sound.tick >= tick);
    this.next = this.fetched = next < 0 ? this.sounds.length : next;
    this.late = this.sounds.slice(0, this.next).filter(({ until }) => until > tick);
  }

  /** The second at which a tick is there. */
  secondOf(tick) {
    return this.at + (tick - this.tick) / (SECOND * this.speed);
  }

  start(ear, now) {
    const { sounds, speed, bank, viewpoint } = this, rate = this.context.sampleRate;
    const until = (seconds) => this.tick + seconds * SECOND * speed;
    const fetch = (sound) => bank.parts(sound, viewpoint).forEach(({ file }) => bank.sound(file, rate));
    for (; this.fetched < sounds.length && sounds[this.fetched].tick < until(FETCH); this.fetched++) if (this.wanted(sounds[this.fetched])) fetch(sounds[this.fetched]);
    // A fire that was burning before comes in as soon as its file is there.
    this.late = this.late.filter((sound) => {
      const parts = bank.parts(sound, viewpoint);
      if (!parts.every(({ file }) => bank.ready(file, rate))) return fetch(sound), true;
      parts.forEach((part) => this.play(sound, part, ear, now));
      return false;
    });
    for (; this.next < sounds.length && sounds[this.next].tick < until(AHEAD); this.next++) {
      const sound = sounds[this.next];
      if (this.wanted(sound)) for (const part of bank.parts(sound, viewpoint)) this.play(sound, part, ear, now);
    }
  }

  wanted({ event }) {
    return this.speed <= HURRIED || MATTERS.has(event);
  }

  play(sound, { event, file, volume, pitch, delay }, ear, now) {
    const buffer = this.bank.ready(file, this.context.sampleRate), tick = sound.tick + delay * SECOND, at = Math.max(now, this.secondOf(tick));
    if (!buffer || this.voices.size >= MOST) return;
    const missed = Math.max(0, (this.tick - tick) / SECOND), voice = { sound, event, volume, pitch, at, tick };
    const heard = this.hear(voice, ear, Math.max(tick, this.tick));
    // What does not move will not get closer while it lasts, or hardly.
    if (heard.gain < FAINT && !sound.until) return;
    const loop = sound.until !== undefined && buffer.duration < ((sound.until - sound.tick) / SECOND) * pitch;
    if (!loop && missed * pitch > buffer.duration - 0.05) return;
    const placed = !sound.ui && heard.wide < 0.998;
    voice.playing = new Voice(this.context, this.held, buffer, { loop, placed, dull: !sound.ui });
    voice.playing.set(heard, pitch * paceOf(this.speed), at);
    voice.playing.start(at, (missed * pitch) % buffer.duration);
    voice.playing.source.onended = () => {
      this.voices.delete(voice);
      voice.playing.leave();
    };
    this.voices.add(voice);
  }

  hear(voice, ear, tick) {
    const heard = hearing(voice, { round: this.round, tick, ear, speed: this.speed, age: Math.max(0, tick - voice.tick) / SECOND, blocked: this.walls.get(voice.sound) });
    return { ...heard, gain: heard.gain * HEADROOM };
  }

  follow(ear, now) {
    this.followed = now;
    for (const voice of this.voices) {
      const { sound, playing, pitch, at, stopped } = voice;
      if (stopped || at > now) continue;
      if (sound.until <= this.tick) {
        voice.stopped = true;
        playing.stop(now, ENDS);
      } else if (!sound.ui) playing.follow(this.hear(voice, ear, this.tick), pitch * paceOf(this.speed), now);
    }
  }

  /** Asks about what sounds now and what is about to. */
  async askWalls(ear, now) {
    if (this.asking) return;
    this.asked = now;
    this.asking = true;
    const { round, sounds } = this, soon = [];
    for (let index = this.next; index < sounds.length && sounds[index].tick < this.tick + 2 * WALLS * SECOND * this.speed + AHEAD * SECOND; index++) if (this.wanted(sounds[index])) soon.push(sounds[index]);
    const asked = [...new Set([...[...this.voices].map(({ sound }) => sound), ...this.late, ...soon])].flatMap((sound) => {
      if (sound.ui || sound.line) return [];
      const loudest = this.bank.parts(sound, this.viewpoint).filter(({ event }) => event.walls)[0];
      if (!loudest) return [];
      const heard = hearing({ ...loudest, sound }, { round, tick: Math.max(sound.tick, this.tick), ear, speed: this.speed, age: 0 });
      return heard.gain < FAINT || heard.distance < 80 ? [] : [[sound, heard.at]];
    });
    const answers = asked.length ? await this.bank.walls(round, asked.map(([, at]) => [at, ear.at])).catch(() => []) : [];
    this.asking = false;
    if (round === this.round) asked.forEach(([sound], index) => this.walls.set(sound, answers[index] ?? 0));
  }

  /** Quiet, without a click. */
  hush() {
    this.playing = false;
    if (!this.context) return;
    const now = this.context.currentTime;
    for (const { playing, stopped, at } of this.voices) if (!stopped) playing.stop(now, at > now ? 0 : HUSH);
    this.voices.clear();
  }

  close() {
    this.hush();
    setTimeout(() => this.context?.close(), 2000 * HUSH);
  }
}

/** Where a camera of the 3D view is and looks, in the game's own directions and units. */
export function earOf({ matrixWorld: { elements: m } }, unit) {
  const ahead = [-m[10], -m[8], -m[9]];
  const degrees = (angle) => (angle * 180) / Math.PI;
  return { at: [m[14] / unit, m[12] / unit, m[13] / unit], yaw: degrees(Math.atan2(ahead[1], ahead[0])), pitch: degrees(-Math.asin(Math.max(-1, Math.min(1, ahead[2])))) };
}
