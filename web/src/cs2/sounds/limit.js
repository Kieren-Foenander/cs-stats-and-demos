// Keeps a mix from clipping, and measures how loud it is. Works on plain arrays of samples.

/** Seconds it sees a peak coming, and in which it lets go again. */
const AHEAD = 0.004, RELEASE = 0.12;

export const decibels = (value) => 20 * Math.log10(value);
export const gainOf = (db) => 10 ** (db / 20);

/**
 * Turns everything down just before and after what would go over `ceiling`.
 * Changes `channels` in place and says how far it had to go, in dB.
 */
export function limit(channels, sampleRate, ceiling = gainOf(-1)) {
  const length = channels[0].length, ahead = Math.max(1, Math.round(AHEAD * sampleRate)), release = Math.exp(-1 / (RELEASE * sampleRate));
  const peak = peaks(channels, 0.5 * ceiling), wanted = (at) => (at < length && peak[at] > ceiling ? ceiling / peak[at] : 1);
  // The lowest gain needed within reach, held in a queue that only goes up.
  const queue = new Int32Array(ahead + 2);
  let [head, tail] = [0, 0], gain = 1, lowest = 1, sum = ahead;
  const held = new Float64Array(ahead).fill(1);
  const slot = (index) => index % queue.length;
  for (let at = -ahead; at < length; at++) {
    const next = at + ahead;
    while (tail > head && wanted(queue[slot(tail - 1)]) >= wanted(next)) tail--;
    queue[slot(tail++)] = next;
    if (queue[slot(head)] < at) head++;
    const needed = wanted(queue[slot(head)]);
    gain = Math.min(needed, 1 - (1 - gain) * release);
    // The mean over the time it looks ahead gets there smoothly, and in time.
    const place = (at + ahead) % ahead;
    sum += gain - held[place];
    held[place] = gain;
    if (at < 0) continue;
    const now = Math.min(1, sum / ahead);
    lowest = Math.min(lowest, now);
    if (now < 1) for (const channel of channels) channel[at] *= now;
  }
  for (const channel of channels) for (let at = 0; at < length; at++) channel[at] = Math.max(-ceiling, Math.min(ceiling, channel[at]));
  return decibels(lowest);
}

/** Where the wave goes between samples, at a quarter, half and three quarters: a few weights each. */
const REACH = 8;
const BETWEEN = [0.25, 0.5, 0.75].map((part) => Float64Array.from({ length: 2 * REACH }, (_, index) => {
  const x = index - REACH + 1 - part, angle = Math.PI * x;
  return (Math.sin(angle) / angle) * Math.cos(angle / (2 * REACH)) ** 2;
}));

/** The highest any channel gets at and just after each sample: a speaker also follows the wave in between. */
export function peaks(channels, least = 0) {
  const highest = new Float32Array(channels[0].length);
  for (const channel of channels) {
    for (let at = 0; at < channel.length; at++) {
      let high = Math.max(Math.abs(channel[at]), Math.abs(channel[at + 1] ?? 0));
      if (high > least) {
        for (const weights of BETWEEN) {
          let sum = 0;
          for (let index = 0; index < weights.length; index++) sum += weights[index] * (channel[at + index - REACH + 1] ?? 0);
          high = Math.max(high, Math.abs(sum));
        }
      }
      if (high > highest[at]) highest[at] = high;
    }
  }
  return highest;
}
