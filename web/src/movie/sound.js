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
/** How loud music is brought to before it goes under the shots, in LUFS. */
const UNDER = -17;

/** All of a movie as one AudioBuffer. */
export async function soundtrack(stage, reel, rounds) {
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
    return { round, start: shot.start, seconds: shot.seconds, tickAt: (second) => stage.tickAt(shot, second), viewpoint: shot.seat, listener, gain: 1 };
  });
  const mix = await mixSegments(bank, segments, { sampleRate: RATE });
  await dress(mix, reel);
  return mixdown(mix, reel.music ? await music(reel) : null);
}

/** The music of a movie, which steps back for kills and big words. */
async function music({ music: { start, volume }, seconds, shots }) {
  const reply = await fetch("/api/studio/music");
  if (!reply.ok) throw new Error("The music of this movie could not be read.");
  const piece = await decode(await reply.arrayBuffer(), RATE);
  const loud = loudness([0, 1].map((side) => piece.getChannelData(Math.min(side, piece.numberOfChannels - 1))), RATE);
  const duckAt = shots.flatMap((shot) => [...shot.kills.map(([second]) => shot.start + second), ...(shot.caption?.text && shot.caption.style === "punch" ? [shot.start + 0.06] : [])]);
  return mixMusic({ music: piece, start, seconds, duckAt, gain: volume * 10 ** ((UNDER - loud) / 20), fadeIn: 0.4, fadeOut: 1.6 });
}

/** Someone at a tick, or as they were when they died. */
function stateAt(round, seat, tick) {
  for (let back = 0; back < 640; back++) {
    const state = back ? round.ticks.row(seat, Math.floor(tick) - back) : round.ticks.at(seat, tick);
    if (state?.health > 0) return state;
  }
  throw new Error("Someone whose eyes the movie looks through is not in the Demo then.");
}

/** Lays whooshes over the whips and deep hits under big words. */
async function dress(mix, reel) {
  const context = new OfflineAudioContext(2, mix.length, mix.sampleRate);
  const noise = context.createBuffer(1, WHOOSH * mix.sampleRate, mix.sampleRate);
  const samples = noise.getChannelData(0);
  let seed = 7;
  for (let at = 0; at < samples.length; at++) samples[at] = ((seed = (seed * 48271) % 2147483647) / 1073741823.5) - 1;
  for (const { start, enter, caption } of reel.shots) {
    if (enter === "whip" || enter === "flash") whoosh(context, noise, Math.max(0, start - RISE), enter === "whip" ? 0.34 : 0.22);
    if (caption?.text && caption.style !== "corner") hit(context, start + 0.06, caption.style === "title" ? 0.5 : 0.75);
  }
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

/** An AudioBuffer as a WAV file of 16 bits. */
export function wav(buffer) {
  const { length, sampleRate, numberOfChannels: count } = buffer;
  const view = new DataView(new ArrayBuffer(44 + length * count * 2));
  const word = (at, text) => [...text].forEach((letter, index) => view.setUint8(at + index, letter.charCodeAt(0)));
  word(0, "RIFF");
  view.setUint32(4, 36 + length * count * 2, true);
  word(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, count, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * count * 2, true);
  view.setUint16(32, count * 2, true);
  view.setUint16(34, 16, true);
  word(36, "data");
  view.setUint32(40, length * count * 2, true);
  const channels = Array.from({ length: count }, (_, channel) => buffer.getChannelData(channel));
  for (let at = 0, to = 44; at < length; at++) for (const channel of channels) {
    view.setInt16(to, Math.max(-1, Math.min(1, channel[at])) * 32767, true);
    to += 2;
  }
  return view.buffer;
}
