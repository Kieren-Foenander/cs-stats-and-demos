// How a dead body falls. The demo has what pushed it but not how it fell, which
// every player's own game works out. This does so once per death, the same way
// each time: the parts, weights and joints are those of the game's own bodies,
// and it lands on the game's own collision geometry. Everything here is in the
// game's coordinates and inches. The solver is position based, after Müller et
// al., "Detailed Rigid Body Simulation with Extended Position Based Dynamics".

const TICKS = 64;
const STEPS = 10;
const H = 1 / TICKS / STEPS;
const GRAVITY = 800;
/** How much of the push on a surface holds a body back along it. */
const GRIP = 0.7;
/** How fast one part of a body may be knocked away; the rest of a push moves all of it. */
const KNOCK = 260;
/** In radians a second. */
const SPIN = 14;
/** How much a joint resists turning, for each unit of the game's own friction. */
const STIFF = 14;
/** Seconds that a pose no loose body can have gets to become one it can. */
const RELAX = 0.45;
/** Seconds after which it has to come to rest, and by which it has. */
const TIRED = 1.6;
/** Seconds after which nobody hangs by a foot any more. */
const HANG = 0.45;
/** For how many ticks a foot or hand is let through what it hung from. */
const LET = 14;
const LONGEST = 5;
/** For how many ticks nothing may move until it is over. */
const STILL = 12;

const { abs, acos, atan2, hypot, max, min, sqrt } = Math;
const clamp = (value, low, high) => min(high, max(low, value));
const plus = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const minus = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const times = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const size = (a) => hypot(a[0], a[1], a[2]);

/** Quaternions are `[x, y, z, w]`. */
const both = (a, b) => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
const back = (q) => [-q[0], -q[1], -q[2], q[3]];
const whole = (q) => {
  const k = 1 / hypot(q[0], q[1], q[2], q[3]);
  return [q[0] * k, q[1] * k, q[2] * k, q[3] * k];
};
const turn = (q, v) => {
  const t = [2 * (q[1] * v[2] - q[2] * v[1]), 2 * (q[2] * v[0] - q[0] * v[2]), 2 * (q[0] * v[1] - q[1] * v[0])];
  return [v[0] + q[3] * t[0] + q[1] * t[2] - q[2] * t[1], v[1] + q[3] * t[1] + q[2] * t[0] - q[0] * t[2], v[2] + q[3] * t[2] + q[0] * t[1] - q[1] * t[0]];
};

/** One rigid part. `at` is its middle, `far` the ends of the capsule from there. */
class Part {
  constructor({ bone, mass, radius, ends, damping, inertia }, { at, turned }, velocity) {
    const [a, b] = ends, length = size(minus(b, a));
    this.bone = bone;
    this.radius = radius;
    this.damping = damping;
    this.middle = times(plus(a, b), 0.5);
    this.far = [minus(a, this.middle), minus(b, this.middle)];
    this.light = 1 / mass;
    // The bones all lie along x, near enough.
    const along = inertia * mass * 0.4 * radius * radius, across = along + (inertia * mass * length * length) / 12;
    this.ease = [1 / max(along, across * 0.3), 1 / across, 1 / across];
    this.loose = 1 / across;
    this.q = whole(turned);
    this.at = plus(at, turn(this.q, this.middle));
    this.v = [...velocity];
    this.w = [0, 0, 0];
    this.contacts = [];
    this.spots();
  }

  /** How it gives way to a twist. */
  yields(torque) {
    const inside = turn(back(this.q), torque);
    return turn(this.q, [inside[0] * this.ease[0], inside[1] * this.ease[1], inside[2] * this.ease[2]]);
  }

  rotate([x, y, z]) {
    const { q } = this, d = both([x, y, z, 0], q);
    this.q = whole([q[0] + d[0] / 2, q[1] + d[1] / 2, q[2] + d[2] / 2, q[3] + d[3] / 2]);
  }

  /** Moved by `push` at `arm` from its middle. */
  shove(arm, push, k = 1) {
    this.at = plus(this.at, push, this.light * k);
    this.rotate(times(this.yields(cross(arm, push)), k));
  }

