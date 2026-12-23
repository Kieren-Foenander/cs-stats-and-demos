// The inputs of a particle function: numbers and vectors that may be fixed, random, taken from a particle or a
// control point, and bent by a mapping or a curve. After ValveResourceFormat's Particles sources (MIT).
//
// An input is a function of the system and a particle's index; the index is -1 when the whole system asks.

import { FIELD, isAngle } from "./fields.js";
import { noiseInput } from "./noise.js";
import { RANDOM } from "./tables.js";

export const unit = (x) => (x > 0 ? (x < 1 ? x : 1) : 0);
export const mix = (a, b, t) => a + (b - a) * t;
export const clamp = (x, a, b) => (a <= b ? Math.min(b, Math.max(a, x)) : Math.min(a, Math.max(b, x)));
export const smooth = (a, b, x) => {
  const t = unit((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
export const remap = (x, a, b, from, to) => (a === b ? (x >= b ? to : from) : mix(from, to, unit((x - a) / (b - a))));
export const DEGREES = Math.PI / 180;

/** One system's stream of the engine's fixed random numbers. */
export class Random {
  constructor(seed) {
    this.seed = seed & 0xfff;
    this.asked = 0;
    // Every operator of a step sees its own part of the table.
    this.offset = 0;
  }

  next() {
    return RANDOM[(this.asked++ + this.seed) & 4095];
  }

  twice() {
    return RANDOM[(this.asked++ + this.seed * 2) & 4095];
  }

  index(count) {
    return Math.floor(count * this.next());
  }

  /** The number that belongs to a particle, the same every time. */
  of(id, offset = 0) {
    return RANDOM[(this.seed + this.offset + offset + id) & 4095];
  }

  at(index) {
    return RANDOM[(this.seed + index) & 4095];
  }

  /** A point in the unit ball, into `out`; returns how far out it lies. */
  ball(out) {
    const height = 2 * (this.next() * 0.9999 + 0.0001) - 1;
    const turn = (this.next() * 0.9999 + 0.0001) * Math.PI * 2;
    const reach = Math.cbrt(this.next() * 0.9999 + 0.0001);
    const ring = Math.sqrt(Math.max(0, 1 - height * height)) * reach;
    out[0] = ring * Math.cos(turn);
    out[1] = ring * Math.sin(turn);
    out[2] = reach * height;
    return reach;
  }
}

/** Bends 0..1 towards one of its ends; 0.5 leaves it straight. */
export function bias(x, amount) {
  if (amount <= 0) return 0;
  if (amount >= 1) return 1;
  return x / ((1 - x) * (1 / amount - 2) + 1);
}

function biased(x, amount, type) {
  if (type === "PF_BIAS_TYPE_EXPONENTIAL") {
    const power = amount >= 0 ? 1 - unit(amount) : 20 - unit(amount + 1) * 19;
    if (power <= 0 || x >= 1) return 1;
    return x <= 0 ? 0 : Math.pow(x, Math.min(power, 20));
  }
  const strength = unit((amount + 1) * 0.5);
  if (type !== "PF_BIAS_TYPE_GAIN" || strength <= 0 || strength >= 1) return bias(x, strength);
  return x < 0.5 ? bias(2 * x, strength) * 0.5 : 1 - bias(2 - 2 * x, strength) * 0.5;
}

const TANGENT = /^CURVE_TANGENT_/;

/** A curve through keys, with a slope on either side of each. */
function curve(def, looped) {
  const keys = def.m_spline ?? [], tangents = def.m_tangents ?? [];
  const count = Math.min(keys.length, tangents.length);
  if (count < 2) return () => 0;
  const [, bottom] = def.m_vDomainMins ?? [0, 0], [end, top] = def.m_vDomainMaxs ?? [0, 0];
  const xs = [], ys = keys.map((key) => key.y ?? 0);
  for (let i = 0; i < count; i++) xs[i] = i ? Math.max(keys[i].x ?? 0, xs[i - 1] + 1e-4) : (keys[i].x ?? 0);
  const into = [], out = [];
  for (let i = 0; i < count; i++) {
    const before = i ? xs[i] - xs[i - 1] : 0, after = i < count - 1 ? xs[i + 1] - xs[i] : 0;
    const rise = i ? ys[i] - ys[i - 1] : 0, next = i < count - 1 ? ys[i + 1] - ys[i] : 0;
    const back = i ? rise / before : 0, ahead = i < count - 1 ? next / after : 0;
    const central = i === 0 ? ahead : i === count - 1 ? back : (ys[i + 1] - ys[i - 1]) / (xs[i + 1] - xs[i - 1]);
    const kinds = [tangents[i].m_nIncomingTangent, tangents[i].m_nOutgoingTangent]
      .map((kind) => (kind ?? "SPLINE").replace(TANGENT, ""));
    into[i] = {
      LINEAR: back,
      SPLINE: central,
      FREE: keys[i].m_flSlopeIncoming ?? 0,
      SINE: (before ? 1 / before : 1) * (rise <= 0 ? -1.60305 : -0.0413377),
    }[kinds[0]] ?? 0;
    out[i] = {
      LINEAR: ahead,
      SPLINE: central,
      FREE: keys[i].m_flSlopeOutgoing ?? 0,
      MIRROR: into[i],
      SINE: (after ? 1 / after : 1) * (next <= 0 ? 0.0413377 : 1.60305),
    }[kinds[1]] ?? 0;
    if (kinds[0] === "MIRROR") into[i] = out[i];
  }
  return (x) => {
    if (looped && end) x = (x / end - Math.floor(x / end)) * end;
    let i = 1;
    while (i < count - 1 && xs[i] < x) i++;
    const width = xs[i] - xs[i - 1];
    const t = unit((x - xs[i - 1]) / width), t2 = t * t, t3 = t2 * t;
    const y = (2 * t3 - 3 * t2 + 1) * ys[i - 1] + (t3 - 2 * t2 + t) * out[i - 1] * width
      + (3 * t2 - 2 * t3) * ys[i] + (t3 - t2) * into[i] * width;
    return Math.min(Math.max(y, bottom), top);
  };
}

/** What an input does with the value it reads. */
export function mapping(def, remapping = false) {
  let kind = (def.m_nMapType ?? "PF_MAP_TYPE_DIRECT").replace("PF_MAP_TYPE_", "");
  const looped = def.m_nInputMode === "PF_INPUT_MODE_LOOPED";
  let from = def.m_flInput0 ?? 0, to = def.m_flInput1 ?? 1, low = def.m_flOutput0 ?? 0, high = def.m_flOutput1 ?? 1;
  if (remapping && /RANDOM/.test(def.m_nType ?? "")) {
    kind = def.m_nType === "PF_TYPE_RANDOM_BIASED" ? "REMAP_BIASED" : "REMAP";
    [from, to, low, high] = [0, 1, def.m_flRandomMin ?? 0, def.m_flRandomMax ?? 1];
  }
  const fraction = (x) => {
    if (looped && to !== 0) x = to * (x / to - Math.floor(x / to));
    return from === to ? (from <= x ? 1 : 0) : (x - from) / (to - from);
  };
  switch (kind) {
    case "MULT": {
      const factor = def.m_flMultFactor ?? 1;
      return (x) => x * factor;
    }
    case "REMAP":
      return (x) => clamp(mix(low, high, fraction(x)), low, high);
    case "REMAP_BIASED":
      return (x) =>
        clamp(mix(low, high, biased(Math.min(1, fraction(x)), def.m_flBiasParameter ?? 0, def.m_nBiasType)), low, high);
    case "CURVE":
      return curve(def.m_Curve ?? {}, looped);
    default:
      return (x) => x;
  }
}

function literal(value) {
  const input = () => value;
  input.literal = value;
  return input;
}

function randomNumber(def) {
  const low = def.m_flRandomMin ?? 0, high = def.m_flRandomMax ?? 1;
  const flips = def.m_bHasRandomSignFlip ?? false;
  const shape = (draw, sign) => {
    if (def.m_nType === "PF_TYPE_RANDOM_BIASED") {
      draw = biased(Math.min(1, draw), def.m_flBiasParameter ?? 0, def.m_nBiasType);
    }
    const value = mix(low, high, draw);
    return sign < 0.5 ? -value : value;
  };
  if (def.m_nRandomMode === "PF_RANDOM_MODE_VARYING") {
    return (s) => shape(s.random.next(), flips ? s.random.next() : 1);
  }
  let seed = null;
  return (s, i) => {
    seed ??= Math.trunc(s.random.next() * -2147483648);
    const id = i < 0 ? 0 : s.scalar(FIELD.id)[i];
    return shape(s.random.of(id, seed), flips ? s.random.of(id, seed + 37) : 1);
  };
}

/** The number a definition asks for, or `fallback` where it says nothing. */
export function number(def, fallback = 0) {
  if (def === undefined || def === null || def.m_nType === "PF_TYPE_INVALID") return literal(fallback);
  if (typeof def !== "object") return literal(Number(def) || 0);
  const mapped = mapping(def);
  const field = def.m_nScalarAttribute ?? FIELD.radius;
  const point = def.m_nControlPoint ?? 0;
  switch (def.m_nType) {
    case "PF_TYPE_RANDOM_UNIFORM":
    case "PF_TYPE_RANDOM_BIASED":
      return randomNumber(def);
    case "PF_TYPE_COLLECTION_AGE":
      return Object.assign((s) => mapped(s.age), { mapped });
    case "PF_TYPE_CONTROL_POINT_COMPONENT":
      return (s) => mapped(s.point(point).position[def.m_nVectorComponent ?? 0]);
    case "PF_TYPE_CONTROL_POINT_CHANGE_AGE":
      return (s) => mapped(s.age - s.point(point).changed);
    case "PF_TYPE_PARTICLE_AGE":
      return (s, i) => (i < 0 ? 0 : mapped(s.age - s.scalar(FIELD.born)[i]));
    case "PF_TYPE_PARTICLE_AGE_NORMALIZED":
      return (s, i) => {
        if (i < 0) return 0;
        const life = s.scalar(FIELD.life)[i];
        return mapped(life <= 0 ? 0 : (s.age - s.scalar(FIELD.born)[i]) / life);
      };
    case "PF_TYPE_PARTICLE_DETAIL_LEVEL":
      // The browser draws everything at the game's highest detail.
      return literal(def.m_flLOD3 ?? 0);
    case "PF_TYPE_PARTICLE_FLOAT":
    case "PF_TYPE_PARTICLE_INITIAL_FLOAT": {
      const scale = isAngle(field) ? 1 / DEGREES : 1;
      const first = def.m_nType === "PF_TYPE_PARTICLE_INITIAL_FLOAT";
      return (s, i) => (i < 0 ? 0 : mapped((first && !s.spawning ? s.first(field) : s.scalar(field))[i] * scale));
    }
    case "PF_TYPE_PARTICLE_NOISE": {
      const noise = noiseInput(def), input = def.m_nNoiseInputVectorAttribute ?? FIELD.position;
      return (s, i) => {
        const from = i < 0 ? s.point(point).position : s.vector(input), at = i < 0 ? 0 : 3 * i;
        return mapped(noise(from[at], from[at + 1], from[at + 2], s.age));
      };
    }
    case "PF_TYPE_PARTICLE_NUMBER":
      return (s, i) => (i < 0 ? 0 : mapped(s.spawning ? s.made + i - s.spawned : i));
    case "PF_TYPE_PARTICLE_NUMBER_NORMALIZED":
      return (s, i) => (i < 0 ? 0 : mapped(i / Math.max(s.count - 1, 1)));
    case "PF_TYPE_PARTICLE_SPEED":
      return (s, i) => {
        if (i < 0) return 0;
        const now = s.vector(FIELD.position), old = s.vector(FIELD.previous), at = 3 * i;
        const far = Math.hypot(now[at] - old[at], now[at + 1] - old[at + 1], now[at + 2] - old[at + 2]);
        return mapped(s.step > 0 ? far / s.step : 0);
      };
    default:
      return literal(def.m_flLiteralValue ?? 0);
  }
}

function gradient(def) {
  const stops = (def?.m_Stops ?? [])
    .map((stop) => ({ at: unit(stop.m_flPosition ?? 0), color: stop.m_Color ?? [0, 0, 0] }))
    .sort((a, b) => a.at - b.at);
  return (t, out) => {
    if (!stops.length) return out.fill(1);
    let i = 0;
    while (i < stops.length - 1 && stops[i + 1].at <= t) i++;
    const from = stops[i], to = stops[Math.min(i + 1, stops.length - 1)];
    const part = to.at - from.at < 1e-5 ? 0 : unit((t - from.at) / (to.at - from.at));
    for (let k = 0; k < 3; k++) out[k] = Math.trunc(mix(from.color[k], to.color[k], part)) / 255;
    return out;
  };
}

/** The vector a definition asks for, written into the array the caller hands over. */
export function vector(def, fallback = [0, 0, 0]) {
  const fixed = (value) =>
    Object.assign((s, i, out) => {
      out[0] = value[0];
      out[1] = value[1];
      out[2] = value[2];
      return out;
    }, { literal: value });
  if (def === undefined || def === null) return fixed(fallback);
  if (Array.isArray(def)) return fixed(def);
  if (def === "pvec_color_white") return fixed([1, 1, 1]);
  switch (def.m_nType) {
    case "PVEC_TYPE_LITERAL_COLOR":
      return fixed((def.m_LiteralColor ?? [0, 0, 0]).map((part) => part / 255));
    case "PVEC_TYPE_PARTICLE_VECTOR": {
      const field = def.m_nVectorAttribute ?? FIELD.color, scale = def.m_vVectorAttributeScale ?? [1, 1, 1];
      return (s, i, out) => {
        if (i < 0) return out.fill(0);
        const from = s.vector(field);
        for (let k = 0; k < 3; k++) out[k] = from[3 * i + k] * scale[k];
        return out;
      };
    }
    case "PVEC_TYPE_CP_VALUE": {
      const scale = def.m_vCPValueScale ?? [1, 1, 1];
      return (s, i, out) => {
        const { position } = s.point(def.m_nControlPoint ?? 0);
        for (let k = 0; k < 3; k++) out[k] = position[k] * scale[k];
        return out;
      };
    }
    case "PVEC_TYPE_RANDOM_UNIFORM": {
      const low = def.m_vRandomMin ?? [0, 0, 0], high = def.m_vRandomMax ?? [0, 0, 0];
      return (s, i, out) => {
        for (let k = 0; k < 3; k++) out[k] = mix(low[k], high[k], s.random.next());
        return out;
      };
    }
    case "PVEC_TYPE_FLOAT_COMPONENTS": {
      const parts = [def.m_FloatComponentX, def.m_FloatComponentY, def.m_FloatComponentZ].map((part) => number(part));
      return (s, i, out) => {
        for (let k = 0; k < 3; k++) out[k] = parts[k](s, i);
        return out;
      };
    }
    case "PVEC_TYPE_FLOAT_INTERP_CLAMPED":
    case "PVEC_TYPE_FLOAT_INTERP_OPEN":
    case "PVEC_TYPE_FLOAT_INTERP_GRADIENT": {
      const input = number(def.m_FloatInterp);
      const from = def.m_flInterpInput0 ?? 0, to = def.m_flInterpInput1 ?? 1;
      const low = def.m_vInterpOutput0 ?? [0, 0, 0], high = def.m_vInterpOutput1 ?? [1, 1, 1];
      const colors = def.m_nType === "PVEC_TYPE_FLOAT_INTERP_GRADIENT" ? gradient(def.m_Gradient) : null;
      const open = def.m_nType === "PVEC_TYPE_FLOAT_INTERP_OPEN";
      return (s, i, out) => {
        const t = (input(s, i) - from) / (to - from);
        if (colors) return colors(t, out);
        for (let k = 0; k < 3; k++) out[k] = mix(low[k], high[k], open ? t : unit(t));
        return out;
      };
    }
    default:
      return fixed(def.m_vLiteralValue ?? [0, 0, 0]);
  }
}
