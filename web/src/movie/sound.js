// The soundtrack of a movie: what the game sounded like where the camera is,
// and the whooshes and hits an editor puts over cuts and titles.
import { decode, loudness, mixdown, mixMusic } from "../cs2/music.js";
import { mixSegments, SoundBank } from "../cs2/sound.js";
import { eyeOf } from "../stage.js";

const RATE = 48000;
/** Seconds a whoosh takes to come up to its cut, and the length of all of it. */
const RISE = 0.2;
const WHOOSH = 0.5;
const HIT = 1.5;
/** Seconds in which the sound of a clip comes and goes where clips meet. */
const SEAM = 0.004;
/** How loud music is brought to before it goes under the shots, in LUFS. */
const UNDER = -17;
/** And how loud the map is by itself. */
const AIR = -37;

/** All of a movie as one AudioBuffer; of a clip of a montage only what the game sounds like, for `montageSound`. */
export async function soundtrack(stage, reel, rounds, clip = null) {
  const bank = await new SoundBank().open();
  const segments = reel.shots.map((shot) => {
    const round = rounds.get(shot.round);
    const listener = (second) => {
      if (shot.seat !== null) {
        const state = stateAt(round, shot.seat, stage.tickAt(shot, second));
        return { at: eyeOf(state), yaw: state.yaw, pitch: state.pitch };
      }
      const { at, yaw, pitch } = stage.viewAt(shot, second);
      return { at, yaw, pitch };
    };
    return { round, start: shot.start, seconds: shot.seconds, tickAt: (second) => stage.tickAt(shot, second), viewpoint: shot.seat, listener, gain: shot.loud };
  });
  const mix = await mixSegments(bank, segments, { sampleRate: RATE });
  await breathe(mix, reel);
  await dress(mix, reel, rounds, clip);
  if (clip) return mix;
  const duckAt = reel.shots.flatMap((shot) => [...shot.kills.map(([second]) => shot.start + second), ...(shot.caption?.text && shot.caption.style === "punch" ? [shot.start + shot.said + 0.06] : [])]);
  return mixdown(mix, reel.music ? await music(reel.music.parts, reel.seconds, duckAt) : null);
}

/** The clips of a montage one after another, with their music over all of them. */
export async function montageSound({ clips, parts, seconds }) {
  const context = new OfflineAudioContext(2, Math.ceil(seconds * RATE), RATE);
  const noise = hiss(context, WHOOSH);
  for (const [index, { file, start, enter }] of clips.entries()) {
    const source = new AudioBufferSourceNode(context, { buffer: await piece(file) });
    const level = new GainNode(context, { gain: 0 });
    const end = Math.min(clips[index + 1]?.start ?? seconds, start + source.buffer.duration);
    // Cut, but without a click.
    level.gain.setValueAtTime(0, start);
    level.gain.linearRampToValueAtTime(1, start + SEAM);
    level.gain.setValueAtTime(1, end - SEAM);
    level.gain.linearRampToValueAtTime(0, end);
    source.connect(level).connect(context.destination);
    source.start(start);
    source.stop(end);
    // It rises over the end of the clip before.
    if (index && (enter === "whip" || enter === "flash")) whoosh(context, noise, start - RISE, enter === "whip" ? 0.34 : 0.22);
  }
  const mix = await context.startRendering();
  // Songs this loud get louder still when they are packed for a video.
  return mixdown(mix, parts ? await music(parts, seconds, clips.flatMap(({ hits }) => hits), true) : null, { ceiling: -2.5 });
}

async function piece(file) {
  const reply = await fetch(`/api/studio/music/${file}`);
  if (!reply.ok) throw new Error("The music of this movie could not be read.");
  return decode(await reply.arrayBuffer(), RATE);
}

/** Lays what the map sounds like by itself under everything, so that quiet is never dead. */
async function breathe(mix, { map, seconds }) {
  const reply = await fetch(`/assets/sounds/air/${map}.ogg`);
  if (!reply.ok) return;
  const buffer = await decode(await reply.arrayBuffer(), RATE);
  const loud = loudness([0, 1].map((side) => buffer.getChannelData(side)), RATE);
  const context = new OfflineAudioContext(2, mix.length, RATE);
  const gain = Math.min(8, 10 ** ((AIR - loud) / 20));
  // Loops are laid over each other at their ends, where they do not fit.
  const lap = Math.min(3, buffer.duration / 4);
  for (let start = 0; start < seconds; start += buffer.duration - lap) {
    const level = new GainNode(context, { gain: 0 });
    level.gain.setValueAtTime(start ? 0 : gain, start);
    level.gain.linearRampToValueAtTime(gain, start + lap);
    level.gain.setValueAtTime(gain, start + buffer.duration - lap);
    level.gain.linearRampToValueAtTime(0, start + buffer.duration);
    const source = new AudioBufferSourceNode(context, { buffer });
    source.connect(level).connect(context.destination);
    source.start(start);
  }
  const air = await context.startRendering();
  for (const side of [0, 1]) {
    const [under, over] = [mix.getChannelData(side), air.getChannelData(side)];
    for (let at = 0; at < under.length; at++) under[at] += over[at];
  }
}

