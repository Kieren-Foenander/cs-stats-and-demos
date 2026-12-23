// Small vector work on plain arrays, in game units.

export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const length = (a) => Math.hypot(a[0], a[1], a[2]);

export function normalize(a) {
  const far = length(a);
  if (far < 1e-6) return a.fill(0);
  a[0] /= far;
  a[1] /= far;
  a[2] /= far;
  return a;
}

export function cross(a, b, out) {
  const x = a[1] * b[2] - a[2] * b[1], y = a[2] * b[0] - a[0] * b[2], z = a[0] * b[1] - a[1] * b[0];
  out[0] = x;
  out[1] = y;
  out[2] = z;
  return out;
}

/** Turns a vector into the frame of a point's forward, left and up. */
export function turn(v, { forward, left, up }, out) {
  const [x, y, z] = v;
  for (let k = 0; k < 3; k++) out[k] = x * forward[k] + y * left[k] + z * up[k];
  return out;
}

/** Forward, left and up along a direction, the way the engine picks them. */
export function frame(direction) {
  const forward = normalize([...direction]);
  if (!length(forward)) return { forward: [1, 0, 0], left: [0, 1, 0], up: [0, 0, 1] };
  if (Math.abs(forward[0]) < 1e-3 && Math.abs(forward[1]) < 1e-3) {
    return { forward, left: [0, 1, 0], up: [-forward[2], 0, 0] };
  }
  const right = normalize(cross(forward, [0, 0, 1], []));
  const up = normalize(cross(right, forward, []));
  return { forward, left: right.map((part) => -part), up };
}

/** Forward, left and up of pitch, yaw and roll in degrees. */
export function angles([pitch, yaw, roll]) {
  const [sp, cp, sy, cy, sr, cr] = [pitch, yaw, roll].flatMap((a) => [Math.sin(a * Math.PI / 180), Math.cos(a * Math.PI / 180)]);
  return {
    forward: [cp * cy, cp * sy, -sp],
    left: [sr * sp * cy - cr * sy, sr * sp * sy + cr * cy, sr * cp],
    up: [cr * sp * cy + sr * sy, cr * sp * sy - sr * cy, cr * cp],
  };
}

/** Turns `v` around a unit axis, in place. */
export function spin(v, axis, angle) {
  const c = Math.cos(angle), s = Math.sin(angle), along = dot(v, axis) * (1 - c);
  const [x, y, z] = v, side = cross(axis, v, []);
  v[0] = x * c + side[0] * s + axis[0] * along;
  v[1] = y * c + side[1] * s + axis[1] * along;
  v[2] = z * c + side[2] * s + axis[2] * along;
  return v;
}
