// How particles are made: the emitters, and the initializers that set a new particle's first values. After
// ValveResourceFormat's Particles/{Emitters,Initializers} (MIT); only what the game's effects here use, with the
// game's own class names and defaults.
//
// An initializer runs over the new particles from..to of a system.

import { FIELD, isAlpha, isAngle, isScaling, isTurn, isVector, isWhole, range, setter } from "./fields.js";
import { bias, clamp, DEGREES, mapping, mix, number, remap, unit, vector } from "./inputs.js";
import * as noise from "./noise.js";
import { angles, length, normalize, turn } from "./vectors.js";

const { position: POSITION, previous: PREVIOUS, life: LIFE, born: BORN, normal: NORMAL } = FIELD;
const a = [0, 0, 0], b = [0, 0, 0], c = [0, 0, 0], d = [0, 0, 0];
const ONE = [1, 1, 1], ZERO = [0, 0, 0];

/** The control point a transform input stands for, or null for the world itself. */
export function transform(def) {
  if (def?.m_nType === "PT_TYPE_INVALID") return () => null;
  return (s) => s.point(typeof def === "number" ? def : (def?.m_nControlPoint ?? 0));
}

function place(v, point, at, out) {
  if (!point) return Object.assign(out, v);
  turn(v, point, out);
  for (let k = 0; k < 3; k++) out[k] += at[k];
  return out;
}

const put = (array, i, v) => {
  array[3 * i] = v[0];
  array[3 * i + 1] = v[1];
  array[3 * i + 2] = v[2];
};
const add = (array, i, v, scale = 1) => {
  array[3 * i] += v[0] * scale;
  array[3 * i + 1] += v[1] * scale;
  array[3 * i + 2] += v[2] * scale;
};
const get = (array, i, out) => {
  out[0] = array[3 * i];
  out[1] = array[3 * i + 1];
  out[2] = array[3 * i + 2];
  return out;
};

/** Samples between two corners: random, or spread evenly by a low-discrepancy sequence. */
function sampler(def) {
  const even = def.m_randomnessParameters?.m_bDistributeEvenly ?? false, seed = def.m_randomnessParameters?.m_nSeed ?? -1;
  const inverse = (n, base) => {
    let result = 0;
    for (let f = 1 / base; n > 0; n = Math.floor(n / base), f /= base) result += f * (n % base);
    return result;
  };
  return (s, i, low, high, out) => {
    const start = (seed < 0 ? seed + s.random.seed : seed) + s.made + i - s.spawned;
    for (let k = 0; k < 3; k++) out[k] = mix(low[k], high[k], even ? inverse(start, [2, 3, 5][k]) : s.random.twice());
    return out;
  };
}

function mapNoise(value, def, low, high) {
  let v = def.m_bAbsVal ? Math.abs(value) : value;
  if (def.m_bAbsValInv) v = 1 - v;
  const scale = def.m_bAbsVal ? 1 : 0.5;
  return low + (1 - scale) * (high - low) + scale * (high - low) * v;
}

// ---- Emitters: called every step with a function that makes a particle born at a time. ----

function snapshotCount(def, s) {
  const point = def.m_nSnapshotControlPoint ?? -1;
  return point < 0 ? null : (s.snapshot(point)?.count ?? 0);
}

export const EMITTERS = {
  C_OP_ContinuousEmitter(def) {
    const duration = number(def.m_flEmissionDuration), start = number(def.m_flStartTime), rate = number(def.m_flEmitRate, 100);
    const perParent = def.m_flScalePerParentParticle ?? 0;
    let owed = 0, made = 0;
    return (s, strength, make) => {
      const begin = start(s, -1), lasts = duration(s, -1);
      if (begin > s.age || !s.emitting || (lasts && s.age - s.step > begin + lasts)) return;
      // A rate over the system's age counts from the start of emission.
      let pace = Math.max(0, strength * (rate.mapped ? rate.mapped(s.age - begin) : rate(s, -1)));
      if (perParent > 0) pace *= (s.parent?.count ?? 1) * perParent;
      pace *= snapshotCount(def, s) ?? 1;
      if (pace <= 0) return;
      let from = s.age - s.step, to = s.age;
      if (lasts) [from, to] = [Math.max(from, begin), Math.min(to, begin + lasts)];
      const span = Math.min(to - from, s.step);
      owed += Math.max(0, pace * span);
      const count = Math.max(0, Math.floor(owed + 0.001) - made);
      made += count;
      const free = Math.min(count, s.free);
      for (let i = 1; i <= free; i++) make(Math.min(from + (span / free) * i, to));
    };
  },

  C_OP_InstantaneousEmitter(def) {
    const count = number(def.m_nParticlesToEmit, 100), start = number(def.m_flStartTime);
    const perParent = number(def.m_flParentParticleScale, -1), perKill = def.m_flInitFromKilledParentParticles ?? 0;
    const most = def.m_nMaxEmittedPerFrame ?? -1;
    let left = 0, begin = -1, known = false;
    const emitter = (s, strength, make, killed = 0) => {
      if (!s.emitting) return;
      if (perKill > 0) {
        left = Math.trunc(killed * Math.trunc(count(s, -1)) * perKill);
        begin = s.age;
      } else {
        begin = start(s, -1);
        if (begin > s.age) return;
        if (!known) {
          const scale = s.parent ? perParent(s, -1) : -1;
          left = snapshotCount(def, s) ??
            Math.max(0, Math.trunc((scale === -1 ? 1 : s.parent.count * scale) * count(s, -1)));
          known = true;
        }
      }
      if (left <= 0) return;
      const claimed = most >= 0 ? Math.min(most, left) : left;
      left -= claimed;
      const free = Math.min(s.free, Math.trunc(claimed * strength));
      for (let i = 0; i < free; i++) make(begin);
    };
    emitter.onKilled = perKill > 0;
    return emitter;
  },

  C_OP_MaintainEmitter(def) {
    const wanted = number(def.m_nParticlesToMaintain, 100), scale = number(def.m_flScale, 1);
    const lasts = number(def.m_flEmissionDuration), begin = def.m_flStartTime ?? 0, rate = def.m_flEmissionRate ?? -1;
    let owed = 0;
    return (s, strength, make) => {
      if (!s.emitting || begin > s.age) return;
      const target = Math.trunc((snapshotCount(def, s) ?? Math.trunc(wanted(s, -1))) * scale(s, -1));
      const duration = lasts(s, -1);
      if (s.count >= target || (duration && s.age - s.step > duration + begin)) return;
      let count = target - s.count;
      if (rate > 0) {
        const budget = clamp(rate * s.step, 0, count) + owed;
        count = Math.trunc(budget);
        owed = budget - count;
      }
      count = Math.min(count, s.free);
      const from = Math.max(s.age - s.step, begin);
      const gap = !def.m_bEmitInstantaneously || rate > 0 ? (s.age - from) / Math.max(1, count) : 0;
      for (let i = 0; i < count; i++) make(Math.min(from + gap * i, s.age));
    };
  },
};