/** What is heard of a file, as one stretch per side. */
function heard(buffer, file, parts, seconds) {
  const stretches = parts.flatMap((part, index) => (part.file === file && part.volume > 0 ? [[part.from, part.from + (parts[index + 1]?.start ?? seconds) - part.start]] : []));
  return [0, 1].map((side) => {
    const channel = buffer.getChannelData(Math.min(side, buffer.numberOfChannels - 1));
    const pieces = stretches.map(([from, to]) => channel.subarray(Math.round(from * RATE), Math.round(to * RATE)));
    const all = new Float32Array(pieces.reduce((sum, { length }) => sum + length, 0));
    let at = 0;
    for (const one of pieces) {
      all.set(one, at);
      at += one.length;
    }
    return all;
  });
}

/**
 * The music of a movie, one stretch after another, which steps back at every
 * second of `duckAt`. With `even`, songs are as loud as each other where they
 * are heard, however quiet the rest of them is.
 */
async function music(parts, seconds, duckAt, even = false) {
  const context = new OfflineAudioContext(2, Math.ceil(seconds * RATE), RATE);
  const files = new Map();
  for (const { file } of parts) {
    if (files.has(file)) continue;
    const buffer = await piece(file);
    const loud = loudness(even ? heard(buffer, file, parts, seconds) : [0, 1].map((side) => buffer.getChannelData(Math.min(side, buffer.numberOfChannels - 1))), RATE);
    files.set(file, { buffer, gain: 10 ** ((UNDER - loud) / 20) });
  }
  parts.forEach(({ file, start, from, volume, muffle, fade }, index) => {
    const { buffer, gain } = files.get(file);
    const next = parts[index + 1];
    const end = Math.min(seconds, next ? next.start + next.fade : seconds);
    if (volume <= 0 || end <= start) return;
    const source = new AudioBufferSourceNode(context, { buffer });
    const level = new GainNode(context, { gain: 0 });
    level.gain.setValueAtTime(0, start);
    level.gain.linearRampToValueAtTime(volume * gain, Math.min(start + fade, end));
    if (next) {
      level.gain.setValueAtTime(volume * gain, Math.max(start + fade, next.start));
      level.gain.linearRampToValueAtTime(0, end);
    }
    let last = source;
    // Twice, for a wall is a steep filter.
    if (muffle) for (let wall = 0; wall < 2; wall++) last = last.connect(new BiquadFilterNode(context, { type: "lowpass", frequency: muffle, Q: 0.6 }));
    last.connect(level).connect(context.destination);
    source.start(start, from, end - start);
  });
  const all = await context.startRendering();
  return mixMusic({ music: all, start: 0, seconds, duckAt, fadeOut: 1.6 });
}

/** Someone at a tick, or as they were when they died. */
function stateAt(round, seat, tick) {
  for (let back = 0; back < 640; back++) {
    const state = back ? round.ticks.row(seat, Math.floor(tick) - back) : round.ticks.at(seat, tick);
    if (state?.health > 0) return state;
  }
  throw new Error("Someone whose eyes the movie looks through is not in the Demo then.");
}

