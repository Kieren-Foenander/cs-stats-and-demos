// The sound of a whole edit, worked out ahead: pieces of rounds at any speed, each
// heard from its own place, with nothing that clicks where they meet.
import { SECOND } from "../../round.js";
import { OPEN, crowdOf, curveAt, heardFrom, paceOf } from "./curves.js";
import { whereIs } from "./heard.js";
import { limit } from "./limit.js";
import { SOFT, Voice } from "./voice.js";

/** How often a second everything that moves is looked at, and how often walls are. */
const RATE = 60, WALLS = 5;
/** Seconds a sound may ring on after a cut, and into the next piece from before it. */
const OVERHANG = 0.14, BEFORE = 4;
/** Seconds in which something that is told to stop does. */
const ENDS = 0.12;
/** Quieter than this nobody would hear it. */
const FAINT = 0.0015;
/** Pieces that follow each other this closely, in ticks, are one: nothing is cut. */
const JOINED = 3;
/** Seconds that are played at once, and how many of those pieces side by side. */
const SLICE = 3, LANES = 8;
/** Room for a few guns at once, so that the limiter only has to help with fights. */
const HEADROOM = 0.6;

/** Pieces of the same round that go on where the one before stopped, together. */
export function runsOf(segments) {
  const runs = [];
  for (const segment of segments) {
    const before = runs.at(-1)?.at(-1);
    const goesOn = before && before.round === segment.round && Math.abs(before.start + before.seconds - segment.start) < 1e-3 && Math.abs(segment.tickAt(0) - before.tickAt(before.seconds)) < JOINED;
    if (goesOn) runs.at(-1).push(segment);
    else runs.push([segment]);
  }
  return runs;
}

/** The time of a run: which tick it is at a second, when a tick comes by, and how fast it goes. */
export class Clock {
  constructor(run) {
    this.start = run[0].start;
    this.end = run.at(-1).start + run.at(-1).seconds;
    this.run = run;
    this.steps = Math.max(2, Math.ceil((this.end - this.start) * RATE * 4) + 1);
    this.step = (this.end - this.start) / (this.steps - 1);
    this.ticks = Float64Array.from({ length: this.steps }, (_, step) => this.tickAt(this.start + step * this.step));
    for (let step = 1; step < this.steps; step++) this.ticks[step] = Math.max(this.ticks[step], this.ticks[step - 1]);
  }

  /** The piece at a second of the edit, and how far it is into it. */
  piece(second) {
    const segment = this.run.findLast(({ start }) => start <= second + 1e-6) ?? this.run[0];
    return [segment, Math.min(segment.seconds, Math.max(0, second - segment.start))];
  }

  tickAt(second) {
    const [segment, into] = this.piece(second);
    return segment.tickAt(into);
  }

  /** The first second at which a tick is there. */
  secondAt(tick) {
    let [low, high] = [0, this.steps - 1];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.ticks[middle] < tick) low = middle + 1;
      else high = middle;
    }
    if (!low) return this.start;
    const [from, to] = [this.ticks[low - 1], this.ticks[low]];
    return this.start + (low - 1 + Math.min(1, (tick - from) / (to - from || 1))) * this.step;
  }

  /** 1 is as fast as it was played. */
  speedAt(second) {
    const step = Math.min(this.steps - 2, Math.max(0, Math.floor((second - this.start) / this.step))), low = Math.max(0, step - 2), high = Math.min(this.steps - 1, step + 3);
    return (this.ticks[high] - this.ticks[low]) / ((high - low) * this.step) / SECOND;
  }
}

/**
 * The game's sounds for an edit, as one stereo AudioBuffer that lasts until the
 * end of the last segment. A segment is `{ round, start, seconds, tickAt, viewpoint, listener, gain }`.
 * `only` can leave sounds out, by what `soundsOf` says of them.
 */
