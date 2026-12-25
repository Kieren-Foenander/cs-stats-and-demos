// Finds the beat of a piece of music, its bars, and where it breaks loose. Only
// arithmetic on samples, so any file a browser can read will do.
import { spectrum } from "./fft.js";
import { loudnessOver } from "./loudness.js";

/** Everything is worked out at about this many samples a second; higher tones say nothing new about rhythm. */
const RATE = 22050, SIZE = 1024, HOP = 128;
/** Seconds by which an attack shows up before it is in the middle of the window, measured with clicks. */
const LATE = 0.004;
/** Bands of the spectrum, in Hz from low to high, and how many of them are bass. */
const BANDS = 28, LOWEST = 40, HIGHEST = 9000, BASS = 6;
/** Beats a minute that are looked for, and what most music people move to has. */
const SLOWEST = 70, FASTEST = 190, USUAL = 128, SPREAD = 0.7;
/** How much an uneven beat costs against landing on a louder one. */
const TIGHT = 300;
/** Beats this close to a steady grid, in seconds, came from one. */
const STEADY = 0.025;
/** The share of beats that have to be. Where nothing plays, some are off by chance. */
const MOSTLY = 0.75;
const BAR = 4;
/** Decibels it has to get louder by, over so many beats, to count as a drop, and by how many more it says where bars start. */
const JUMP = 3, OVER = 8, CLEARLY = 1.5;

/**
 * `{ bpm, steady, beats, downbeats, onsets: [{ at, strength }], energy, drops }` of
 * one channel of samples. Times are in seconds; `energy` is the loudness of
 * every second in LUFS; `drops` are sorted by time, `best` is the biggest.
 * `steady` says that the whole piece keeps to one tempo.
 */
export function analyse(samples, sampleRate) {
  const { all, bass, tone, fps, late } = novelty(...slower(samples, sampleRate));
  const time = (frame) => Math.max(0, frame / fps + late);
  const bpm = tempo(all, fps), followed = follow(all, (60 * fps) / bpm);
  const grid = steady(followed, all, fps), frames = grid?.frames ?? followed;
  const beats = frames.map(time), jump = beats.length > 2 * OVER ? jumps(samples, sampleRate, beats) : beats.map(() => null);
  const first = barStart(frames, bass, tone, jump), downbeats = beats.filter((_, index) => index % BAR === first);
  const energy = loudnessOver([samples], sampleRate, 1, 1), drops = findDrops(beats, jump, first);
  return { bpm: Math.round((grid?.bpm ?? pace(followed, fps)) * 100) / 100, steady: Boolean(grid), beats, downbeats, onsets: peaks(all, fps).map(({ frame, strength }) => ({ at: time(frame), strength })), energy, drops: drops.map(({ at }) => at), best: drops.toSorted((a, b) => b.jump - a.jump)[0]?.at ?? null };
}

/** Fewer samples a second, each the mean of those it stands for. */
function slower(samples, rate) {
  const each = Math.max(1, Math.round(rate / RATE)), out = new Float32Array(Math.floor(samples.length / each));
  for (let at = 0; at < out.length; at++) {
    let sum = 0;
    for (let index = 0; index < each; index++) sum += samples[at * each + index];
    out[at] = sum / each;
  }
  return [out, rate / each];
}

/** How much is new at every moment: in all of it, in the bass, and in which tones there are. */
function novelty(samples, rate) {
  const measure = spectrum(SIZE), count = Math.max(1, Math.floor(samples.length / HOP));
  const edge = (band) => Math.round(((LOWEST * (HIGHEST / LOWEST) ** (band / BANDS)) * SIZE) / rate);
  const bands = Array.from({ length: BANDS }, (_, band) => [edge(band), Math.max(edge(band) + 1, edge(band + 1))]);
  const [all, bass, tone] = [0, 1, 2].map(() => new Float32Array(count)), levels = Array.from({ length: count }, () => new Float32Array(BANDS));
  for (let frame = 0; frame < count; frame++) {
    const found = measure(samples, frame * HOP - SIZE / 2);
    bands.forEach(([from, to], band) => {
      let sum = 0;
      for (let bin = from; bin < to; bin++) sum += found[bin];
      levels[frame][band] = Math.log1p(1000 * sum);
      // Against a few frames back: an attack takes longer than one.
      const more = levels[frame][band] - Math.max(levels[Math.max(0, frame - 3)][band], levels[Math.max(0, frame - 4)][band]);
      if (more > 0) all[frame] += more;
      if (more > 0 && band < BASS) bass[frame] += more;
    });
  }
  const fps = rate / HOP, half = Math.round(fps * 0.4);
  // A new chord or part: the mean spectrum after is another than before.
  for (let frame = 4 * Math.ceil(half / 4); frame < count - half; frame += 4) {
    for (let band = 0; band < BANDS; band++) {
      let change = 0;
      for (let back = 1; back <= half; back += 8) change += levels[frame + back][band] - levels[frame - back][band];
      tone[frame] += Math.abs(change) / (half / 8);
    }
    for (let next = 1; next < 4; next++) tone[frame + next] = tone[frame];
  }
  return { all: standing(all, fps), bass: standing(bass, fps), tone, fps, late: LATE };
}

