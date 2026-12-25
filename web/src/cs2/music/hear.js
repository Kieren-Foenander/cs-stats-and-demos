import { analyse } from "./analyse.js";

/** Seconds that are heard as one, so that a single quiet beat is no end. */
const STRETCH = 4;
/** Decibels a song may get quieter than it mostly is before it is over. */
const FADED = 6;
const short = (value) => Math.round(value * 1000) / 1000;

/** The second at which a song gets quiet for good, from how loud each second of it is. */
export function endOf(energy) {
  const mean = (from) => {
    const part = energy.slice(from, from + STRETCH);
    return 10 * Math.log10(part.reduce((sum, level) => sum + 10 ** (level / 10), 0) / part.length);
  };
  const levels = energy.slice(0, Math.max(1, energy.length - STRETCH + 1)).map((_, second) => mean(second));
  const usual = 10 * Math.log10(energy.reduce((sum, level) => sum + 10 ** (level / 10), 0) / energy.length);
  const last = levels.findLastIndex((level) => level > usual - FADED);
  return Math.min(energy.length, last + STRETCH);
}

/** All that movies need to know about a song (`Tune` in library.rs). */
export function hear(samples, rate) {
  const { bpm, beats, drops, best, energy } = analyse(samples, rate);
  return { bpm, beats: beats.map(short), drops: drops.map(short), best: best === null ? null : short(best), until: endOf(energy) };
}