// ---- Initializers ----

/** Copies a snapshot's rows into new particles, one after the other or at random. */
function fromSnapshot(def) {
  const write = def.m_nAttributeToWrite ?? POSITION, read = def.m_nAttributeToRead ?? write;
  const point = def.m_nControlPointNumber ?? 0, local = def.m_nLocalSpaceCP ?? 0;
  const increment = number(def.m_nSnapShotIncrement, 1), manual = number(def.m_nManualSnapshotIndex, -1);
  let cursor = 0, drawn = 0;
  return (s, from, to) => {
    const snapshot = s.snapshot(point), column = snapshot?.columns[read];
    if (!column || !snapshot.count) return;
    const rows = snapshot.count, wide = isVector(write);
    if (wide !== isVector(read)) return;
    const by = Math.max(1, Math.trunc(increment(s, -1))), step = wide ? 2 * by - 1 : by;
    const frame = local < 0 ? null : s.point(local);
    cursor = Math.min(cursor, rows - 1);
    for (let i = from; i < to; i++) {
      let row;
      if (manual.literal !== -1) row = Math.max(0, Math.trunc(manual(s, i))) % rows;
      else if (def.m_bRandom) {
        const seed = def.m_nRandomSeed ?? 0;
        row = Math.trunc(rows * (seed ? s.random.at(seed + drawn++) : s.random.next()));
      } else {
        row = def.m_bReverse ? rows - cursor - 1 : cursor;
        cursor = (cursor + step) % rows;
      }
      if (!wide) {
        s.scalar(write)[i] = column[row];
        continue;
      }
      get(column, row, a);
      if (write === POSITION) {
        place(a, frame, frame?.position, b);
        put(s.vector(POSITION), i, b);
        put(s.vector(PREVIOUS), i, b);
      } else if (write === PREVIOUS) {
        if (frame) turn(a, frame, a);
        get(s.vector(POSITION), i, b);
        for (let k = 0; k < 3; k++) b[k] -= a[k] * s.stepBefore;
        put(s.vector(PREVIOUS), i, b);
      } else {
        if (write === NORMAL && frame) turn(a, frame, a);
        put(s.vector(write), i, a);
      }
    }
  };
}

/** Stretches particles away from or towards a control point along its own axes. */
function warp(s, i, point, by, before) {
  const at = point.at(s, s.scalar(BORN)[i]);
  for (const [field, scale] of [[POSITION, 1], [PREVIOUS, before]]) {
    get(s.vector(field), i, a);
    for (let k = 0; k < 3; k++) a[k] -= at[k];
    b[0] = (a[0] * point.forward[0] + a[1] * point.forward[1] + a[2] * point.forward[2]) * by[0] * scale;
    b[1] = (a[0] * point.left[0] + a[1] * point.left[1] + a[2] * point.left[2]) * by[1] * scale;
    b[2] = (a[0] * point.up[0] + a[1] * point.up[1] + a[2] * point.up[2]) * by[2] * scale;
    put(s.vector(field), i, place(b, point, at, a));
  }
}

const color = (value, fallback) => (value ? value.slice(0, 3).map((part) => (part ?? 0) / 255) : fallback);

/** How an initializer blends its light tint in; only the modes the effects use. */
const TINTS = {
  PARTICLEBLEND_DEFAULT: (x, y) => y,
  PARTICLEBLEND_OVERLAY: (x, y) => (x < 0.5 ? 2 * x * y : 1 - 2 * (1 - x) * (1 - y)),
  PARTICLEBLEND_DARKEN: (x, y) => Math.min(x, y),
  PARTICLEBLEND_LIGHTEN: (x, y) => Math.max(x, y),
  PARTICLEBLEND_MULTIPLY: (x, y) => x * y,
};
const TINT_NAMES = Object.keys(TINTS);

