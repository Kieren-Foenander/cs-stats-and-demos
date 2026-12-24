// The music under a movie: CS2's own music kits or any other file, where its
// beats are (`analyse`), how it makes room for shots (`mixMusic`), and the two
// together at the loudness videos have (`mixdown`).
import { loudness } from "./music/loudness.js";
import { gainOf, limit } from "./sounds/limit.js";

export { analyse } from "./music/analyse.js";
export { loudness } from "./music/loudness.js";

/** The shortest fade, in seconds, so that music never starts or stops with a click. */
const SOFT = 0.005;
/** How far music steps back for a shot, in dB, and the seconds it takes to go, stay and return. */
const DUCK = { depth: 6, attack: 0.012, hold: 0.05, release: 0.22 };
/** What videos are played at, in LUFS, and the highest a peak may get, in dB. */
const LOUDNESS = -14, CEILING = -1;
/** Decibels something quiet is turned up at most: silence should stay silent. */
const MOST = 18;

export class MusicKits {
  constructor({ base = "/assets", api = "/api/music" } = {}) {
    Object.assign(this, { base, api });
  }

  /** Every kit the game has: `[{ kit, name, pieces: { mainmenu: seconds, … } }]`. */
  async list() {
    this.kits ??= ask(this.api).then(({ kits }) => kits);
    this.kits.catch(() => (this.kits = null));
    return this.kits;
  }

  /** One piece of a kit, decoded. The kit is taken out of the game the first time. */
  async piece(kit, name = "mainmenu", sampleRate = 48000) {
    const { files } = await ask(`${this.api}/${kit}`);
    if (!files[name]) throw new Error(`This music kit has no ${name}.`);
    return decode(await (await fetch(`${this.base}/music/${kit}/${files[name]}`)).arrayBuffer(), sampleRate);
  }
}

async function ask(path) {
  const reply = await fetch(path), answer = await reply.json();
  if (!reply.ok) throw new Error(answer.error);
  return answer;
}

/** Any sound file, such as one of the user's own, as an AudioBuffer. */
export const decode = (bytes, sampleRate = 48000) => new OfflineAudioContext(2, 1, sampleRate).decodeAudioData(bytes);

const channelsOf = (buffer) => [0, 1].map((side) => buffer.getChannelData(Math.min(side, buffer.numberOfChannels - 1)));

/** Both sides of a buffer as one, for `analyse`. */
export function mono(buffer) {
  const [left, right] = channelsOf(buffer);
  return left.map((value, at) => (value + right[at]) / 2);
}

/**
 * `seconds` of `music` from its second `start` on, stepping back at every second
 * of `duckAt`, which counts from where the result begins. Where the music is
 * over it is silent.
 */
export function mixMusic({ music, start = 0, seconds, duckAt = [], gain = 1, fadeIn = SOFT, fadeOut = SOFT, duck = {} }) {
  const { sampleRate } = music, length = Math.max(1, Math.round(seconds * sampleRate)), from = Math.round(start * sampleRate);
  const out = new AudioBuffer({ numberOfChannels: 2, length, sampleRate }), level = ducking(length, sampleRate, duckAt, { ...DUCK, ...duck });
  // It fades before its own end too, should that come first.
  const last = Math.min(length, music.length - from), [rise, fall] = [fadeIn, fadeOut].map((fade) => Math.max(SOFT, fade) * sampleRate);
  channelsOf(music).forEach((source, side) => {
    const channel = out.getChannelData(side);
    for (let at = Math.max(0, -from); at < last; at++) channel[at] = source[from + at] * gain * level[at] * ease(at / rise) * ease((last - at) / fall);
  });
  return out;
}

const ease = (share) => (share >= 1 ? 1 : share <= 0 ? 0 : Math.sin((share * Math.PI) / 2) ** 2);

/** How loud music is at every sample when it steps back for each of `moments`. */
export function ducking(length, rate, moments, { depth, attack, hold, release } = DUCK) {
  const level = new Float32Array(length).fill(1), lowest = gainOf(-depth);
  for (const moment of moments) {
    const first = Math.max(0, Math.floor((moment - attack) * rate)), last = Math.min(length, Math.ceil((moment + hold + release) * rate));
    for (let at = first; at < last; at++) {
      const second = at / rate - moment, share = second < 0 ? 1 + second / attack : second < hold ? 1 : 1 - (second - hold) / release;
      level[at] = Math.min(level[at], 1 - (1 - lowest) * ease(share));
    }
  }
  return level;
}

/**
 * The game's sounds and the music as one, at about -14 LUFS and never over -1 dB,
 * also between samples. Either may be null. Says how loud it got in `loudness`.
 */
export function mixdown(game, music, { target = LOUDNESS, ceiling = CEILING } = {}) {
  const parts = [game, music].filter(Boolean), { sampleRate } = parts[0];
  if (parts.some((part) => part.sampleRate !== sampleRate)) throw new Error("The game and the music need the same sample rate.");
  const out = new AudioBuffer({ numberOfChannels: 2, length: Math.max(...parts.map(({ length }) => length)), sampleRate }), channels = channelsOf(out);
  for (const part of parts) channelsOf(part).forEach((source, side) => source.forEach((value, at) => (channels[side][at] += value)));
  out.loudness = master(channels, sampleRate, target, ceiling);
  return out;
}

/** Brings `channels` to a loudness in place. The limiter takes some of it away, so it goes there in steps. */
export function master(channels, rate, target = LOUDNESS, ceiling = CEILING) {
  const raw = channels.map((channel) => channel.slice()), now = loudness(raw, rate);
  if (!Number.isFinite(now)) return now;
  let [up, reached] = [Math.min(MOST, target - now), now];
  for (let round = 0; round < 6; round++) {
    channels.forEach((channel, side) => raw[side].forEach((value, at) => (channel[at] = value * gainOf(up))));
    limit(channels, rate, gainOf(ceiling));
    reached = loudness(channels, rate);
    if (Math.abs(target - reached) < 0.2) break;
    up = Math.min(MOST, up + 1.3 * (target - reached));
  }
  return reached;
}
