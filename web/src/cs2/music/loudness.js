// How loud something is to people, the way broadcasters measure it (ITU-R BS.1770).

/** What ears make of it: a little more treble, and less of the lowest bass. */
function weigh(samples, rate) {
  const shelf = highShelf(1681.97, 3.99984, 0.70718, rate), pass = highPass(38.1355, 0.50033, rate);
  return filter(filter(samples, shelf), pass);
}

function highShelf(frequency, gain, q, rate) {
  const k = Math.tan((Math.PI * frequency) / rate), high = 10 ** (gain / 20), band = high ** 0.49966, a0 = 1 + k / q + k * k;
  return [(high + (band * k) / q + k * k) / a0, (2 * (k * k - high)) / a0, (high - (band * k) / q + k * k) / a0, (2 * (k * k - 1)) / a0, (1 - k / q + k * k) / a0];
}

function highPass(frequency, q, rate) {
  const k = Math.tan((Math.PI * frequency) / rate), a0 = 1 + k / q + k * k;
  return [1, -2, 1, (2 * (k * k - 1)) / a0, (1 - k / q + k * k) / a0];
}

function filter(samples, [b0, b1, b2, a1, a2]) {
  const out = new Float32Array(samples.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let at = 0; at < samples.length; at++) {
    const x = samples[at], y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x;
    y2 = y1;
    out[at] = y1 = y;
  }
  return out;
}

/** Loudness in LUFS of every stretch of `seconds`, each starting `step` after the last. */
export function loudnessOver(channels, rate, seconds = 0.4, step = 0.1) {
  const hop = Math.round(step * rate), length = channels[0].length, count = Math.max(1, Math.ceil(length / hop)), power = new Float64Array(count);
  for (const channel of channels) {
    const heard = weigh(channel, rate);
    for (let at = 0; at < length; at++) power[Math.floor(at / hop)] += heard[at] ** 2;
  }
  const span = Math.round(seconds / step);
  return Array.from({ length: Math.max(1, count - span + 1) }, (_, first) => {
    let sum = 0;
    for (let index = first; index < Math.min(count, first + span); index++) sum += power[index];
    return level(sum / (span * hop));
  });
}

const level = (power) => -0.691 + 10 * Math.log10(power + 1e-12);
const mean = (levels) => level(levels.reduce((sum, value) => sum + 10 ** ((value + 0.691) / 10), 0) / levels.length);

/** Loudness of all of it, without counting what is as good as silent. */
export function loudness(channels, rate) {
  const loud = loudnessOver(channels, rate).filter((value) => value > -70);
  if (!loud.length) return -Infinity;
  const floor = mean(loud) - 10;
  return mean(loud.filter((value) => value > floor));
}