  /** The same for its speed. */
  kick(arm, push, k = 1) {
    this.v = plus(this.v, push, this.light * k);
    this.w = plus(this.w, this.yields(cross(arm, push)), k);
  }

  /** How easily it moves along `way` when pushed at `arm`. */
  give(arm, way) {
    const twist = cross(arm, way);
    return this.light + dot(twist, this.yields(twist));
  }

  point(local) {
    return plus(this.at, turn(this.q, local));
  }

  /** The places that touch things: its ends, and its middle when they are far apart. */
  spots() {
    const [a, b] = this.far;
    this.touching = size(minus(a, b)) < this.radius ? [[0, 0, 0]] : size(minus(a, b)) < this.radius * 2.2 ? [a, b] : [a, [0, 0, 0], b];
  }
}

/** The closest place to `p` on a triangle. */
function nearest(p, { a, ab, ac, b, c }) {
  const ap = minus(p, a), d1 = dot(ab, ap), d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return a;
  const bp = minus(p, b), d3 = dot(ab, bp), d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return b;
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return plus(a, ab, d1 / (d1 - d3));
  const cp = minus(p, c), d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return c;
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return plus(a, ac, d2 / (d2 - d6));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) return plus(b, minus(c, b), (d4 - d3) / (d4 - d3 + d5 - d6));
  const k = 1 / (va + vb + vc);
  return plus(plus(a, ab, vb * k), ac, vc * k);
}

/** Whether the way from `from` to `to` goes through a triangle. */
function through(from, to, { a, ab, ac }) {
  const way = minus(to, from), p = cross(way, ac), k = dot(ab, p);
  if (abs(k) < 1e-9) return false;
  const s = minus(from, a), u = dot(s, p) / k;
  if (u < 0 || u > 1) return false;
  const q = cross(s, ab), v = dot(way, q) / k, t = dot(ac, q) / k;
  return v >= 0 && u + v <= 1 && t > 0 && t < 1;
}

/** Where two lines between points come closest, as shares of the way along them. */
function closest(p1, q1, p2, q2) {
  const d1 = minus(q1, p1), d2 = minus(q2, p2), r = minus(p1, p2);
  const a = dot(d1, d1), e = dot(d2, d2), f = dot(d2, r);
  if (a < 1e-6 && e < 1e-6) return [0, 0];
  if (a < 1e-6) return [0, clamp(f / e, 0, 1)];
  const c = dot(d1, r);
  if (e < 1e-6) return [clamp(-c / a, 0, 1), 0];
  const b = dot(d1, d2), k = a * e - b * b;
  const s = k > 1e-6 ? clamp((b * f - c * e) / k, 0, 1) : 0, t = (b * s + f) / e;
  return t < 0 ? [clamp(-c / a, 0, 1), 0] : t > 1 ? [clamp((b - c) / a, 0, 1), 1] : [s, t];
}

/** Two parts held together at a point, that turn only as far as the game lets them. */
class Joint {
  constructor({ a, b, frameA, frameB, swing, twist, friction }, parts) {
    Object.assign(this, { a: parts[a], b: parts[b], swing, twist, friction });
    [this.turnA, this.turnB] = [frameA, frameB].map((frame) => frame.slice(4));
    this.holdB = minus(frameB.slice(0, 3), this.b.middle);
    // Bones in between may have moved a little, so it is held where it is now.
    this.holdA = turn(back(this.a.q), minus(this.b.point(this.holdB), this.a.at));
    const { angle, twisted } = this.bend();
    this.over = [max(0, angle - swing), min(0, twisted - twist[0]), max(0, twisted - twist[1])];
  }

  /** How far it is bent away from straight, and turned around itself. */
  bend() {
    const [qa, qb] = [both(this.a.q, this.turnA), both(this.b.q, this.turnB)];
    const between = both(back(qa), qb), long = hypot(between[2], between[3]);
    // Around z it twists, whatever is left is swing.
    const twist = long < 1e-6 ? [0, 0, 0, 1] : [0, 0, between[2] / long, between[3] / long];
    let swing = both(between, back(twist));
    if (swing[3] < 0) swing = swing.map((value) => -value);
    const side = hypot(swing[0], swing[1]);
    let twisted = 2 * atan2(twist[2], twist[3]);
    if (twisted > Math.PI) twisted -= 2 * Math.PI;
    if (twisted < -Math.PI) twisted += 2 * Math.PI;
    return { angle: 2 * atan2(side, swing[3]), axis: side < 1e-6 ? null : turn(qa, [swing[0] / side, swing[1] / side, 0]), twisted, around: turn(qb, [0, 0, 1]) };
  }

