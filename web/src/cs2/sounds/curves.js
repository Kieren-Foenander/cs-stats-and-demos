// How loud, how wide and how dull a sound is from somewhere, by the game's own
// numbers. Only arithmetic, so that it can be tested without a browser.

const TINY = 1e-4;
export const OPEN = 20000;
/** How much of a sound walls take at most, and how low they push what is left of it. */
const BLOCKED = { gain: 0.75, cutoff: 0.05 };
/** The distance over which air takes the brightness out of a sound. */
const HAZE = 1500;

/** A curve of the game's: points of `[x, y, slope before, slope after]`, flat beyond its ends. */
export function curveAt(points, x) {
  if (!points?.length) return 1;
  if (x <= points[0][0]) return points[0][1];
  const next = points.findIndex(([at]) => at > x);
  if (next < 0) return points.at(-1)[1];
  const [[x0, y0, , out], [x1, y1, into]] = [points[next - 1], points[next]], width = x1 - x0;
  if (width < TINY) return y1;
  const t = (x - x0) / width, rest = 1 - t;
  const y = y0 * (1 + 2 * t) * rest * rest + out * width * t * rest * rest + y1 * t * t * (3 - 2 * t) - into * width * t * t * rest;
  return Math.min(Math.max(y0, y1), Math.max(Math.min(y0, y1), y));
}

/**
 * A sound of `event` at `at` to an ear at `ear.at` that faces `ear.yaw` and
 * `ear.pitch`: its `gain`, the share of it that is `wide` instead of coming from
 * somewhere, how high it still reaches in Hz (`cutoff`), and the direction it
 * comes `from`: right, up and behind, as sound libraries have it.
 */
export function heardFrom(event, at, ear, walls = 0) {
  const way = at.map((value, axis) => value - ear.at[axis]), distance = Math.hypot(...way);
  const blocked = walls * (event.walls ?? 0);
  return {
    distance, gain: curveAt(event.distance, distance) * (1 - BLOCKED.gain * blocked), wide: event.stereo ? Math.min(1, Math.max(0, curveAt(event.stereo, distance))) : 0,
    cutoff: OPEN * Math.exp((-distance / HAZE) * (event.dulls ?? 0)) * BLOCKED.cutoff ** blocked,
    from: distance < 1 ? [0, 0, -1] : turned(way, ear).map((value) => value / distance),
  };
}

function turned([x, y, z], { yaw, pitch }) {
  const [a, b] = [yaw, pitch].map((degrees) => (degrees * Math.PI) / 180);
  const [across, along] = [x * Math.sin(a) - y * Math.cos(a), x * Math.cos(a) + y * Math.sin(a)];
  return [across, along * Math.sin(b) + z * Math.cos(b), -(along * Math.cos(b) - z * Math.sin(b))];
}

/**
 * How fast sounds run when time does not. Slow motion pulls them down with the
 * picture; when it hurries they only go up a little, or everyone would squeak.
 */
export const paceOf = (speed) => (speed <= 1 ? Math.max(0.2, speed) : Math.min(1.6, Math.sqrt(speed)));
/** Hurried sounds pile up, so each is quieter. */
export const crowdOf = (speed) => (speed <= 1 ? 1 : 1 / Math.sqrt(speed));

/** A number from 0 to 1 that is always the same for the same words, so a round sounds the same every time. */
export function chance(...words) {
  let hash = 2166136261;
  for (const letter of words.join(" ")) hash = Math.imul(hash ^ letter.charCodeAt(0), 16777619);
  hash = Math.imul(hash ^ (hash >>> 15), 0x5bd1e995);
  return ((hash ^ (hash >>> 13)) >>> 0) / 2 ** 32;
}