/** What stands out from the second around it, on the same scale everywhere. */
function standing(values, fps) {
  const reach = Math.round(fps / 2), sums = new Float64Array(values.length + 1);
  values.forEach((value, index) => (sums[index + 1] = sums[index] + value));
  const out = values.map((value, index) => {
    const [from, to] = [Math.max(0, index - reach), Math.min(values.length, index + reach)];
    return Math.max(0, value - (sums[to] - sums[from]) / (to - from));
  });
  const size = Math.sqrt(out.reduce((sum, value) => sum + value * value, 0) / out.length) || 1;
  return out.map((value) => value / size);
}

/**
 * What repeats with a beat, in beats, and how much that says. Halves matter: three beats for every two of the music
 * repeat almost as well as the right ones, as drum and bass kicks across the beat, but nothing happens between them.
 */
const REPEATS = [[0.5, 0.7], [1, 1], [2, 0.7], [4, 0.7]];
/** How far off a beat may be to still count, as a share of what is measured. */
const LOOSE = 0.004;

/** The tempo at which the whole piece repeats itself best. */
function tempo(novel, fps) {
  const longest = Math.ceil((60 * fps * 4 * (1 + LOOSE)) / SLOWEST) + 3, like = new Float64Array(longest);
  for (let lag = 1; lag < longest; lag++) {
    let sum = 0;
    for (let frame = lag; frame < novel.length; frame++) sum += novel[frame] * novel[frame - lag];
    like[lag] = sum / Math.max(1, novel.length - lag);
  }
  const around = (lag) => {
    const reach = Math.max(1, Math.round(lag * LOOSE)) - 1;
    let most = 0;
    for (let at = Math.floor(lag) - reach; at <= Math.ceil(lag) + reach; at++) most = Math.max(most, like[at] ?? 0);
    return most;
  };
  let best = { score: -1, bpm: USUAL };
  for (let bpm = SLOWEST; bpm < FASTEST; bpm *= 1.002) {
    const beat = (60 * fps) / bpm, prior = Math.exp(-0.5 * (Math.log2(bpm / USUAL) / SPREAD) ** 2);
    const score = prior * REPEATS.reduce((sum, [beats, weight]) => sum + weight * around(beats * beat), 0);
    if (score > best.score) best = { score, bpm };
  }
  return best.bpm;
}

/** The row of beats that lands on the most, about one `beat` apart (Ellis 2007). */
function follow(novel, beat) {
  const count = novel.length, score = new Float64Array(count), before = new Int32Array(count).fill(-1), [near, far] = [Math.round(beat / 2), Math.round(beat * 2)];
  const cost = Float64Array.from({ length: far + 1 }, (_, gap) => (gap ? -TIGHT * Math.log(gap / beat) ** 2 : -Infinity));
  for (let frame = 0; frame < count; frame++) {
    let best = 0;
    for (let gap = near; gap <= far && gap <= frame; gap++) {
      const total = score[frame - gap] + cost[gap];
      if (total > best) [best, before[frame]] = [total, frame - gap];
    }
    score[frame] = novel[frame] + best;
  }
  let at = count - 1;
  for (let frame = Math.max(0, count - far); frame < count; frame++) if (score[frame] > score[at]) at = frame;
  const beats = [];
  for (; at >= 0; at = before[at]) beats.push(at);
  return beats.reverse();
}

const middle = (values) => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];
/** Beats a minute, from the gaps that are about as long as most are. */
function pace(beats, fps) {
  const gaps = beats.slice(1).map((beat, index) => beat - beats[index]), usual = middle(gaps), even = gaps.filter((gap) => Math.abs(gap / usual - 1) < 0.1);
  return even.length ? (60 * fps * even.length) / even.reduce((sum, gap) => sum + gap, 0) : USUAL;
}