/** The sounds a script asks for. What goes on into the next shot is one sound. */
function tension(context, noise, { shots }, rounds) {
  const told = [];
  for (const shot of shots) for (const { kind, from, to, volume } of shot.sounds) {
    const before = told.findLast((one) => one.kind === kind);
    if ((kind === "drone" || kind === "heartbeat") && before && Math.abs(before.to - shot.start - from) < 0.05) before.to = shot.start + to;
    else told.push({ kind, from: shot.start + from, to: shot.start + to, volume });
  }
  const at = (second) => {
    const shot = shots.findLast(({ start }) => start <= second) ?? shots[0];
    const place = Math.min(shot.ticks.length - 1, Math.round(((second - shot.start) / shot.seconds) * (shot.ticks.length - 1)));
    return 115 - (shot.ticks[place] - rounds.get(shot.round).about.live) / 64;
  };
  for (const { kind, from, to, volume } of told) {
    if (kind === "boom") hit(context, from, volume);
    if (kind === "riser") riser(context, from, to, volume);
    if (kind === "drone") drone(context, from, to, volume);
    // Faster and faster as the round runs out.
    if (kind === "heartbeat") for (let now = from; now < to; now += 0.46 + 0.5 * Math.min(1, Math.max(0, at(now) / 25))) {
      thump(context, now, volume);
      thump(context, now + 0.15, volume * 0.6);
    }
    if (kind === "ticking") {
      let second = Math.ceil(at(from));
      for (let now = from; now < to; now += 1 / 200) {
        const here = Math.ceil(at(now));
        if (here < second) click(context, noise, now, volume, here % 2);
        second = here;
      }
    }
  }
}

function thump(context, start, loud) {
  const source = new OscillatorNode(context, { frequency: 72 });
  const gain = new GainNode(context, { gain: 0 });
  source.frequency.setValueAtTime(72, start);
  source.frequency.exponentialRampToValueAtTime(42, start + 0.12);
  gain.gain.setValueAtTime(0, start);
  gain.gain.linearRampToValueAtTime(loud * 0.8, start + 0.014);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.22);
  source.connect(gain).connect(context.destination);
  source.start(start);
  source.stop(start + 0.24);
}

function click(context, noise, start, loud, high) {
  const source = new AudioBufferSourceNode(context, { buffer: noise });
  const band = new BiquadFilterNode(context, { type: "bandpass", Q: 9, frequency: high ? 2900 : 2300 });
  const gain = new GainNode(context, { gain: loud * 1.6 });
  gain.gain.setValueAtTime(loud * 1.6, start);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.05);
  source.connect(band).connect(gain).connect(context.destination);
  source.start(start, 0, 0.06);
}

function riser(context, start, end, loud) {
  const [long, bend] = [end - start, 0.8];
  const source = new AudioBufferSourceNode(context, { buffer: hiss(context, 2), loop: true });
  const band = new BiquadFilterNode(context, { type: "bandpass", Q: 1.4, frequency: 300 });
  band.frequency.setValueAtTime(300, start);
  band.frequency.exponentialRampToValueAtTime(6000, end);
  const voices = [1, 1.008, 1.5].map((tune) => {
    const voice = new OscillatorNode(context, { type: "sawtooth", frequency: 70 * tune });
    voice.frequency.setValueAtTime(70 * tune, start);
    voice.frequency.exponentialRampToValueAtTime(560 * tune, end);
    voice.start(start);
    voice.stop(end);
    return voice;
  });
  const soft = new BiquadFilterNode(context, { type: "lowpass", frequency: 400 });
  soft.frequency.setValueAtTime(400, start);
  soft.frequency.exponentialRampToValueAtTime(4000, end);
  const gain = new GainNode(context, { gain: 0.0001 });
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(loud * 0.12, start + long * bend * 0.6);
  gain.gain.exponentialRampToValueAtTime(loud * 0.5, end - 0.01);
  gain.gain.linearRampToValueAtTime(0, end);
  for (const voice of voices) voice.connect(new GainNode(context, { gain: 0.16 })).connect(soft);
  soft.connect(gain);
  source.connect(band).connect(gain).connect(context.destination);
  source.start(start);
  source.stop(end);
}

/** Hiss that is the same every time. */
function hiss(context, seconds) {
  const buffer = context.createBuffer(1, seconds * context.sampleRate, context.sampleRate);
  const samples = buffer.getChannelData(0);
  let seed = 11;
  for (let at = 0; at < samples.length; at++) samples[at] = ((seed = (seed * 48271) % 2147483647) / 1073741823.5) - 1;
  return buffer;
}