  /** Turns the second part back by `angle` around `axis`, and the first the other way. */
  straighten(axis, angle) {
    const [ga, gb] = [this.a.yields(axis), this.b.yields(axis)], k = angle / (dot(axis, ga) + dot(axis, gb));
    this.a.rotate(times(ga, k));
    this.b.rotate(times(gb, -k));
  }

  solve(slack) {
    const { a, b, swing, twist, over } = this;
    const { angle, axis } = this.bend();
    const most = swing + over[0] * slack;
    if (axis && angle > most) this.straighten(axis, angle - most);
    const { twisted, around } = this.bend(), allowed = clamp(twisted, twist[0] + over[1] * slack, twist[1] + over[2] * slack);
    if (twisted !== allowed) this.straighten(around, twisted - allowed);
    const [ra, rb] = [turn(a.q, this.holdA), turn(b.q, this.holdB)];
    const gap = minus(plus(b.at, rb), plus(a.at, ra)), far = size(gap);
    if (far < 1e-7) return;
    const way = times(gap, 1 / far), push = times(way, far / (a.give(ra, way) + b.give(rb, way)));
    a.shove(ra, push);
    b.shove(rb, push, -1);
  }

  /** Flesh is no ball bearing. */
  rub(share) {
    const { a, b } = this, push = times(minus(b.w, a.w), share / (a.loose + b.loose));
    a.w = plus(a.w, push, a.loose);
    b.w = plus(b.w, push, -b.loose);
  }
}

/** `ground` is packed as the server sends it: whole numbers of two bytes, a quarter inch each, from `around`. */
export function unpack(text, around) {
  const bytes = Uint8Array.from(atob(text), (letter) => letter.charCodeAt(0));
  return Array.from(new Int16Array(bytes.buffer), (value, index) => around[index % 3] + value / 4);
}

const corners = (ground) => {
  const faces = [];
  for (let at = 0; at + 9 <= ground.length; at += 9) {
    const [a, b, c] = [0, 3, 6].map((from) => [ground[at + from], ground[at + from + 1], ground[at + from + 2]]);
    const [ab, ac] = [minus(b, a), minus(c, a)];
    if (size(cross(ab, ac)) < 1e-3) continue;
    faces.push({ a, b, c, ab, ac, low: [0, 1, 2].map((axis) => min(a[axis], b[axis], c[axis])), high: [0, 1, 2].map((axis) => max(a[axis], b[axis], c[axis])) });
  }
  return faces;
};

/**
 * How someone falls who dies in a pose. `body` is what the game says bodies are
 * made of; `bones` has `{at, turned}` for each of its parts. `ground` lists the
 * corners of the triangles around them, `floor` is where their feet were, and
 * `hit` is `{at, push}` with the place that was hit, or none.
 *
 * Ask `lying` where the bones are. Each of the `frames`, a tick apart, has seven
 * numbers for each bone, where it is and how it is turned.
 */