/** `expression` of two numbers, as the engine names them. */
export function expression(name = "SCALAR_EXPRESSION_ADD") {
  return {
    ADD: (x, y) => x + y,
    SUBTRACT: (x, y) => x - y,
    MUL: (x, y) => x * y,
    DIVIDE: (x, y) => (y === 0 ? 0 : x / y),
    INPUT_1: (x) => x,
    MIN: Math.min,
    MAX: Math.max,
    MOD: (x, y) => (y === 0 ? x : x % y),
    EQUAL: (x, y) => +(x === y),
    GT: (x, y) => +(x > y),
    LT: (x, y) => +(x < y),
  }[name.replace("SCALAR_EXPRESSION_", "")];
}

export const INITIALIZERS = {
  C_INIT_InitFromCPSnapshot: fromSnapshot,

  C_INIT_AgeNoise(def) {
    const scale = def.m_flNoiseScale ?? 1, far = def.m_flNoiseScaleLoc ?? 1, offset = def.m_vecOffsetLoc ?? ZERO;
    return (s, from, to) => {
      const at = s.vector(POSITION), born = s.scalar(BORN), life = s.scalar(LIFE);
      for (let i = from; i < to; i++) {
        const time = (born[i] + (def.m_flOffset ?? 0)) * scale;
        const sample = noise.value(
          (at[3 * i] + offset[0]) * far + time,
          (at[3 * i + 1] + offset[1]) * far + time,
          (at[3 * i + 2] + offset[2]) * far + time,
        );
        born[i] -= unit(mapNoise(sample, def, def.m_flAgeMin ?? 0, def.m_flAgeMax ?? 1)) * life[i];
      }
    };
  },

  C_INIT_CreateWithinBox(def) {
    const low = vector(def.m_vecMin), high = vector(def.m_vecMax), sample = sampler(def);
    return (s, from, to) => {
      const point = s.point(def.m_nControlPointNumber ?? 0), born = s.scalar(BORN);
      for (let i = from; i < to; i++) {
        sample(s, i, low(s, i, a), high(s, i, b), c);
        const at = point.at(s, born[i]);
        if (def.m_bLocalSpace) turn(c, point, c);
        for (let k = 0; k < 3; k++) c[k] += at[k];
        put(s.vector(POSITION), i, c);
        put(s.vector(PREVIOUS), i, c);
      }
    };
  },

  C_INIT_CreateWithinSphereTransform(def) {
    const from_ = transform(def.m_TransformInput);
    const near = number(def.m_fRadiusMin), far = number(def.m_fRadiusMax);
    const slow = number(def.m_fSpeedMin), fast = number(def.m_fSpeedMax), power = def.m_fSpeedRandExp ?? 1;
    const low = vector(def.m_LocalCoordinateSystemSpeedMin), high = vector(def.m_LocalCoordinateSystemSpeedMax);
    const stretch = vector(def.m_vecDistanceBias, ONE), folded = def.m_vecDistanceBiasAbs ?? ZERO;
    return (s, from, to) => {
      const point = from_(s), born = s.scalar(BORN);
      for (let i = from; i < to; i++) {
        const reach = s.random.ball(a);
        for (let k = 0; k < 3; k++) if (folded[k]) a[k] = Math.abs(a[k]);
        stretch(s, i, b);
        const plain = b[0] === 1 && b[1] === 1 && b[2] === 1 && !folded.some(Boolean);
        for (let k = 0; k < 3; k++) a[k] *= b[k];
        normalize(a);
        if (def.m_bLocalCoords && !plain && point) turn(a, point, a);
        const at = point ? point.at(s, born[i]) : ZERO, distance = mix(near(s, i), far(s, i), reach);
        for (let k = 0; k < 3; k++) b[k] = at[k] + a[k] * distance;
        put(s.vector(POSITION), i, b);
        const speed = mix(slow(s, i), fast(s, i), Math.pow(s.random.next(), power));
        low(s, i, c);
        high(s, i, d);
        for (let k = 0; k < 3; k++) c[k] = mix(c[k], d[k], s.random.next());
        if (point) turn(c, point, c);
        for (let k = 0; k < 3; k++) b[k] -= (a[k] * speed + c[k]) * s.stepBefore;
        put(s.vector(PREVIOUS), i, b);
      }
    };
  },

  C_INIT_CreateSequentialPathV2(def) {
    const jitter = number(def.m_fMaxDistance), assign = number(def.m_flNumToAssign, 100);
    const path = def.m_PathParams ?? {};
    let t = 0;
    return (s, from, to) => {
      const count = assign(s, -1), step = count > 1 ? 1 / (count - 1) : 0;
      const start = s.point(path.m_nStartControlPointNumber ?? 0), end = s.point(path.m_nEndControlPointNumber ?? 0);
      const born = s.scalar(BORN), middle = path.m_flMidPoint ?? 0.5;
      for (let i = from; i < to; i++) {
        const p = start.at(s, born[i], a), q = end.at(s, born[i], b), spread = jitter(s, i);
        for (let k = 0; k < 3; k++) {
          const bend = mix(p[k], q[k], middle);
          c[k] = mix(mix(p[k], bend, t), mix(bend, q[k], t), t) + mix(-spread, spread, s.random.next());
        }
        put(s.vector(POSITION), i, c);
        put(s.vector(PREVIOUS), i, c);
        t += step;
        if (Math.abs(t - 1) < 1e-5) t = 1;
        if (t > 1) t = 0;
      }
    };
  },

  C_INIT_CreationNoise(def) {
    const field = def.m_nFieldOutput ?? FIELD.radius, angle = isTurn(field) ? DEGREES : 1;
    const low = (def.m_flOutputMin ?? 0) * angle, high = (def.m_flOutputMax ?? 1) * angle;
    const far = def.m_flNoiseScaleLoc ?? 0.001, offset = def.m_vecOffsetLoc ?? ZERO;
    return (s, from, to) => {
      const at = s.vector(POSITION), out = s.scalar(field);
      const time = (s.scalar(BORN)[from] + (def.m_flOffset ?? 0)) * (def.m_flNoiseScale ?? 0.1)
        + s.worldTime * 1000 * (def.m_flWorldTimeScale ?? 0);
      for (let i = from; i < to; i++) {
        const value = mapNoise(noise.value(
          (at[3 * i] + offset[0]) * far + time,
          (at[3 * i + 1] + offset[1]) * far + time,
          (at[3 * i + 2] + offset[2]) * far + time,
        ), def, low, high);
        out[i] = isAlpha(field) ? unit(value) : value;
      }
    };
  },

  C_INIT_DistanceToCPInit(def) {
    const field = def.m_nFieldOutput ?? FIELD.radius, set = setter(def.m_nSetMethod), bend = def.m_flRemapBias ?? 0.5;
    const near = number(def.m_flInputMin), far = number(def.m_flInputMax, 128);
    const low = number(def.m_flOutputMin), high = number(def.m_flOutputMax, 1), scale = def.m_vecDistanceScale ?? ONE;
    return (s, from, to) => {
      const { position } = s.point(def.m_nStartCP ?? 0), at = s.vector(POSITION), out = s.scalar(field);
      for (let i = from; i < to; i++) {
        for (let k = 0; k < 3; k++) a[k] = (position[k] - at[3 * i + k]) * scale[k];
        const distance = length(a), first = near(s, i), last = far(s, i);
        if (def.m_bActiveRange && (distance < first || distance > last)) continue;
        let value = remap(distance, first, last, low(s, i), high(s, i));
        if (bend !== 0.5) value = bias(unit(value), bend);
        out[i] = set(value, out[i], out[i], s.step);
      }
    };
  },

  C_INIT_GlobalScale(def) {
    const by = def.m_nScaleControlPointNumber ?? -1;
    const moves = def.m_bScalePosition ?? true, speeds = def.m_bScaleVelocity ?? true;
    return (s, from, to) => {
      const scale = (def.m_flScale ?? 1) * (by >= 0 ? s.point(by).position[0] || 1 : 1);
      if (scale === 1) return;
      const origin = s.point(def.m_nControlPointNumber ?? 0).position;
      const now = s.vector(POSITION), old = s.vector(PREVIOUS), radius = s.scalar(FIELD.radius);
      for (let i = from; i < to; i++) {
        if (def.m_bScaleRadius ?? true) radius[i] *= scale;
        for (let k = 0, j = 3 * i; k < 3; k++, j++) {
          const speed = (now[j] - old[j]) * (speeds ? scale : 1);
          if (moves) now[j] = mix(origin[k], now[j], scale);
          old[j] = now[j] - speed;
        }
      }
    };
  },

  C_INIT_InheritFromParentParticles(def) {
    const field = def.m_nFieldOutput ?? FIELD.radius, scale = def.m_flScale ?? 1, seed = def.m_nRandomSeed ?? 0;
    let next = 0, drawn = 0;
    return (s, from, to) => {
      const { parent } = s;
      if (!parent?.count) return;
      const out = isVector(field) ? s.vector(field) : s.scalar(field);
      const source = isVector(field) ? parent.vector(field) : parent.scalar(field);
      for (let i = from; i < to; i++) {
        if (def.m_bRandomDistribution) {
          next = Math.trunc(parent.count * (seed ? s.random.at(seed + drawn++) : s.random.next()));
        } else if (next > parent.count - 1) next = 0;
        if (isVector(field)) for (let k = 0; k < 3; k++) out[3 * i + k] = source[3 * next + k] * scale;
        else out[i] = isWhole(field) ? source[next] : source[next] * scale;
        s.scalar(FIELD.parentIndex)[i] = next;
        s.scalar(FIELD.parentId)[i] = parent.scalar(FIELD.id)[next];
        next += def.m_nIncrement ?? 1;
      }
    };
  },

  C_INIT_InheritVelocity(def) {
    return (s, from, to) => {
      if (s.step <= 0) return;
      const point = s.point(def.m_nControlPointNumber ?? 0);
      for (let k = 0; k < 3; k++) a[k] = (point.position[k] - point.before[k]) * s.stepBefore / s.step;
      // A jump that far is a teleport, not a movement.
      if (length(a) >= 100) return;
      for (let i = from; i < to; i++) add(s.vector(PREVIOUS), i, a, -(def.m_flVelocityScale ?? 1));
    };
  },

  C_INIT_InitFloat(def) {
    const field = def.m_nOutputField ?? FIELD.radius, set = setter(def.m_nSetMethod);
    const value = number(def.m_InputValue), strength = number(def.m_InputStrength, 1);
    const angle = isAngle(field) && !isScaling(def.m_nSetMethod) ? DEGREES : 1;
    return (s, from, to) => {
      const out = s.scalar(field);
      for (let i = from; i < to; i++) {
        const result = mix(out[i], set(value(s, i) * angle, out[i], out[i], s.step), strength(s, i));
        out[i] = isWhole(field) ? Math.trunc(result) : result;
      }
    };
  },

  C_INIT_InitFloatCollection(def) {
    const value = number(def.m_InputValue), field = def.m_nOutputField ?? FIELD.radius;
    return (s, from, to) => s.scalar(field).fill(value(s, -1), from, to);
  },

  C_INIT_InitVec(def) {
    const field = def.m_nOutputField ?? FIELD.color, value = vector(def.m_InputValue), set = setter(def.m_nSetMethod);
    return (s, from, to) => {
      const out = s.vector(field);
      for (let i = from; i < to; i++) {
        value(s, i, a);
        get(out, i, b);
        for (let k = 0; k < 3; k++) a[k] = set(a[k], b[k], b[k], s.step);
        if (def.m_bNormalizedOutput) normalize(a);
        put(out, i, a);
        if (def.m_bWritePreviousPosition && field === POSITION) put(s.vector(PREVIOUS), i, a);
      }
    };
  },

  C_INIT_InitFromParentKilled(def) {
    const field = def.m_nAttributeToCopy ?? -1;
    return (s, from, to) => {
      if (field < 0 || !s.killed?.length) return;
      const source = isVector(field) ? s.parent.vector(field) : s.parent.scalar(field);
      for (let i = from; i < to; i++) {
        const row = s.killed[(i - from) % s.killed.length];
        if (isVector(field)) put(s.vector(field), i, get(source, row, a));
        else s.scalar(field)[i] = source[row];
      }
    };
  },

  C_INIT_InitialRepulsionVelocity(def) {
    const low = def.m_vecOutputMin ?? ZERO, high = def.m_vecOutputMax ?? ONE;
    const reach = def.m_flTraceLength ?? 64, by = def.m_nControlPointNumber ?? 0;
    return (s, from, to) => {
      const origin = s.point(by).position;
      if (def.m_bInherit) {
        const much = s.point(by + 1).position[0];
        for (let k = 0; k < 3; k++) a[k] = mix(low[k], high[k], much) * origin[k];
      } else {
        a.fill(0);
        let blocked = 0;
        for (let side = 0; side < 6; side++) {
          b.fill(0);
          b[side >> 1] = side & 1 ? -1 : 1;
          for (let k = 0; k < 3; k++) c[k] = origin[k] + b[k] * reach;
          const near = 1 - (s.trace(origin, c)?.fraction ?? 1);
          for (let k = 0; k < 3; k++) a[k] -= b[k] * near;
          blocked += near;
        }
        if (!length(a)) [a[2], blocked] = [1, 0];
        normalize(a);
        const child = def.m_nChildCP ?? -1;
        if (child >= 0) {
          for (const other of s.children) {
            if (other.group !== (def.m_nChildGroupID ?? 0)) continue;
            other.point(child).move(a.map((part) => part * blocked));
            other.point(child + 1).move([blocked, 0, 0]);
          }
        }
        for (let k = 0; k < 3; k++) a[k] *= mix(low[k], high[k], blocked) * blocked;
      }
      for (let i = from; i < to; i++) {
        add(s.vector(POSITION), i, a);
        if (def.m_bTranslate) add(s.vector(PREVIOUS), i, a);
      }
    };
  },

  C_INIT_InitialVelocityNoise(def) {
    const low = vector(def.m_vecOutputMin), high = vector(def.m_vecOutputMax, ONE);
    const pace = number(def.m_flNoiseScale, 1), far = number(def.m_flNoiseScaleLoc, 0.01);
    const offset = number(def.m_flOffset), shift = vector(def.m_vecOffsetLoc);
    const from_ = def.m_TransformInput ? transform(def.m_TransformInput) : () => null;
    const folded = def.m_vecAbsVal ?? ZERO, flipped = def.m_vecAbsValInv ?? ZERO;
    const apart = [[0, 0, 0], [100000.5, 300000.25, 9000001], [110000.25, 310000.75, 9100000]];
    return (s, from, to) => {
      const point = from_(s), at = s.vector(POSITION), born = s.scalar(BORN);
      for (let i = from; i < to; i++) {
        shift(s, i, a);
        const time = (born[i] + offset(s, i)) * pace(s, i), scale = far(s, i);
        for (let k = 0; k < 3; k++) a[k] = (at[3 * i + k] + a[k]) * scale + time;
        low(s, i, b);
        high(s, i, c);
        for (let k = 0; k < 3; k++) {
          const [x, y, z] = apart[k];
          let value = noise.value(a[0] + x, a[1] + y, a[2] + z);
          if (folded[k]) value = Math.abs(value);
          if (flipped[k]) value = 1 - value;
          const scaled = folded[k] ? 1 : 0.5, span = c[k] - b[k];
          d[k] = value * span * scaled + b[k] + span * (1 - scaled);
        }
        if (point) turn(d, point, d);
        add(s.vector(PREVIOUS), i, d, def.m_bIgnoreDt ? -1 : -s.stepBefore);
      }
    };
  },

  C_INIT_MoveBetweenPoints(def) {
    const slow = number(def.m_flSpeedMin, 1), fast = number(def.m_flSpeedMax, 1), spread = number(def.m_flEndSpread);
    const begin = number(def.m_flStartOffset), finish = number(def.m_flEndOffset);
    return (s, from, to) => {
      const point = s.point(def.m_nEndControlPointNumber ?? 1), born = s.scalar(BORN);
      for (let i = from; i < to; i++) {
        get(s.vector(POSITION), i, a);
        point.at(s, born[i], b);
        const wide = spread(s, i);
        if (wide > 0) {
          s.random.ball(c);
          for (let k = 0; k < 3; k++) b[k] += c[k] * wide;
        }
        for (let k = 0; k < 3; k++) c[k] = b[k] - a[k];
        const full = length(c);
        normalize(c);
        const skip = begin(s, i), distance = Math.max(0, full + finish(s, i) - skip);
        for (let k = 0; k < 3; k++) a[k] += c[k] * skip;
        put(s.vector(POSITION), i, a);
        const speed = mix(slow(s, i), fast(s, i), s.random.next());
        s.scalar(LIFE)[i] = distance / Math.max(speed, 1e-6) + (def.m_bTrailBias ? s.scalar(FIELD.trail)[i] : 0);
        for (let k = 0; k < 3; k++) a[k] -= c[k] * speed * s.stepBefore;
        put(s.vector(PREVIOUS), i, a);
      }
    };
  },

  C_INIT_NormalOffset(def) {
    const low = def.m_OffsetMin ?? ZERO, high = def.m_OffsetMax ?? ZERO;
    return (s, from, to) => {
      for (let i = from; i < to; i++) {
        for (let k = 0; k < 3; k++) a[k] = mix(low[k], high[k], s.random.twice());
        if (def.m_bLocalCoords) turn(a, s.point(def.m_nControlPointNumber ?? 0), a);
        get(s.vector(NORMAL), i, b);
        for (let k = 0; k < 3; k++) a[k] += b[k];
        put(s.vector(NORMAL), i, def.m_bNormalize ? normalize(a) : a);
      }
    };
  },

  C_INIT_Orient2DRelToCP(def) {
    const field = def.m_nFieldOutput ?? FIELD.roll, more = (def.m_flRotOffset ?? 0) * DEGREES;
    return (s, from, to) => {
      const { position } = s.point(def.m_nCP ?? 0), at = s.vector(POSITION), out = s.scalar(field);
      for (let i = from; i < to; i++) {
        const x = at[3 * i] - position[0], y = at[3 * i + 1] - position[1];
        if (x || y) out[i] = Math.atan2(y, x) + Math.PI + more;
      }
    };
  },

  C_INIT_PositionOffset(def) {
    const low = vector(def.m_OffsetMin), high = vector(def.m_OffsetMax), sample = sampler(def);
    const from_ = transform(def.m_TransformInput);
    return (s, from, to) => {
      const point = def.m_bLocalCoords ? from_(s) : null;
      for (let i = from; i < to; i++) {
        sample(s, i, low(s, i, a), high(s, i, b), c);
        if (point) turn(c, point, c);
        const scale = def.m_bProportional ? s.scalar(FIELD.radius)[i] : 1;
        add(s.vector(POSITION), i, c, scale);
        add(s.vector(PREVIOUS), i, c, scale);
      }
    };
  },

  C_INIT_PositionPlaceOnGround(def) {
    const offset = number(def.m_flOffset), reach = number(def.m_flMaxTraceLength, 128);
    const along = vector(def.m_vecTraceDir, [0, 0, -1]), by = def.m_flOffsetByRadiusFactor ?? 0;
    const missed = def.m_nTraceMissBehavior ?? "PARTICLE_TRACE_MISS_BEHAVIOR_TRACE_END";
    return (s, from, to) => {
      for (let i = from; i < to; i++) {
        normalize(along(s, i, a));
        const far = reach(s, i);
        get(s.vector(POSITION), i, b);
        for (let k = 0; k < 3; k++) {
          b[k] -= a[k] * 0.1;
          c[k] = b[k] + a[k] * far;
        }
        const hit = s.trace(b, c);
        if (!hit && missed.endsWith("_NONE")) continue;
        if (!hit && missed.endsWith("_KILL")) {
          s.scalar(LIFE)[i] = -1;
          continue;
        }
        const lift = offset(s, i) + (def.m_bOffsetonColOnly && !hit ? 0 : by * s.scalar(FIELD.radius)[i]);
        const move = far * (hit?.fraction ?? 1) - 0.1 - lift;
        if (!def.m_bSetPXYZOnly) add(s.vector(POSITION), i, a, move);
        add(s.vector(PREVIOUS), i, a, move);
        if (def.m_bSetNormal && hit) put(s.vector(def.m_nGroundNormalAttribute ?? NORMAL), i, hit.normal);
      }
    };
  },

  C_INIT_PositionWarp(def) {
    let low = vector(def.m_vecWarpMin, ONE), high = vector(def.m_vecWarpMax, ONE);
    if (def.m_bInvertWarp) [low, high] = [high, low];
    const lasts = def.m_flWarpTime ?? 0, start = def.m_flWarpStartTime ?? 0, scaled = def.m_nScaleControlPointNumber ?? -1;
    const first = [0, 0, 0], last = [0, 0, 0], by = [0, 0, 0];
    return (s, from, to) => {
      low(s, -1, first);
      high(s, -1, last);
      if (scaled >= 0) for (let k = 0; k < 3; k++) [first[k], last[k]] = [first, last].map((v) => v[k] * s.point(scaled).position[k]);
      const point = s.point(def.m_nControlPointNumber ?? 0);
      for (let i = from; i < to; i++) {
        const t = lasts ? unit((s.scalar(BORN)[i] - start) / lasts) : 0;
        for (let k = 0; k < 3; k++) by[k] = mix(first[k], last[k], lasts ? t : s.random.twice());
        warp(s, i, point, by, def.m_flPrevPosScale ?? 1);
      }
    };
  },

  C_INIT_PositionWarpScalar(def) {
    const low = def.m_vecWarpMin ?? ONE, high = def.m_vecWarpMax ?? ONE, value = number(def.m_InputValue);
    const by = [0, 0, 0];
    return (s, from, to) => {
      for (let i = from; i < to; i++) {
        const t = value(s, i);
        for (let k = 0; k < 3; k++) by[k] = mix(low[k], high[k], t);
        warp(s, i, s.point(def.m_nControlPointNumber ?? 0), by, def.m_flPrevPosScale ?? 1);
      }
    };
  },

  C_INIT_RandomColor(def) {
    const low = color(def.m_ColorMin, ONE), high = color(def.m_ColorMax, ONE), field = def.m_nFieldOutput ?? FIELD.color;
    const tinted = def.m_flTintPerc ?? 0, dark = color(def.m_TintMin, ZERO), light = color(def.m_TintMax, ONE);
    const mode = def.m_nTintBlendMode ?? "PARTICLEBLEND_DEFAULT";
    const blend = TINTS[mode] ?? TINTS[TINT_NAMES[Number(mode)]] ?? TINTS.PARTICLEBLEND_DEFAULT;
    return (s, from, to) => {
      const lit = tinted > 0 ? s.light(s.point(def.m_nTintCP ?? 0).position) : null, out = s.vector(field);
      for (let i = from; i < to; i++) {
        const t = s.random.next();
        for (let k = 0; k < 3; k++) {
          let value = mix(low[k], high[k], t);
          if (lit) {
            const tint = Math.max(dark[k], Math.min(light[k], unit(lit[k]))) * (def.m_flLightAmplification ?? 1);
            value = Math.min(1, mix(value, blend(value, tint), tinted));
          }
          out[3 * i + k] = value;
        }
      }
    };
  },

  C_INIT_RandomSecondSequence(def) {
    const low = def.m_nSequenceMin ?? 0, high = def.m_nSequenceMax ?? 0;
    return (s, from, to) => {
      for (let i = from; i < to; i++) s.scalar(FIELD.sequence2)[i] = low + s.random.index(high - low + 1);
    };
  },

  C_INIT_RandomSequence(def) {
    const low = def.m_nSequenceMin ?? 0, high = def.m_nSequenceMax ?? 0;
    const weighted = (def.m_WeightedList ?? []).map((entry) => [entry.m_nSequence ?? 0, entry.m_flRelativeWeight ?? 1]);
    const total = weighted.reduce((sum, [, weight]) => sum + Math.max(0, weight), 0);
    let deck = [], linear = 0;
    const deal = (s) => {
      if (!deck.length) {
        deck = Array.from({ length: high - low + 1 }, (_, i) => low + i);
        if (def.m_bShuffle) {
          for (let i = deck.length - 1; i > 0; i--) {
            const j = s.random.index(i + 1);
            [deck[i], deck[j]] = [deck[j], deck[i]];
          }
        }
      }
      return deck.shift();
    };
    return (s, from, to) => {
      const out = s.scalar(FIELD.sequence);
      for (let i = from; i < to; i++) {
        if (weighted.length) {
          let pick = def.m_bLinear ? linear++ % Math.ceil(total) : total * s.random.next();
          for (const [sequence, weight] of weighted) {
            if (weight <= 0) continue;
            out[i] = sequence;
            if ((pick -= weight) < 0) break;
          }
        } else if (def.m_bShuffle || def.m_bLinear) out[i] = deal(s);
        else out[i] = low + s.random.index(high - low + 1);
      }
    };
  },

  C_INIT_RandomYawFlip(def) {
    return (s, from, to) => {
      const yaw = s.scalar(FIELD.yaw);
      for (let i = from; i < to; i++) if (s.random.next() < (def.m_flPercent ?? 0.5)) yaw[i] = (yaw[i] % Math.PI) + Math.PI;
    };
  },

  C_INIT_RemapInitialDirectionToTransformToVector(def) {
    const from_ = transform(def.m_TransformInput), field = def.m_nFieldOutput ?? POSITION, scale = def.m_flScale ?? 1;
    return (s, from, to) => {
      const origin = from_(s)?.position ?? ZERO;
      for (let i = from; i < to; i++) {
        get(s.vector(POSITION), i, a);
        for (let k = 0; k < 3; k++) a[k] -= origin[k];
        if (def.m_bNormalize) normalize(a);
        for (let k = 0; k < 3; k++) a[k] *= scale;
        put(s.vector(field), i, a);
      }
    };
  },

  C_INIT_RemapScalarToVector(def) {
    const input = def.m_nFieldInput ?? BORN, field = def.m_nFieldOutput ?? POSITION, set = setter(def.m_nSetMethod);
    const low = def.m_vecOutputMin ?? ZERO, high = def.m_vecOutputMax ?? ONE;
    const first = def.m_flInputMin ?? 0, last = def.m_flInputMax ?? 1;
    return (s, from, to) => {
      const point = s.point(def.m_nControlPointNumber ?? 0), values = s.scalar(input), born = s.scalar(BORN);
      for (let i = from; i < to; i++) {
        for (let k = 0; k < 3; k++) a[k] = remap(values[i], first, last, low[k], high[k]);
        get(s.vector(field), i, b);
        if (field === POSITION) {
          const at = point.at(s, born[i]);
          if (def.m_bLocalCoords ?? true) turn(a, point, a);
          for (let k = 0; k < 3; k++) a[k] += at[k];
        }
        for (let k = 0; k < 3; k++) a[k] = set(a[k], b[k], b[k], s.step);
        put(s.vector(field), i, a);
        if (field === POSITION) put(s.vector(PREVIOUS), i, a);
      }
    };
  },

  C_INIT_RemapTransformOrientationToRotations(def) {
    const from_ = transform(def.m_TransformInput), more = def.m_vecRotation ?? ZERO;
    return (s, from, to) => {
      const { forward, left, up } = from_(s);
      const pitch = Math.asin(-clamp(forward[2], -1, 1)) + more[0] * DEGREES;
      const yaw = Math.atan2(forward[1], forward[0]) + more[1] * DEGREES;
      const roll = Math.atan2(left[2], up[2]) + more[2] * DEGREES;
      if (def.m_bWriteNormal) {
        const turned = angles([pitch / DEGREES, yaw / DEGREES, roll / DEGREES]);
        for (let i = from; i < to; i++) put(s.vector(NORMAL), i, turned.forward);
        return;
      }
      s.scalar(FIELD.pitch).fill(pitch, from, to);
      s.scalar(FIELD.yaw).fill(yaw, from, to);
      s.scalar(FIELD.roll).fill(roll, from, to);
    };
  },

  C_INIT_RingWave(def) {
    const wide = number(def.m_flInitialRadius), thick = number(def.m_flThickness), per = number(def.m_flParticlesPerOrbit, -1);
    const slow = number(def.m_flInitialSpeedMin), fast = number(def.m_flInitialSpeedMax);
    const [pitch, yaw, roll] = [def.m_flPitch, def.m_flYaw, def.m_flRoll].map((part) => number(part));
    const from_ = transform(def.m_TransformInput);
    let round = 0;
    return (s, from, to) => {
      const each = per(s, -1), point = from_(s), born = s.scalar(BORN);
      for (let i = from; i < to; i++) {
        s.random.ball(b);
        round++;
        const orbit = each === -1 ? s.count : each;
        const angle = round * Math.PI * 2 * (def.m_bEvenDistribution ? 1 / Math.max(1, orbit) : s.random.next());
        const radius = wide(s, i), much = thick(s, i);
        turn([radius * Math.cos(angle), radius * Math.sin(angle), 0], angles([pitch(s, i), yaw(s, i), roll(s, i)]), a);
        for (let k = 0; k < 3; k++) a[k] += b[k] * much;
        if (point) turn(a, point, a);
        const at = point ? point.at(s, born[i]) : ZERO;
        for (let k = 0; k < 3; k++) [b[k], a[k]] = [a[k], a[k] + at[k]];
        normalize(b);
        const speed = mix(slow(s, i), fast(s, i), s.random.next());
        put(s.vector(POSITION), i, a);
        for (let k = 0; k < 3; k++) if (k < 2 || def.m_bXYVelocityOnly === false) a[k] -= b[k] * speed * s.stepBefore;
        put(s.vector(PREVIOUS), i, a);
      }
    };
  },

  C_INIT_SetAttributeToScalarExpression(def) {
    const first = number(def.m_flInput1), second = number(def.m_flInput2), join = expression(def.m_nExpression);
    const field = def.m_nOutputField ?? FIELD.radius, set = setter(def.m_nSetMethod), [low, high] = range(field);
    const bend = def.m_flOutputRemap ? mapping(def.m_flOutputRemap, true) : (x) => x;
    return (s, from, to) => {
      const out = s.scalar(field);
      for (let i = from; i < to; i++) {
        out[i] = clamp(set(bend(join(first(s, i), second(s, i))), out[i], out[i], s.step), low, high);
      }
    };
  },

  C_INIT_VelocityFromNormal(def) {
    const slow = def.m_fSpeedMin ?? 0, fast = def.m_fSpeedMax ?? 0;
    return (s, from, to) => {
      for (let i = from; i < to; i++) {
        const speed = mix(slow, fast, s.random.next()) * (def.m_bIgnoreDt ? 1 : s.stepBefore);
        add(s.vector(PREVIOUS), i, get(s.vector(NORMAL), i, a), -speed);
      }
    };
  },

  C_INIT_VelocityRadialRandom(def) {
    const slow = number(def.m_fSpeedMin), fast = number(def.m_fSpeedMax), scale = def.m_vecLocalCoordinateSystemSpeedScale;
    return (s, from, to) => {
      const point = s.point(def.m_nControlPointNumber ?? 0), born = s.scalar(BORN);
      for (let i = from; i < to; i++) {
        const at = point.at(s, born[i]);
        get(s.vector(POSITION), i, a);
        for (let k = 0; k < 3; k++) a[k] -= at[k];
        normalize(a);
        if (scale) {
          turn(scale, point, b);
          for (let k = 0; k < 3; k++) a[k] *= b[k];
        }
        const speed = mix(slow(s, i), fast(s, i), s.random.next()) * (def.m_bIgnoreDelta ? 1 : s.stepBefore);
        add(s.vector(PREVIOUS), i, a, -speed);
      }
    };
  },

  C_INIT_VelocityRandom(def) {
    const low = vector(def.m_LocalCoordinateSystemSpeedMin), high = vector(def.m_LocalCoordinateSystemSpeedMax);
    const slow = number(def.m_fSpeedMin), fast = number(def.m_fSpeedMax), sample = sampler(def);
    return (s, from, to) => {
      const point = s.point(def.m_nControlPointNumber ?? 0);
      for (let i = from; i < to; i++) {
        turn(sample(s, i, low(s, i, a), high(s, i, b), c), point, c);
        const least = slow(s, i), most = fast(s, i);
        if (least || most) {
          s.random.ball(a);
          normalize(a);
          const speed = mix(least, most, s.random.next());
          for (let k = 0; k < 3; k++) c[k] += a[k] * speed;
        }
        add(s.vector(PREVIOUS), i, c, def.m_bIgnoreDT ? -1 : -s.stepBefore);
      }
    };
  },
};