/** The even grid behind the beats, if there is one: made music nearly always has it. */
function steady(beats, novel, fps) {
  if (beats.length < 16) return null;
  const guess = middle(beats.slice(1).map((beat, index) => beat - beats[index]));
  // Fine steps around the guess: over a whole song a hundredth of a beat a minute shows.
  const [from, to] = [beats[0], novel.length - 1], land = (frame) => {
    const low = Math.floor(frame), part = frame - low;
    return (novel[low] ?? 0) * (1 - part) + (novel[low + 1] ?? 0) * part;
  };
  let best = { score: -1 };
  const search = (gaps, starts) => {
    for (const gap of gaps) for (const start of starts(gap)) {
      let score = 0;
      for (let frame = start; frame <= to; frame += gap) score += land(frame);
      if (score * gap > best.score) best = { score: score * gap, gap, start };
    }
  };
  const range = (low, high, step) => Array.from({ length: Math.max(1, Math.ceil((high - low) / step)) }, (_, index) => low + index * step);
  const fine = 1 / (beats.length * 1.5);
  search(range(guess - 1.5, guess + 1.5, fine), (gap) => range(from % gap, (from % gap) + gap, 2));
  search(range(best.gap - fine, best.gap + fine, fine / 5), () => range(best.start - 2, best.start + 2, 0.25));
  const { gap, start } = best, off = beats.map((beat) => Math.abs(((beat - start + gap / 2) % gap + gap) % gap - gap / 2));
  const frames = range(start - Math.floor(start / gap) * gap, to, gap);
  // A tempo that wanders, or a part that starts off the grid, is better followed.
  const on = off.filter((value) => value < STEADY * fps).length / off.length;
  if (on < MOSTLY) return null;
  return { frames, bpm: (60 * fps) / gap };
}

/** Which of every four beats a bar starts on: where the bass comes in and the chords change. */
function barStart(beats, bass, tone, jump) {
  const score = new Float64Array(BAR), size = (values) => values.reduce((sum, value) => sum + value, 0) / values.length || 1, [one, two] = [size(bass), size(tone)];
  beats.forEach((beat, index) => {
    const frame = Math.round(beat);
    let hit = 0;
    for (let next = frame - 3; next <= frame + 3; next++) hit = Math.max(hit, bass[next] ?? 0);
    score[index % BAR] += (0.15 * hit) / one + (tone[frame] ?? 0) / two;
  });
  // Next to nothing breaks loose in the middle of a bar.
  const biggest = Array.from({ length: BAR }, (_, start) => Math.max(0, ...jump.filter((_, index) => index % BAR === start)));
  const bar = score.indexOf(Math.max(...score)), drop = biggest.indexOf(Math.max(...biggest));
  return biggest[drop] - biggest[bar] > CLEARLY ? drop : bar;
}

/** Moments at which something starts, the strongest being 1. */
function peaks(novel, fps) {
  const reach = Math.round(0.05 * fps), found = [], most = novel.reduce((high, value) => Math.max(high, value), 1e-9);
  novel.forEach((value, frame) => {
    if (value < 1.2) return;
    for (let near = Math.max(0, frame - reach); near <= frame + reach; near++) if (novel[near] > value || (novel[near] === value && near < frame)) return;
    found.push({ frame, strength: Math.round((1000 * value) / most) / 1000 });
  });
  return found;
}

/** How much louder it is after each beat than before it, in dB, or null where that is no drop. */
function jumps(samples, rate, beats) {
  const step = 0.05, width = 0.25, levels = loudnessOver([samples], rate, width, step), end = samples.length / rate, beat = (beats.at(-1) - beats[0]) / (beats.length - 1);
  const usual = 10 * Math.log10(levels.reduce((sum, level) => sum + 10 ** (level / 10), 0) / levels.length);
  // The mean of decibels, not of power: a few loud hits leading up to it are not the drop yet.
  const mean = (from, to) => {
    const part = levels.slice(Math.max(0, Math.round(from / step)), Math.round(to / step));
    return part.reduce((sum, level) => sum + Math.max(usual - 25, level), 0) / Math.max(1, part.length);
  };
  return beats.map((at) => {
    if (at < OVER * beat || at + OVER * beat > end) return null;
    const after = mean(at, at + OVER * beat), jump = after - mean(at - OVER * beat, at - width);
    // An intro that starts out of nothing is a jump too, but not what anyone waits for.
    return jump > JUMP && after > usual - 4 ? jump + 2 * Math.min(0, after - usual) : null;
  });
}

/** Bars at which it gets a lot louder than it was, and stays so. */
function findDrops(beats, jump, first) {
  const near = 4 * BAR;
  // Next to one that takes the roof off, a small step up is no drop.
  const least = Math.max(0, ...jump.filter((_, index) => index % BAR === first)) / 2;
  return beats.flatMap((at, index) => {
    if (jump[index] === null || jump[index] < least || index % BAR !== first) return [];
    for (let other = Math.max(0, index - near); other <= index + near; other++) if (other % BAR === first && (jump[other] ?? 0) > jump[index]) return [];
    return [{ at, jump: jump[index] }];
  });
}