export function fall(body, { bones, velocity = [0, 0, 0], hit = null, ground = [], floor = -Infinity }) {
  const parts = body.parts.map((part, index) => new Part(part, bones[index], velocity));
  const joints = body.joints.map((joint) => new Joint(joint, parts));
  const faces = corners(ground), hip = parts.find(({ bone }) => bone === "pelvis");
  if (hit?.push) strike(parts, hip, hit);
  const bound = new Set(body.joints.map(({ a, b }) => `${min(a, b)} ${max(a, b)}`));
  const pairs = [];
  for (const [i, a] of parts.entries()) {
    for (const [j, b] of parts.entries()) if (j > i && !bound.has(`${i} ${j}`)) pairs.push({ a, b, room: apart(a, b).gap });
  }
  const frames = [pose(parts)];
  let [close, calm] = [faces, 0];
  const next = (tick) => {
    const now = tick / TICKS, tired = max(0, now - TIRED);
    if (tick % REACH === 0) close = around(middle(parts), faces);
    for (const part of parts) part.near = around(part, close);
    // What is stuck behind a wall comes back first, before walls can stop it.
    const low = hip.at[2] + 2, hangs = now > HANG && !tired && !parts.some(({ at, contacts }) => contacts.length && at[2] < low);
    for (const part of parts) {
      if (hangs && part.contacts.length) part.free = tick + LET;
      part.lost = part !== hip && (part.free > tick || part.near.some((face) => through(hip.at, part.at, face)));
    }
    for (let step = 0; step < STEPS; step++) advance(parts, joints, pairs, { slack: max(0, 1 - (now + step * H) / RELAX), floor, tired });
    frames.push(pose(parts));
    const busy = parts.some(({ v, w }) => size(v) > 5 || size(w) > 0.25);
    calm = busy ? 0 : calm + 1;
  };
  return {
    bones: parts.map(({ bone }) => bone),
    frames,
    /** Works it out up to a tick, as far as it moves at all. A tick at a time nobody notices, all at once they would. */
    until(tick) {
      while (frames.length <= tick && frames.length <= LONGEST * TICKS && calm < STILL) next(frames.length - 1);
    },
  };
}
/** A bullet knocks the part it hits, and what is too much for that moves everything. */
function strike(parts, hip, { at, push }) {
  const strength = size(push), all = parts.reduce((sum, { light }) => sum + 1 / light, 0);
  if (!strength) return;
  const way = times(push, 1 / strength);
  const [part] = at ? [...parts].sort((a, b) => reach(a, at) - reach(b, at)) : [hip];
  const own = min(strength / 2, KNOCK / part.light);
  const arm = at ? minus(at, part.at) : [0, 0, 0], length = size(arm), most = part.radius + size(part.far[0]);
  part.kick(times(arm, min(1, most / (length || 1))), way, own);
  part.w = times(part.w, min(1, SPIN / (size(part.w) || 1)));
  for (const each of parts) each.v = plus(each.v, way, (strength - own) / all);
}
const reach = (part, at) => {
  const [a, b] = part.far.map((end) => part.point(end)), way = minus(b, a), share = clamp(dot(minus(at, a), way) / (dot(way, way) || 1), 0, 1);
  return size(minus(at, plus(a, way, share))) - part.radius;
};

/** How many ticks to look only at what a whole body can get to. */
const REACH = 8;
const middle = (parts) => {
  const at = times(parts.reduce((sum, part) => plus(sum, part.at), [0, 0, 0]), 1 / parts.length);
  const wide = max(...parts.map((part) => size(minus(part.at, at)) + size(part.far[0]) + part.radius));
  return { at, wide: wide + (max(...parts.map(({ v }) => size(v))) / TICKS + 2) * REACH };
};

/** The triangles a part can get to within a tick. */
function around({ at, far, radius, v, wide = size(far[0]) + radius + size(v) / TICKS + 2 }, faces) {
  return faces.filter(({ low, high }) => at[0] + wide > low[0] && at[0] - wide < high[0] && at[1] + wide > low[1] && at[1] - wide < high[1] && at[2] + wide > low[2] && at[2] - wide < high[2]);
}

/** How much air there is between two parts, and where. */
function apart(a, b) {
  const [[a0, a1], [b0, b1]] = [a, b].map((part) => part.far.map((end) => part.point(end)));
  const [s, t] = closest(a0, a1, b0, b1);
  const [pa, pb] = [plus(a0, minus(a1, a0), s), plus(b0, minus(b1, b0), t)];
  const way = minus(pb, pa), far = size(way);
  return { pa, pb, way, far, gap: min(0, far - a.radius - b.radius) };
}

