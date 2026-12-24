// The spectrum of a piece of sound: how much there is of every frequency.

/** A function that turns `size` samples (a power of two) into `size / 2` magnitudes, over and over in the same arrays. */
export function spectrum(size) {
  const window = Float64Array.from({ length: size }, (_, at) => 0.5 - 0.5 * Math.cos((2 * Math.PI * at) / size));
  const [real, imaginary, out] = [new Float64Array(size), new Float64Array(size), new Float32Array(size / 2)];
  const [cosine, sine] = [Math.cos, Math.sin].map((wave) => Float64Array.from({ length: size / 2 }, (_, at) => wave((-2 * Math.PI * at) / size)));
  const order = Uint32Array.from({ length: size }, (_, at) => {
    let turned = 0;
    for (let bit = 1, left = at; bit < size; bit <<= 1, left >>= 1) turned = (turned << 1) | (left & 1);
    return turned;
  });
  return (samples, from) => {
    for (let at = 0; at < size; at++) real[order[at]] = window[at] * (samples[from + at] ?? 0);
    imaginary.fill(0);
    for (let half = 1; half < size; half *= 2) {
      const step = size / (2 * half);
      for (let start = 0; start < size; start += 2 * half) {
        for (let at = 0; at < half; at++) {
          const low = start + at, high = low + half, c = cosine[at * step], s = sine[at * step];
          const r = real[high] * c - imaginary[high] * s, i = real[high] * s + imaginary[high] * c;
          real[high] = real[low] - r;
          imaginary[high] = imaginary[low] - i;
          real[low] += r;
          imaginary[low] += i;
        }
      }
    }
    for (let at = 0; at < out.length; at++) out[at] = Math.sqrt(real[at] ** 2 + imaginary[at] ** 2) / size;
    return out;
  };
}