function drone(context, start, end, loud) {
  const low = new BiquadFilterNode(context, { type: "lowpass", frequency: 210, Q: 2 });
  const gain = new GainNode(context, { gain: 0 });
  gain.gain.setValueAtTime(0, start);
  gain.gain.linearRampToValueAtTime(loud * 0.3, start + Math.min(1.2, (end - start) / 2));
  gain.gain.setValueAtTime(loud * 0.3, Math.max(start + Math.min(1.2, (end - start) / 2), end - 0.12));
  gain.gain.linearRampToValueAtTime(0, end);
  // The filter breathes.
  const breath = new OscillatorNode(context, { frequency: 0.19 });
  breath.connect(new GainNode(context, { gain: 70 })).connect(low.frequency);
  [55, 55.5, 58.3, 110.4].forEach((frequency, index) => {
    const voice = new OscillatorNode(context, { type: "sawtooth", frequency });
    voice.connect(new GainNode(context, { gain: index === 2 ? 0.14 : 0.3 })).connect(low);
    voice.start(start);
    voice.stop(end);
  });
  breath.start(start);
  breath.stop(end);
  low.connect(gain).connect(context.destination);
}

/** Lays whooshes over the whips and deep hits under big words. */
async function dress(mix, reel, rounds, clip) {
  const context = new OfflineAudioContext(2, mix.length, mix.sampleRate);
  const noise = hiss(context, WHOOSH);
  for (const [index, { start, enter, caption, said }] of reel.shots.entries()) {
    // The whoosh into a clip begins before it, where only the montage can put it.
    const own = index > 0 || !clip;
    if (own && (enter === "whip" || enter === "flash")) whoosh(context, noise, Math.max(0, start - RISE), enter === "whip" ? 0.34 : 0.22);
    if (caption?.text && ["title", "punch"].includes(caption.style)) hit(context, start + said + 0.06, caption.style === "title" ? 0.5 : 0.75);
  }
  tension(context, noise, reel, rounds);
  const extra = await context.startRendering();
  for (const side of [0, 1]) {
    const [under, over] = [mix.getChannelData(side), extra.getChannelData(side)];
    // Bends what would be too loud instead of cutting it off.
    for (let at = 0; at < under.length; at++) {
      const sum = under[at] + over[at];
      under[at] = Math.abs(sum) < 0.7 ? sum : Math.sign(sum) * (0.7 + 0.28 * Math.tanh((Math.abs(sum) - 0.7) / 0.28));
    }
  }
}

function whoosh(context, noise, start, loud) {
  const source = new AudioBufferSourceNode(context, { buffer: noise });
  const band = new BiquadFilterNode(context, { type: "bandpass", Q: 0.8, frequency: 260 });
  const gain = new GainNode(context, { gain: 0.0001 });
  const pan = new StereoPannerNode(context, { pan: -0.7 });
  band.frequency.setValueAtTime(260, start);
  band.frequency.exponentialRampToValueAtTime(2600, start + RISE);
  band.frequency.exponentialRampToValueAtTime(340, start + WHOOSH);
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(loud, start + RISE);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + WHOOSH);
  pan.pan.setValueAtTime(-0.7, start);
  pan.pan.linearRampToValueAtTime(0.7, start + WHOOSH);
  source.connect(band).connect(gain).connect(pan).connect(context.destination);
  source.start(start);
}

function hit(context, start, loud) {
  const source = new OscillatorNode(context, { frequency: 96 });
  const gain = new GainNode(context, { gain: 0 });
  source.frequency.setValueAtTime(96, start);
  source.frequency.exponentialRampToValueAtTime(36, start + 0.35);
  gain.gain.setValueAtTime(0, start);
  gain.gain.linearRampToValueAtTime(loud, start + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + HIT);
  source.connect(gain).connect(context.destination);
  source.start(start);
  source.stop(start + HIT);
}

/** An AudioBuffer as a WAV file of 16 bits, or of floats if it is mixed further. */
export function wav(buffer, floats = false) {
  const { length, sampleRate, numberOfChannels: count } = buffer;
  const size = floats ? 4 : 2;
  const view = new DataView(new ArrayBuffer(44 + length * count * size));
  const word = (at, text) => [...text].forEach((letter, index) => view.setUint8(at + index, letter.charCodeAt(0)));
  word(0, "RIFF");
  view.setUint32(4, 36 + length * count * size, true);
  word(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, floats ? 3 : 1, true);
  view.setUint16(22, count, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * count * size, true);
  view.setUint16(32, count * size, true);
  view.setUint16(34, size * 8, true);
  word(36, "data");
  view.setUint32(40, length * count * size, true);
  const channels = Array.from({ length: count }, (_, channel) => buffer.getChannelData(channel));
  for (let at = 0, to = 44; at < length; at++) for (const channel of channels) {
    if (floats) view.setFloat32(to, channel[at], true);
    else view.setInt16(to, Math.max(-1, Math.min(1, channel[at])) * 32767, true);
    to += size;
  }
  return view.buffer;
}