function advance(parts, joints, pairs, { slack, floor, tired }) {
  for (const part of parts) {
    part.v[2] -= GRAVITY * H;
    const slow = Math.exp(-(part.damping + tired * 6) * H);
    part.w = times(part.w, slow * min(1, (SPIN * 1.5) / (size(part.w) || 1)));
    if (tired) part.v = times(part.v, Math.exp(-tired * 4 * H));
    [part.wasAt, part.wasQ, part.wasV, part.wasW] = [part.at, part.q, part.v, part.w];
    part.at = plus(part.at, part.v, H);
    part.rotate(times(part.w, H));
    part.contacts = [];
  }
  for (const joint of joints) joint.solve(slack);
  for (const pair of pairs) {
    const { a, b } = pair, { pa, pb, way, far, gap } = apart(a, b);
    // Arms that hold a gun start out inside the chest and may leave in peace.
    pair.room = max(pair.room, gap);
    if (gap >= pair.room || far < 1e-4) continue;
    const n = times(way, 1 / far), [ra, rb] = [minus(pa, a.at), minus(pb, b.at)];
    const push = times(n, (0.5 * (gap - pair.room)) / (a.give(ra, n) + b.give(rb, n)));
    a.shove(ra, push);
    b.shove(rb, push, -1);
  }
  for (const part of parts) land(part, floor);
  for (const part of parts) {
    part.v = times(minus(part.at, part.wasAt), 1 / H);
    let d = both(part.q, back(part.wasQ));
    if (d[3] < 0) d = d.map((value) => -value);
    part.w = [d[0] * 2 / H, d[1] * 2 / H, d[2] * 2 / H];
    settle(part);
  }
  for (const joint of joints) joint.rub(1 - Math.exp(-(joint.friction * STIFF + tired * 10) * H));
}

/** Keeps a part out of the ground and the walls. */
function land(part, floor) {
  for (const spot of part.touching) {
    const push = (n, deep) => {
      const arm = minus(plus(part.point(spot), n, -part.radius), part.at);
      const lift = deep / part.give(arm, n);
      part.shove(arm, n, lift);
      part.contacts.push({ arm: turn(back(part.q), arm), n });
      // What touches does not slide along either, up to a point.
      const now = plus(part.at, arm), before = plus(part.wasAt, turn(part.wasQ, turn(back(part.q), arm)));
      const slid = minus(now, before), along = plus(slid, n, -dot(slid, n)), far = size(along);
      if (far < 1e-6) return;
      const way = times(along, 1 / far), hold = min(far / part.give(arm, way), GRIP * lift);
      part.shove(arm, way, -hold);
    };
    if (!part.lost) {
      for (const face of part.near) {
        const at = part.point(spot), way = minus(at, nearest(at, face)), far = size(way);
        if (far < part.radius && far > 1e-5) push(times(way, 1 / far), part.radius - far);
      }
    }
    const under = floor + part.radius - part.point(spot)[2];
    if (under > 0) push([0, 0, 1], under);
  }
}

/** Being pushed out of the ground is no reason to jump. */
function settle(part) {
  for (const { arm, n } of part.contacts) {
    const at = turn(part.q, arm), speed = dot(plus(part.v, cross(part.w, at)), n);
    const before = max(0, dot(plus(part.wasV, cross(part.wasW, at)), n));
    if (speed > before) part.kick(at, n, (before - speed) / part.give(at, n));
  }
}

const pose = (parts) => {
  const frame = new Float32Array(parts.length * 7);
  for (const [index, part] of parts.entries()) frame.set([...plus(part.at, turn(part.q, part.middle), -1), ...part.q], index * 7);
  return frame;
};

/** How the bones lie `ticks` after a death: `{at, turned}` for each. */
export function lying({ bones, frames, until }, ticks) {
  until(Math.ceil(ticks));
  const last = frames.length - 1, exact = clamp(ticks, 0, last), low = Math.floor(exact), share = exact - low;
  const [a, b] = [frames[low], frames[min(last, low + 1)]];
  return bones.map((bone, index) => {
    const from = index * 7, mix = (slot, sign = 1) => a[from + slot] + (b[from + slot] * sign - a[from + slot]) * share;
    const sign = a[from + 3] * b[from + 3] + a[from + 4] * b[from + 4] + a[from + 5] * b[from + 5] + a[from + 6] * b[from + 6] < 0 ? -1 : 1;
    return { bone, at: [mix(0), mix(1), mix(2)], turned: whole([mix(3, sign), mix(4, sign), mix(5, sign), mix(6, sign)]) };
  });
}