export async function mixSegments(bank, segments, { sampleRate = 48000, ceiling, only = () => true } = {}) {
  await bank.open();
  const seconds = Math.max(0, ...segments.map(({ start, seconds }) => start + seconds));
  const mix = new AudioBuffer({ numberOfChannels: 2, length: Math.max(1, Math.round(seconds * sampleRate)), sampleRate });
  const voices = runsOf(segments).flatMap((run) => plan(bank, run, only));
  await Promise.all([...Map.groupBy(voices, ({ clock }) => clock)].map(([{ run }, voices]) => hearWalls(bank, run[0].round, voices)));
  const buffers = new Map(await Promise.all([...new Set(voices.map(({ file }) => file))].map(async (file) => [file, await bank.sound(file, sampleRate)])));
  const parts = voices.flatMap((voice) => (buffers.get(voice.file) ? (course(voice, buffers.get(voice.file), seconds) ?? []) : []));
  const channels = [0, 1].map((channel) => mix.getChannelData(channel));
  // A few seconds at a time, side by side: a browser takes one core for each.
  const slices = [...Map.groupBy(parts, ({ start }) => Math.floor(start / SLICE))];
  await Promise.all(Array.from({ length: LANES }, async () => {
    for (let next = slices.shift(); next; next = slices.shift()) await renderSlice(next[0] * SLICE, next[1], channels, sampleRate);
  }));
  mix.lowered = limit(channels, sampleRate, ceiling);
  fadeOut(channels, Math.round(0.02 * sampleRate));
  return mix;
}

/** Plays what starts in one slice, as long as it lasts, and adds it to the rest. */
async function renderSlice(from, parts, channels, sampleRate) {
  const first = Math.round(from * sampleRate), length = Math.ceil((Math.max(...parts.map(({ end }) => end)) - from) * sampleRate);
  const context = new OfflineAudioContext(2, Math.max(1, Math.min(channels[0].length - first, length)), sampleRate);
  for (const part of parts) play(context, part, from);
  const slice = await context.startRendering();
  channels.forEach((channel, side) => {
    const heard = slice.getChannelData(side);
    for (let at = 0; at < heard.length; at++) channel[first + at] += HEADROOM * heard[at];
  });
}

/** Everything that can be heard in a run, with where it is over time. */
function plan(bank, run, only) {
  const clock = new Clock(run), { round } = run[0], first = clock.ticks[0], last = clock.ticks.at(-1);
  return bank.soundsOf(round).flatMap((sound) => {
    if (sound.tick >= last || sound.tick < first - (sound.until > first ? Infinity : BEFORE * SECOND) || !only(sound)) return [];
    const began = Math.max(first, sound.tick), [{ viewpoint }] = clock.piece(clock.secondAt(began) + 1e-4);
    return bank.parts(sound, viewpoint).flatMap(({ event, file, volume, pitch, delay }) => {
      const tick = sound.tick + delay * SECOND;
      if (tick >= last) return [];
      return [{ clock, sound, event, file, volume, pitch, walls: [], start: clock.secondAt(Math.max(first, tick)), missed: Math.max(0, first - tick) / SECOND }];
    });
  });
}

/** The ear at a second, and how a voice sounds to it. */
function hear({ clock, sound, event, volume, walls, missed, start }, second) {
  const now = Math.min(second, clock.end - 1e-6), [segment, into] = clock.piece(now), tick = segment.tickAt(into), speed = clock.speedAt(now);
  const level = volume * (segment.gain ?? 1) * crowdOf(speed) * (event.time ? curveAt(event.time, missed + (tick - clock.tickAt(start)) / SECOND) : 1);
  if (sound.ui) return { gain: level, wide: 1, cutoff: OPEN, from: [0, 0, -1], speed };
  const ear = segment.listener(into), at = whereIs(sound, segment.round, event, tick, ear.at);
  const blocked = walls.length ? between(walls, (now - start) * WALLS) : 0, heard = heardFrom(event, at, ear, blocked);
  return { ...heard, gain: heard.gain * level, speed, at, ear };
}

/** A value from a list at a place between two of them. */
function between(list, place) {
  const low = Math.min(list.length - 1, Math.floor(place)), high = Math.min(list.length - 1, low + 1);
  return list[low] + (list[high] - list[low]) * (place - Math.floor(place));
}

/** Asks what walls do to the voices that mind them. */
async function hearWalls(bank, round, voices) {
  const pairs = [], places = [];
  for (const voice of voices) {
    if (!voice.event.walls || voice.sound.ui || voice.sound.line) continue;
    const seconds = Math.min(voice.clock.end - voice.start, voice.sound.until ? 8 : 2);
    for (let index = 0; index <= seconds * WALLS; index++) {
      const { at, ear, gain, distance } = hear(voice, voice.start + index / WALLS);
      voice.walls.push(0);
      // Next to the ear nothing is in between.
      if (gain < FAINT || distance < 80) continue;
      pairs.push([at, ear.at]);
      places.push([voice.walls, index]);
    }
  }
  const answers = await bank.walls(round, pairs);
  places.forEach(([walls, index], place) => (walls[index] = answers[place]));
}

/** How one voice goes: when it starts and ends, and where and how loud it is in between. Null if nobody hears it. */
function course(voice, buffer, over) {
  const { clock, sound, pitch, start, missed } = voice;
  const stops = sound.until === undefined ? Infinity : sound.until > clock.ticks.at(-1) ? clock.end + 1 : clock.secondAt(sound.until);
  const loop = sound.until !== undefined && buffer.duration < ((sound.until - sound.tick) / SECOND) * pitch;
  const last = Math.min(clock.end + OVERHANG, over, stops + ENDS), all = [];
  let left = loop ? Infinity : buffer.duration - missed * pitch, loudest = 0;
  if (left < 0.02 || start >= Math.min(last, stops)) return null;
  for (let second = start; ; second += 1 / RATE) {
    const heard = hear(voice, second), pace = pitch * paceOf(heard.speed);
    all.push({ at: second, heard, pace });
    loudest = Math.max(loudest, heard.gain);
    left -= pace / RATE;
    if (left <= 0 || second >= last) break;
  }
  if (loudest < FAINT) return null;
  // What stands still needs no more than where it was.
  let kept = all[0];
  const moments = all.filter((moment, index) => {
    const needed = !index || index === all.length - 1 || changed(kept, moment) || changed(moment, all[index + 1]);
    if (needed) kept = moment;
    return needed;
  });
  const fade = stops < clock.end ? { at: Math.max(start + SOFT, stops), seconds: ENDS } : left > 0 && clock.end + OVERHANG <= over ? { at: Math.max(start + SOFT, clock.end), seconds: OVERHANG } : null;
  return { buffer, loop, start, offset: loop ? (missed * pitch) % buffer.duration : missed * pitch, moments, fade, end: fade ? fade.at + fade.seconds : all.at(-1).at };
}

/** Puts one voice where and when it belongs, in a context that starts at `from`. */
function play(context, { buffer, loop, start, offset, moments, fade }, from) {
  const all = (test) => moments.every(({ heard }) => test(heard));
  const voice = new Voice(context, context.destination, buffer, { loop, dull: !all(({ cutoff }) => cutoff > 0.85 * OPEN), wide: !all(({ wide }) => wide < 0.002), placed: !all(({ wide }) => wide > 0.998) });
  moments.forEach(({ at, heard, pace }, index) => voice[index ? "reach" : "set"](heard, pace, at - from));
  voice.start(start - from, offset);
  if (fade) voice.stop(fade.at - from, fade.seconds);
}

function changed({ heard: a, pace }, { heard: b, pace: next }) {
  return Math.abs(a.gain - b.gain) > 0.01 * a.gain + 1e-4 || Math.abs(pace - next) > 1e-3 || Math.abs(a.wide - b.wide) > 0.01 || Math.abs(a.cutoff - b.cutoff) > 0.03 * a.cutoff || a.from.some((value, axis) => Math.abs(value - b.from[axis]) > 0.02);
}

function fadeOut(channels, length) {
  for (const channel of channels) for (let back = 1; back <= Math.min(length, channel.length); back++) channel[channel.length - back] *= (back - 1) / length;
}
