// What happens to particles once they exist: the operators, the forces and constraints that BasicMovement applies,
// and the operators that run before anything is emitted. After ValveResourceFormat's Particles/{Operators,
// ForceGenerators,Constraints,PreEmissionOperators} (MIT); only what the game's effects here use, with the game's
// own class names and defaults.

import { FIELD, isAlpha, isAngle, isScaling, isTurn, isVector, isWhole, range, setter } from "./fields.js";
import { bias, clamp, DEGREES, mapping, mix, number, remap, smooth, unit, vector } from "./inputs.js";
import * as noise from "./noise.js";
import { expression, transform } from "./spawn.js";
import { angles, cross, dot, frame, length, normalize, spin, turn } from "./vectors.js";

const { position: POSITION, previous: PREVIOUS, life: LIFE, born: BORN, normal: NORMAL, alpha: ALPHA } = FIELD;
const { radius: RADIUS } = FIELD;
const a = [0, 0, 0], b = [0, 0, 0], c = [0, 0, 0];
/** The parent's number of a particle whose parent is gone. */
export const ORPHAN = -2147483648;
const ONE = [1, 1, 1], ZERO = [0, 0, 0], TAU = Math.PI * 2;

const get = (array, i, out) => {
  out[0] = array[3 * i];
  out[1] = array[3 * i + 1];
  out[2] = array[3 * i + 2];
  return out;
};
const put = (array, i, v) => {
  array[3 * i] = v[0];
  array[3 * i + 1] = v[1];
  array[3 * i + 2] = v[2];
};

const lived = (s, i) => s.age - s.scalar(BORN)[i];
const part = (s, i) => lived(s, i) / Math.max(1e-4, s.scalar(LIFE)[i]);

/** An operator that gives one number of every particle a new value. */
function each(field, value) {
  return (s, strength) => {
    if (isVector(field)) return;
    const out = s.scalar(field);
    for (let i = 0; i < s.count; i++) {
      const next = value(s, i, out[i], strength);
      if (next !== undefined) out[i] = next;
    }
  };
}

function fadeTimes(def, kind, instant = false) {
  const low = def[`${kind}Min`] ?? 0.25, high = def[`${kind}Max`] ?? 0.25, power = def[`${kind}Exp`] ?? 1;
  // The engine fades out at once when the range of times starts at nothing.
  if (instant && low === 0 && high !== 0) return () => 1e-7;
  return (s, i) => mix(low, high, Math.pow(s.random.of(s.scalar(FIELD.id)[i]), power));
}

function fade(def) {
  let [inStart, inEnd] = [def.m_flStartFadeInTime ?? 0, def.m_flEndFadeInTime ?? 0.5];
  let [outStart, outEnd] = [def.m_flStartFadeOutTime ?? 0.5, def.m_flEndFadeOutTime ?? 1];
  inEnd = Math.max(inEnd, inStart);
  outEnd = Math.max(outEnd, outStart);
  if (inStart > outStart) [inStart, outStart] = [outStart, inStart];
  if (inEnd > outEnd) [inEnd, outEnd] = [outEnd, inEnd];
  const first = def.m_flStartAlpha ?? 1, last = def.m_flEndAlpha ?? 0;
  return (t, full, now) => {
    if (t >= outStart && t < outEnd) return full * mix(1, last, smooth(outStart, outEnd, t));
    if (t >= inStart && t < inEnd) return full * mix(first, 1, smooth(inStart, inEnd, t));
    return now;
  };
}

/** Turns a roll or yaw at the engine's odd unit: degrees times a whole turn. */
function spinner(def, field) {
  const rate = (def.m_nSpinRateDegrees ?? 0) * DEGREES * TAU, least = (def.m_nSpinRateMinDegrees ?? 0) * DEGREES * TAU;
  const stops = def.m_fSpinRateStopTime ?? 0;
  return each(field, (s, i, now, strength) => {
    if (!rate) return undefined;
    const slower = stops ? Math.max(0, 1 - lived(s, i) / Math.max(1e-6, s.scalar(LIFE)[i] * stops)) : 1;
    const step = rate * strength * slower * s.step, low = least * s.step;
    return now + (rate >= 0 ? Math.max(step, low) : Math.min(step, low));
  });
}

export const OPERATORS = {
  C_OP_BasicMovement(def) {
    const gravity = vector(def.m_Gravity), drag = number(def.m_fDrag), pull = [0, 0, 0];
    return (s) => {
      gravity(s, -1, pull);
      const slow = clamp(drag(s, -1), 0, 1 - 1e-7);
      const keep = (s.stepBefore > 0 ? s.step / s.stepBefore : 1) * Math.pow(1 - slow, s.step * 30);
      const forces = s.push(pull);
      const now = s.vector(POSITION), old = s.vector(PREVIOUS), scales = s.scalar(FIELD.force), square = s.step * s.step;
      for (let i = 0, j = 0; i < s.count; i++) {
        const much = scales[i] * square;
        for (let k = 0; k < 3; k++, j++) {
          const at = now[j];
          now[j] = at + (at - old[j]) * keep + forces[j] * much;
          old[j] = at;
        }
      }
      s.constrain(def.m_nMaxConstraintPasses ?? 3);
    };
  },

  C_OP_ClampScalar(def) {
    const low = number(def.m_flOutputMin), high = number(def.m_flOutputMax, 1);
    return each(def.m_nFieldOutput ?? RADIUS, (s, i, now, strength) =>
      mix(now, Math.min(high(s, i), Math.max(low(s, i), now)), unit(strength)));
  },

  C_OP_ColorInterpolate(def) {
    const to = (def.m_ColorFade ?? [255, 255, 255]).map((value) => (value ?? 0) / 255);
    const start = def.m_flFadeStartTime ?? 0, end = def.m_flFadeEndTime ?? 1, field = def.m_nFieldOutput ?? FIELD.color;
    return (s, strength) => {
      if (start === end) return;
      const first = s.firstVector(field), now = s.vector(field), life = s.scalar(LIFE);
      for (let i = 0; i < s.count; i++) {
        let t = life[i] > 0 ? unit((lived(s, i) / life[i] - start) / (end - start)) : 0;
        if (def.m_bEaseInOut ?? true) t = t * t * (3 - 2 * t);
        for (let k = 0, j = 3 * i; k < 3; k++, j++) now[j] = mix(first[j], to[k], t * strength);
      }
    };
  },

  C_OP_Cull(def) {
    const chance = def.m_flCullPerc ?? 0.5, start = def.m_flCullStart ?? 0, end = def.m_flCullEnd ?? 1;
    return (s, strength) => {
      for (let i = 0; i < s.count; i++) {
        const drawn = s.random.next(), when = mix(start, end, Math.pow(s.random.next(), def.m_flCullExp ?? 1));
        const t = unit(part(s, i));
        if (drawn <= chance * strength && t >= start && t <= end && t >= when) s.kill(i);
      }
    };
  },

  C_OP_DampenToCP(def) {
    const reach = def.m_flRange ?? 100, power = def.m_flScale ?? 1;
    return (s, strength) => {
      const { position } = s.point(def.m_nControlPointNumber ?? 0), now = s.vector(POSITION), old = s.vector(PREVIOUS);
      for (let i = 0; i < s.count; i++) {
        get(now, i, a);
        const far = Math.hypot(a[0] - position[0], a[1] - position[1], a[2] - position[2]);
        if (far > reach) continue;
        const keep = mix(1, Math.pow(far / reach, power), strength);
        for (let k = 0, j = 3 * i; k < 3; k++, j++) now[j] = mix(old[j], now[j], keep);
      }
    };
  },

  C_OP_Decay(def) {
    return (s) => {
      const life = s.scalar(LIFE), born = s.scalar(BORN), last = s.count - 1;
      const over = (i) => s.age - born[Math.min(i, last)] > life[Math.min(i, last)];
      for (let i = 0; i <= last; i++) {
        if (def.m_bRopeDecay ? over(i) && over(i + 1) && over(i + 2) : life[i] <= 0 || life[i] <= s.age - born[i]) s.kill(i);
      }
    };
  },

  C_OP_DistanceCull(def) {
    const reach = number(def.m_flDistance), shift = def.m_vecPointOffset ?? ZERO;
    return (s) => {
      const { position } = s.point(def.m_nControlPoint ?? 0), far = reach(s, -1), at = s.vector(def.m_nAttribute ?? POSITION);
      for (let i = 0; i < s.count; i++) {
        const distance = Math.hypot(...shift.map((more, k) => at[3 * i + k] - position[k] - more));
        if (def.m_bCullInside ? distance < far : distance > far) s.kill(i);
      }
    };
  },

  C_OP_DistanceToTransform(def) {
    const field = def.m_nFieldOutput ?? RADIUS, set = setter(def.m_nSetMethod), from = transform(def.m_TransformStart);
    const near = number(def.m_flInputMin), far = number(def.m_flInputMax, 128);
    const low = number(def.m_flOutputMin), high = number(def.m_flOutputMax, 1), scale = vector(def.m_vecComponentScale, ONE);
    return (s, strength) => {
      const origin = from(s)?.position ?? ZERO, at = s.vector(POSITION), out = s.scalar(field), first = s.first(field);
      for (let i = 0; i < s.count; i++) {
        scale(s, i, b);
        for (let k = 0; k < 3; k++) a[k] = (at[3 * i + k] - origin[k]) * b[k];
        const square = dot(a, a), least = near(s, i) ** 2, most = far(s, i) ** 2;
        if (def.m_bActiveRange && (square < least || square > most)) continue;
        const hold = isAlpha(field) ? unit : (x) => x;
        const value = mix(hold(low(s, i)), hold(high(s, i)), unit((square - least) / (most === least ? 1 : most - least)));
        out[i] = mix(out[i], set(value, first[i], out[i], s.step), strength);
      }
    };
  },

  C_OP_EndCapDecay() {
    return (s) => {
      if (!s.ending) return;
      for (let i = 0; i < s.count; i++) if (s.scalar(LIFE)[i] <= s.endingFor) s.kill(i);
    };
  },

  C_OP_FadeAndKill(def) {
    const faded = fade(def);
    return each(ALPHA, (s, i, now, strength) => {
      if (s.scalar(LIFE)[i] < lived(s, i)) return void s.kill(i);
      return mix(now, faded(part(s, i), s.first(ALPHA)[i], now), unit(strength));
    });
  },

  C_OP_FadeAndKillForTracers(def) {
    const faded = fade(def);
    return each(ALPHA, (s, i, now) => {
      const age = lived(s, i), life = s.scalar(LIFE)[i];
      if (life > age) return faded(part(s, i), s.first(ALPHA)[i], now);
      const before = age - s.step;
      if (before >= life || s.step <= 0) return void s.kill(i);
      // It dies within this step: draw it once more, ending where it died.
      const t = (life - before) / s.step, at = s.vector(POSITION), old = s.vector(PREVIOUS);
      for (let j = 3 * i; j < 3 * i + 3; j++) at[j] = mix(old[j], at[j], t);
      s.scalar(FIELD.trail)[i] *= t;
      return now;
    });
  },

  C_OP_FadeIn(def) {
    const times = fadeTimes(def, "m_flFadeInTime");
    return each(ALPHA, (s, i) => {
      const time = times(s, i), age = lived(s, i);
      if (Math.max(0, age - s.step) >= time) return undefined;
      return smooth(0, time, def.m_bProportional ?? true ? unit(part(s, i)) : age) * s.first(ALPHA)[i];
    });
  },

  C_OP_FadeInSimple(def) {
    const field = def.m_nFieldOutput ?? ALPHA;
    return each(field, (s, i) => {
      const time = (def.m_flFadeInTime ?? 0.25) * s.scalar(LIFE)[i], age = lived(s, i);
      return Math.max(0, age - s.step) < time ? smooth(0, time, age) * s.first(field)[i] : undefined;
    });
  },

  C_OP_FadeOut(def) {
    const times = fadeTimes(def, "m_flFadeOutTime", true);
    return each(ALPHA, (s, i) => {
      const time = times(s, i);
      const left = def.m_bProportional ?? true ? 1 - part(s, i) : s.scalar(LIFE)[i] - lived(s, i);
      if (left >= time) return undefined;
      const gone = unit(1 - left / time);
      return (1 - (def.m_bEaseInAndOut ?? true ? smooth(0, 1, gone) : gone)) * s.first(ALPHA)[i];
    });
  },

  C_OP_FadeOutSimple(def) {
    const field = def.m_nFieldOutput ?? ALPHA, start = 1 - (def.m_flFadeOutTime ?? 0.25);
    return each(field, (s, i, now) => {
      const t = lived(s, i) / s.scalar(LIFE)[i];
      return t > start ? Math.min(now, (1 - smooth(start, 1, t)) * s.first(field)[i]) : undefined;
    });
  },

  C_OP_InheritFromParentParticlesV2(def) {
    const field = def.m_nFieldOutput ?? RADIUS, scale = number(def.m_flScale, 1), increment = number(def.m_nIncrement, 1);
    const blend = number(def.m_flInterpolation, 1), missing = def.m_nMissingParentBehavior ?? "MISSING_PARENT_DO_NOTHING";
    return (s) => {
      const { parent } = s;
      if (!parent) return;
      if (!parent.count) {
        if (missing === "MISSING_PARENT_KILL") for (let i = 0; i < s.count; i++) s.kill(i);
        return;
      }
      const ids = s.scalar(FIELD.parentId), rows = s.scalar(FIELD.parentIndex), wide = isVector(field);
      const from = wide ? parent.vector(field) : parent.scalar(field), out = wide ? s.vector(field) : s.scalar(field);
      let walk = 0;
      for (let i = 0; i < s.count; i++) {
        if (def.m_bRandomDistribution) walk = s.random.index(parent.count);
        else if (walk > parent.count - 1) walk = 0;
        if (rows[i] < 0) [ids[i], rows[i]] = [parent.scalar(FIELD.id)[walk], walk];
        if (ids[i] === ORPHAN) {
          if (missing === "MISSING_PARENT_KILL") s.kill(i);
          if (missing === "MISSING_PARENT_KILL" || missing === "MISSING_PARENT_DO_NOTHING") continue;
          rows[i] = missing === "MISSING_PARENT_FIND_NEW" ? s.random.index(parent.count) : clamp(rows[i], 0, parent.count - 1);
          ids[i] = parent.scalar(FIELD.id)[rows[i]];
        }
        const row = rows[i], t = blend(s, i), by = scale(s, i);
        if (row >= 0 && row < parent.count && field !== FIELD.parentIndex) {
          if (wide) for (let k = 0; k < 3; k++) out[3 * i + k] = mix(out[3 * i + k], from[3 * row + k] * by, t);
          else out[i] = isWhole(field) ? from[row] : mix(out[i], from[row] * by, unit(t));
        }
        walk += Math.trunc(increment(s, i));
      }
    };
  },

  C_OP_InterpolateRadius(def) {
    const start = def.m_flStartTime ?? 0, end = def.m_flEndTime ?? 1, bend = def.m_flBias || 0.5;
    const from = number(def.m_flStartScale, 1), to = number(def.m_flEndScale, 1);
    return each(RADIUS, (s, i) => {
      if (end <= start) return undefined;
      const life = s.scalar(LIFE)[i], t = part(s, i), frame = s.step / life;
      // A window shorter than a step still has to be met once.
      const close = life * (end - start) <= s.step ? start + frame : end;
      if (life <= 0 || t < start || t > frame + close) return undefined;
      let along = (t - start) / (end - start);
      if (def.m_bEaseInAndOut) along = along * along * (3 - 2 * along);
      else if (bend !== 0.5) along = bias(along, bend);
      const first = from(s, i), last = to(s, i);
      return s.first(RADIUS)[i] * clamp(mix(first, last, along), first, last);
    });
  },

  C_OP_LerpEndCapScalar(def) {
    const field = def.m_nFieldOutput ?? RADIUS;
    let began = -1;
    return (s, strength) => {
      if (!s.ending) return;
      const now = s.scalar(field), first = s.first(field);
      if (began < 0) {
        began = s.age;
        first.set(now.subarray(0, s.count));
      }
      const t = unit((s.age - began) / ((def.m_flLerpTime ?? 1) + 1e-7));
      for (let i = 0; i < s.count; i++) now[i] = mix(now[i], mix(first[i], def.m_flOutput ?? 1, t), strength);
    };
  },

  C_OP_LerpScalar(def) {
    const field = def.m_nFieldOutput ?? RADIUS, to = number(def.m_flOutput, 1);
    const start = def.m_flStartTime ?? 0, end = def.m_flEndTime ?? 1;
    return each(field, (s, i, now, strength) => {
      const t = part(s, i);
      if (t < start || t > end) return undefined;
      return mix(now, mix(s.first(field)[i], to(s, i), start === end ? 1 : unit((t - start) / (end - start))), strength);
    });
  },

  C_OP_MaxVelocity(def) {
    const fast = number(def.m_flMaxVelocity), slow = number(def.m_flMinVelocity);
    return (s, strength) => {
      const now = s.vector(POSITION), old = s.vector(PREVIOUS);
      for (let i = 0; i < s.count; i++) {
        const far = Math.hypot(now[3 * i] - old[3 * i], now[3 * i + 1] - old[3 * i + 1], now[3 * i + 2] - old[3 * i + 2]);
        if (!far) continue;
        const scale = mix(1, clamp(far, slow(s, i) * s.step, fast(s, i) * s.step) / far, unit(strength));
        for (let j = 3 * i; j < 3 * i + 3; j++) now[j] = old[j] + (now[j] - old[j]) * scale;
      }
    };
  },

  C_OP_MovementPlaceOnGround(def) {
    const offset = number(def.m_flOffset), along = vector(def.m_vecTraceDir, [0, 0, -1]);
    const reach = def.m_flMaxTraceLength ?? 128, back = def.m_flTraceOffset ?? 64;
    return (s) => {
      const now = s.vector(POSITION), old = s.vector(PREVIOUS);
      for (let i = 0; i < s.count; i++) {
        normalize(along(s, i, a));
        const lift = offset(s, i) * (def.m_bScaleOffset ? s.scalar(RADIUS)[i] : 1), far = Math.max(reach, lift + back);
        for (let k = 0; k < 3; k++) {
          b[k] = now[3 * i + k] - a[k] * back;
          c[k] = b[k] + a[k] * far;
        }
        const hit = s.trace(b, c);
        if (!hit && def.m_nTraceMissBehavior === "PARTICLE_TRACE_MISS_BEHAVIOR_NONE") continue;
        if (!hit && def.m_nTraceMissBehavior === "PARTICLE_TRACE_MISS_BEHAVIOR_KILL") {
          s.scalar(LIFE)[i] = -1;
          continue;
        }
        for (let k = 0, j = 3 * i; k < 3; k++, j++) {
          const at = b[k] + a[k] * far * (hit?.fraction ?? 1) + (def.m_bSetNormal && hit ? hit.normal[k] : -a[k]) * lift;
          old[j] += at - now[j];
          now[j] = at;
        }
        if (def.m_bSetNormal && hit) put(s.vector(NORMAL), i, hit.normal);
      }
    };
  },

  C_OP_Noise(def) {
    const field = def.m_nFieldOutput ?? RADIUS, angle = isTurn(field) ? DEGREES : 1, scale = def.m_fl4NoiseScale ?? 0.1;
    const low = number(def.m_flOutputMin), high = number(def.m_flOutputMax, 1);
    return (s) => {
      const from = low(s, -1) * angle, to = high(s, -1) * angle, half = (to - from) / 2;
      const time = (def.m_flNoiseAnimationTimeScale ?? 0) * s.age, at = s.vector(POSITION), out = s.scalar(field);
      for (let i = 0; i < s.count; i++) {
        const value = from + half
          + half * noise.value(at[3 * i] * scale + time, at[3 * i + 1] * scale, at[3 * i + 2] * scale);
        out[i] = def.m_bAdditive ? out[i] + value * s.step : value;
      }
    };
  },

  C_OP_OscillateScalar(def) {
    const field = def.m_nField ?? ALPHA, by = def.m_flOscMult ?? 2, more = def.m_flOscAdd ?? 0.5;
    const spans = [["m_FrequencyMin", "m_FrequencyMax", 1], ["m_RateMin", "m_RateMax", 0],
      ["m_flStartTime_min", "m_flStartTime_max", 0], ["m_flEndTime_min", "m_flEndTime_max", 1]]
      .map(([low, high, usual]) => [def[low] ?? usual, def[high] ?? usual]);
    const wave = (x) => {
      const phase = Math.abs(x) % 2, half = phase >= 1 ? phase - 1 : phase, value = (4 - 4 * half) * half;
      return x < 0 !== phase >= 1 ? -value : value;
    };
    return each(field, (s, i, now, strength) => {
      if (s.scalar(LIFE)[i] <= 0) return undefined;
      const id = s.scalar(FIELD.id)[i], t = part(s, i);
      const [frequency, rate, start, end] = [0, 1, 11, 12].map((at, k) => mix(...spans[k], s.random.of(id, at)));
      const when = def.m_bProportionalOp ?? true ? t : lived(s, i);
      if (when < start || when >= end) return undefined;
      const phase = def.m_bProportional ?? true ? t * frequency * by + more : frequency * (by * s.age + more);
      const value = now + wave(phase) * rate * strength * s.step;
      return isAlpha(field) ? unit(value) : value;
    });
  },

  C_OP_PointVectorAtNextParticle(def) {
    const field = def.m_nFieldOutput ?? NORMAL, blend = number(def.m_flInterpolation, 1), step = def.m_bPrevious ? -1 : 1;
    return (s) => {
      if (s.count < 2) return;
      const at = s.vector(POSITION), out = s.vector(field), edge = def.m_bPrevious ? 0 : s.count - 1;
      for (let i = 0; i < s.count; i++) {
        if (i === edge) continue;
        for (let k = 0; k < 3; k++) a[k] = at[3 * (i + step) + k] - at[3 * i + k];
        normalize(a);
        const t = blend(s, i);
        for (let k = 0; k < 3; k++) out[3 * i + k] = mix(out[3 * i + k], a[k], t);
      }
      put(out, edge, get(out, edge - step, a));
    };
  },

  C_OP_PositionLock(def) {
    const from = transform(def.m_TransformInput), scale = vector(def.m_vecScale, ONE), bend = number(def.m_flRangeBias, 0.2);
    const starts = [def.m_flStartTime_min ?? 1, def.m_flStartTime_max ?? 1, def.m_flStartTime_exp ?? 1];
    const ends = [def.m_flEndTime_min ?? 1, def.m_flEndTime_max ?? 1, def.m_flEndTime_exp ?? 1];
    const reach = def.m_flRange ?? 0, jump = def.m_flJumpThreshold ?? 512, keep = def.m_flPrevPosScale ?? 1;
    let last = null;
    return (s, strength) => {
      const point = from(s);
      if (!point) return;
      const before = last ?? { position: point.before, ...point.turnedBefore };
      last = { position: [...point.position], forward: [...point.forward], left: [...point.left], up: [...point.up] };
      const move = last.position.map((at, k) => at - before.position[k]);
      const turned = def.m_bLockRot && ["forward", "left", "up"].some((side) => dot(last[side], before[side]) < 1 - 1e-7);
      if (!length(move) && !turned) return;
      const jumped = jump && length(move) > jump, always = starts[0] >= 1;
      scale(s, -1, c);
      for (let i = 0; i < s.count; i++) {
        let window = 1;
        if (!always && !jumped) {
          const start = mix(starts[0], starts[1], Math.pow(s.random.next(), starts[2]));
          const end = mix(ends[0], ends[1], Math.pow(s.random.next(), ends[2]));
          window = 1 - unit((unit(part(s, i)) - start) / (end - start));
          if (window <= 0) continue;
        }
        const fresh = Math.min(lived(s, i), s.step) / s.step;
        let much = strength * fresh * window;
        if (reach) {
          get(s.vector(POSITION), i, a);
          const far = Math.hypot(...a.map((at, k) => at + move[k] - last.position[k]));
          much *= 1 - bias(Math.min(1, far / reach), bend(s, -1));
        }
        for (const [field, share] of [[POSITION, 1], [PREVIOUS, keep]]) {
          const at = s.vector(field);
          if (turned) {
            for (let k = 0; k < 3; k++) a[k] = at[3 * i + k] - before.position[k];
            turn([dot(a, before.forward), dot(a, before.left), dot(a, before.up)], last, b);
            for (let k = 0; k < 3; k++) b[k] += last.position[k] - at[3 * i + k];
          } else for (let k = 0; k < 3; k++) b[k] = move[k];
          for (let k = 0; k < 3; k++) at[3 * i + k] += b[k] * c[k] * much * share;
        }
      }
    };
  },

  C_OP_RadiusDecay(def) {
    return (s) => {
      for (let i = 0; i < s.count; i++) if (s.scalar(RADIUS)[i] <= (def.m_flMinRadius ?? 1)) s.kill(i);
    };
  },

  C_OP_RampScalarLinearSimple(def) {
    const field = def.m_nField ?? RADIUS, [low, high] = range(field);
    return each(field, (s, i, now, strength) => {
      const life = s.scalar(LIFE)[i], t = lived(s, i) / life;
      if (life <= 0 || t < (def.m_flStartTime ?? 0) || t >= (def.m_flEndTime ?? 1)) return undefined;
      return clamp(now + (def.m_Rate ?? 0) * strength * s.step, low, high);
    });
  },

  C_OP_RemapDotProductToScalar(def) {
    const field = def.m_nFieldOutput ?? RADIUS, set = setter(def.m_nSetMethod);
    const least = def.m_flInputMin ?? 0, most = def.m_flInputMax ?? 1;
    const low = def.m_flOutputMin ?? 0, high = def.m_flOutputMax ?? 1;
    return each(field, (s, i, now) => {
      if (def.m_bUseParticleVelocity) {
        get(s.vector(POSITION), i, a);
        get(s.vector(PREVIOUS), i, b);
        for (let k = 0; k < 3; k++) a[k] -= b[k];
        normalize(a);
      } else if (def.m_bUseParticleNormal) get(s.vector(NORMAL), i, a);
      else Object.assign(a, s.point(def.m_nInputCP1 ?? 0).forward);
      const along = dot(a, s.point(def.m_nInputCP2 ?? 0).forward);
      if (def.m_bActiveRange && (along < least || along > most)) return undefined;
      return set(remap(along, least, most, low, high), s.first(field)[i], now, s.step);
    });
  },

  C_OP_RotateVector(def) {
    const field = def.m_nFieldOutput ?? NORMAL, scale = number(def.m_flScale, 1);
    const up = (axis) => (axis && length(axis) ? normalize([...axis]) : [0, 0, 1]);
    const low = up(def.m_vecRotAxisMin), high = up(def.m_vecRotAxisMax);
    return (s, strength) => {
      const out = s.vector(field), ids = s.scalar(FIELD.id);
      for (let i = 0; i < s.count; i++) {
        const t = s.random.at(ids[i]);
        for (let k = 0; k < 3; k++) a[k] = mix(low[k], high[k], t);
        normalize(a);
        get(out, i, b);
        spin(b, a, mix(def.m_flRotRateMin ?? 180, def.m_flRotRateMax ?? 180, t) * DEGREES * scale(s, i) * s.step);
        if (def.m_bNormalize) normalize(b);
        for (let k = 0; k < 3; k++) out[3 * i + k] = mix(out[3 * i + k], b[k], strength);
      }
    };
  },

  C_OP_SetAttributeToScalarExpression(def) {
    const first = number(def.m_flInput1), second = number(def.m_flInput2), join = expression(def.m_nExpression);
    const field = def.m_nOutputField ?? RADIUS, set = setter(def.m_nSetMethod), [low, high] = range(field);
    const bend = def.m_flOutputRemap ? mapping(def.m_flOutputRemap, true) : (x) => x;
    const compares = /EQUAL|GT|LT/.test(def.m_nExpression ?? "");
    return each(field, (s, i, now, strength) => {
      const value = join(first(s, i), second(s, i)) * (compares ? 1 : strength);
      return clamp(set(bend(value), s.first(field)[i], now, s.step), low, high);
    });
  },

  C_OP_SetCPtoVector(def) {
    return (s) => {
      const out = s.vector(def.m_nFieldOutput ?? FIELD.color), { position } = s.point(def.m_nCPInput ?? 0);
      for (let i = 0; i < s.count; i++) put(out, i, position);
    };
  },

  C_OP_SetChildControlPoints(def) {
    const from = number(def.m_nFirstSourcePoint), first = def.m_nFirstControlPoint ?? 0;
    return (s) => {
      const start = Math.trunc(from(s, -1)), count = Math.min(s.count - start, def.m_nNumControlPoints ?? 1);
      for (const child of s.children) {
        if (child.group !== (def.m_nChildGroupID ?? 0)) continue;
        for (let i = 0; i < count; i++) {
          const row = def.m_bReverse ? Math.max(s.count - start - i - 1, 0) : start + i;
          child.point(first + i).move(get(s.vector(POSITION), row, a));
        }
      }
    };
  },

  C_OP_SetFloat(def) {
    const field = def.m_nOutputField ?? RADIUS, set = setter(def.m_nSetMethod), [low, high] = range(field);
    const value = number(def.m_InputValue), blend = number(def.m_Lerp, 1);
    const angle = isAngle(field) && !isScaling(def.m_nSetMethod) ? DEGREES : 1;
    const ramps = def.m_nSetMethod === "PARTICLE_SET_RAMP_CURRENT_VALUE", initial = /INITIAL/.test(def.m_nSetMethod ?? "");
    return each(field, (s, i, now, strength) => {
      const t = unit(blend(s, i)), input = value(s, i) * angle;
      if (ramps) return clamp(now + input * t * strength * s.step, low, high);
      const first = s.first(field)[i], next = clamp(mix(now, set(input, first, now, s.step), t), low, high);
      return strength >= 1 ? next : mix(initial ? first : now, next, strength);
    });
  },

  C_OP_SetFloatCollection(def) {
    const field = def.m_nOutputField ?? RADIUS, set = setter(def.m_nSetMethod), [low, high] = range(field);
    const value = number(def.m_InputValue), blend = number(def.m_Lerp, 1);
    const ramps = def.m_nSetMethod === "PARTICLE_SET_RAMP_CURRENT_VALUE";
    return (s, strength) => {
      const input = value(s, -1) * strength, t = unit(blend(s, -1) * strength), out = s.scalar(field), first = s.first(field);
      for (let i = 0; i < s.count; i++) {
        const next = ramps ? out[i] + t * s.step * input : mix(out[i], set(input, first[i], out[i], s.step), t);
        out[i] = clamp(next, low, high);
      }
    };
  },

  C_OP_SetFromCPSnapshot(def) {
    const write = def.m_nAttributeToWrite ?? POSITION, read = def.m_nAttributeToRead ?? write, local = def.m_nLocalSpaceCP ?? 0;
    const start = number(def.m_nSnapShotStartPoint), increment = number(def.m_nSnapShotIncrement, 1);
    const blend = number(def.m_flInterpolation, 1);
    return (s) => {
      const snapshot = s.snapshot(def.m_nControlPointNumber ?? 0), column = snapshot?.columns[read];
      if (!column || !snapshot.count) return;
      const rows = snapshot.count, first = Math.ceil(clamp(start(s, -1), 0, rows - 1));
      const step = Math.max(1, Math.trunc(increment(s, -1))), wide = isVector(write);
      const point = local < 0 ? null : s.point(local);
      let cursor = first;
      for (let i = 0; i < s.count; i++) {
        let row = def.m_bReverse ? rows - cursor - 1 : cursor;
        if (def.m_bRandom) row = Math.min(rows - 1, s.random.index(rows));
        cursor += step;
        if (cursor >= rows) cursor = step === 1 && !def.m_bReverse ? first : cursor % rows;
        if (!wide) {
          s.scalar(write)[i] = column[row];
          continue;
        }
        get(column, row, a);
        if (point && (write === POSITION || write === PREVIOUS || write === NORMAL)) turn(a, point, a);
        if (point && write === POSITION) for (let k = 0; k < 3; k++) a[k] += point.position[k];
        if (write === PREVIOUS) {
          const at = s.vector(POSITION);
          for (let k = 0; k < 3; k++) a[k] = at[3 * i + k] - a[k] * (s.step || 1 / 30);
        }
        const t = blend(s, i), out = s.vector(write), old = s.vector(PREVIOUS);
        for (let k = 0, j = 3 * i; k < 3; k++, j++) {
          out[j] = mix(out[j], a[k], t);
          if (write === POSITION && (def.m_bPrev ?? true)) old[j] = mix(old[j], a[k], t);
        }
      }
    };
  },

  C_OP_SetPerChildControlPoint(def) {
    const increment = number(def.m_nParticleIncrement, 1), from = number(def.m_nFirstSourcePoint);
    return (s) => {
      let row = Math.trunc(from(s, -1));
      let left = Math.min(s.count - row, def.m_bNumBasedOnParticleCount ? s.count : (def.m_nNumControlPoints ?? 1));
      for (const child of s.children) {
        if (left <= 0 || row >= s.count) return;
        if (child.group !== (def.m_nChildGroupID ?? 0)) continue;
        const point = child.point(def.m_nFirstControlPoint ?? 0), at = get(s.vector(POSITION), row, a);
        point.move(at);
        const field = def.m_nOrientationField ?? FIELD.none;
        if (def.m_bSetOrientation) {
          get(s.vector(PREVIOUS), row, b);
          for (let k = 0; k < 3; k++) b[k] = at[k] - b[k];
          if (length(b)) point.face(frame(b));
        } else if (field !== FIELD.none) point.face(frame(get(s.vector(field), row, b)));
        left--;
        row += Math.trunc(increment(s, -1)) % s.count;
      }
    };
  },

  C_OP_SetVec(def) {
    const field = def.m_nOutputField ?? FIELD.color, value = vector(def.m_InputValue), blend = number(def.m_Lerp, 1);
    const set = setter(def.m_nSetMethod), color = field === FIELD.color || field === FIELD.glowColor;
    return (s, strength) => {
      const out = s.vector(field), first = s.firstVector(field);
      for (let i = 0; i < s.count; i++) {
        const t = unit(blend(s, i) * strength);
        value(s, i, a);
        for (let k = 0, j = 3 * i; k < 3; k++, j++) {
          const next = set(a[k], first[j], out[j], s.step);
          a[k] = mix(out[j], color ? unit(next) : next, t);
        }
        put(out, i, def.m_bNormalizedOutput ? normalize(a) : a);
      }
    };
  },

  C_OP_Spin: (def) => spinner(def, FIELD.roll),
  C_OP_SpinYaw: (def) => spinner(def, FIELD.yaw),

  C_OP_SpinUpdate() {
    return each(FIELD.roll, (s, i, now, strength) =>
      now + s.scalar(FIELD.rollSpeed)[i] * Math.min(lived(s, i), s.step) * strength);
  },

  C_OP_VectorNoise(def) {
    const field = def.m_nFieldOutput ?? FIELD.color, scale = def.m_fl4NoiseScale ?? 0.1;
    const low = def.m_vecOutputMin ?? ZERO, high = def.m_vecOutputMax ?? ONE;
    const shifts = [[0, 0, 0], [100000.5, 300000.25, 9000001], [210000.75, 610001, 18100001]];
    return (s, strength) => {
      const at = s.vector(POSITION), out = s.vector(field), old = s.vector(PREVIOUS);
      const time = (def.m_flNoiseAnimationTimeScale ?? 0) * s.age;
      for (let i = 0; i < s.count; i++) {
        get(at, i, a);
        for (let k = 0, j = 3 * i; k < 3; k++, j++) {
          const [x, y, z] = shifts[k];
          const sample = noise.value(a[0] * scale + time + x, a[1] * scale + y, a[2] * scale + z);
          const value = mix(low[k], high[k], (sample + 1) / 2);
          if (!def.m_bAdditive) out[j] = value;
          else {
            out[j] += value * s.step * strength;
            if (field === POSITION) old[j] += value * s.step * strength;
          }
        }
      }
    };
  },
};

/** Forces: each adds to three numbers per particle, in units a second squared. */
export const FORCES = {
  C_OP_AttractToControlPoint(def) {
    const much = number(def.m_fForceAmount, 100), near = number(def.m_fMinimumDistance), power = def.m_fFalloffPower ?? 2;
    const from = transform(def.m_TransformInput), scale = def.m_vecComponentScale ?? ONE;
    return (s, strength, out) => {
      const target = from(s)?.position ?? ZERO, at = s.vector(POSITION);
      for (let i = 0; i < s.count; i++) {
        for (let k = 0; k < 3; k++) a[k] = at[3 * i + k] - target[k];
        let far = length(a);
        if (far < near(s, i)) far = 1;
        if (far <= 1e-7) continue;
        const force = (much(s, i) / far) * Math.pow(far, -power) * strength;
        for (let k = 0; k < 3; k++) out[3 * i + k] -= a[k] * force * scale[k];
      }
    };
  },

  C_OP_CurlNoiseForce(def) {
    const often = vector(def.m_vecNoiseFreq, [0.02, 0.02, 0.02]), scale = vector(def.m_vecNoiseScale, [1000, 1000, 1000]);
    const offset = vector(def.m_vecOffset), rate = vector(def.m_vecOffsetRate);
    const swirls = def.m_nNoiseType === "PARTICLE_DIR_NOISE_CURL", d = [0, 0, 0];
    return (s, strength, out) => {
      const at = s.vector(POSITION);
      for (let i = 0; i < s.count; i++) {
        offset(s, i, a);
        rate(s, i, b);
        often(s, i, c);
        for (let k = 0; k < 3; k++) a[k] += s.age * b[k] + at[3 * i + k] * c[k];
        (swirls ? noise.curl : noise.valueVector)(a[0], a[1], a[2], b);
        scale(s, i, d);
        for (let k = 0; k < 3; k++) out[3 * i + k] += b[k] * d[k] * strength;
      }
    };
  },

  // Wind comes from the map in the game; without any this force does nothing.
  C_OP_ExternalWindForce: () => () => {},

  C_OP_LocalAccelerationForce(def) {
    const push = vector(def.m_vecAccel), point = def.m_nCP ?? 0, scaled = def.m_nScaleCP ?? -1;
    return (s, strength, out) => {
      push(s, -1, a);
      if (scaled >= 0) for (let k = 0; k < 3; k++) a[k] *= s.point(scaled).position[k];
      if (point >= 0) turn(a, s.point(point), a);
      for (let i = 0; i < s.count; i++) for (let k = 0; k < 3; k++) out[3 * i + k] += a[k];
    };
  },

  C_OP_PerParticleForce(def) {
    const push = vector(def.m_vForce), scale = number(def.m_flForceScale, 1), point = def.m_nCP ?? -1;
    return (s, strength, out) => {
      for (let i = 0; i < s.count; i++) {
        push(s, i, a);
        if (point >= 0) turn(a, s.point(point), a);
        const much = scale(s, i) * strength;
        for (let k = 0; k < 3; k++) out[3 * i + k] += a[k] * much;
      }
    };
  },

  C_OP_RandomForce(def) {
    const low = def.m_MinForce ?? ZERO, high = def.m_MaxForce ?? ZERO;
    return (s, strength, out) => {
      for (let i = 0; i < 3 * s.count; i++) out[i] += mix(low[i % 3], high[i % 3], s.random.next()) * strength;
    };
  },

  C_OP_TimeVaryingForce(def) {
    const first = def.m_StartingForce ?? ZERO, last = def.m_EndingForce ?? ZERO;
    const start = def.m_flStartLerpTime ?? 0, end = def.m_flEndLerpTime ?? 10;
    return (s, strength, out) => {
      for (let i = 0; i < s.count; i++) {
        const t = remap(lived(s, i), start, end, 0, 1);
        for (let k = 0; k < 3; k++) out[3 * i + k] += mix(first[k], last[k], t) * strength;
      }
    };
  },

  C_OP_TurbulenceForce(def) {
    const layers = [0, 1, 2, 3].map((n) => [
      def[`m_flNoiseCoordScale${n}`] ?? (n ? 0 : 1),
      def[`m_vecNoiseAmount${n}`] ?? [0.5 ** n, 0.5 ** n, 0.5 ** n],
    ]);
    return (s, strength, out) => {
      const at = s.vector(POSITION);
      for (let i = 0, j = 0; i < s.count; i++, j += 3) {
        for (const [scale, much] of layers) {
          noise.valueVector(at[j] * scale, at[j + 1] * scale, at[j + 2] * scale, a);
          for (let k = 0; k < 3; k++) out[j + k] += a[k] * much[k];
        }
      }
    };
  },

  C_OP_TwistAroundAxis(def) {
    return (s, strength, out) => {
      const point = s.point(def.m_nControlPointNumber ?? 0), at = s.vector(POSITION);
      const axis = normalize([...(def.m_TwistAxis ?? [0, 0, 1])]);
      if (def.m_bLocalSpace) turn(axis, point, axis);
      for (let i = 0; i < s.count; i++) {
        for (let k = 0; k < 3; k++) a[k] = at[3 * i + k] - point.position[k];
        normalize(a);
        cross(a, axis, b);
        for (let k = 0; k < 3; k++) out[3 * i + k] += b[k] * (def.m_fForceAmount ?? 0) * strength;
      }
    };
  },
};

/** Constraints: each moves particles back where they may be, and says whether it did. */
export const CONSTRAINTS = {
  C_OP_ConstrainDistance(def) {
    const near = number(def.m_fMinDistance), far = number(def.m_fMaxDistance, 100), offset = vector(def.m_CenterOffset);
    const from = transform(def.m_nControlPointNumber);
    return (s) => {
      const point = def.m_bGlobalCenter ? null : from(s), { now: at, last } = s.field(POSITION), born = s.scalar(FIELD.born), least = near(s, -1), most = far(s, -1);
      offset(s, -1, a);
      if (point) {
        turn(a, point, a);
        for (let k = 0; k < 3; k++) a[k] += point.position[k];
      }
      let moved = false;
      for (let i = 0; i < s.count; i++) {
        for (let k = 0; k < 3; k++) b[k] = at[3 * i + k] - a[k];
        const distance = length(b), target = distance < least ? least : most >= 0 && distance > most ? most : distance;
        if (target === distance || !distance) continue;
        for (let k = 0; k < 3; k++) at[3 * i + k] = a[k] + (b[k] * target) / distance;
        // This is what gives some particles their place at all: nobody is to see them come from the middle of the map.
        if (last && born[i] >= s.shown) last.set(at.subarray(3 * i, 3 * i + 3), 3 * i);
        moved = true;
      }
      return moved;
    };
  },

  C_OP_WorldTraceConstraint(def) {
    const bounce = number(def.m_flBounceAmount), slide = number(def.m_flSlideAmount), scatter = number(def.m_flRandomDirScale);
    const wide = number(def.m_flRadiusScale, 1), stop = number(def.m_flStopSpeed, -1), stick = def.m_nStickOnCollisionField ?? FIELD.none;
    const slowest = def.m_flMinSpeed ?? -1;
    const run = (s) => {
      const now = s.vector(POSITION), old = s.vector(PREVIOUS), life = s.scalar(LIFE);
      const stuck = stick === FIELD.none ? null : s.vector(stick);
      let any = false;
      for (let i = 0; i < s.count; i++) {
        if (stuck && (stuck[3 * i] || stuck[3 * i + 1] || stuck[3 * i + 2])) {
          get(stuck, i, a);
          put(now, i, a);
          put(old, i, a);
          continue;
        }
        get(old, i, a);
        for (let k = 0; k < 3; k++) b[k] = now[3 * i + k] - a[k];
        const step = length(b);
        if (step * step <= 1e-7) continue;
        const half = (s.scalar(RADIUS)[i] * wide(s, i)) / 2;
        const hit = s.trace(a, b.map((part, k) => a[k] + part + (part / step) * half));
        if (!hit) continue;
        any = true;
        const { fraction, normal } = hit, slow = slowest >= 0 && step < slowest * s.step;
        const contact = a.map((at, k) => at + b[k] * fraction);
        if (def.m_bKillonContact) {
          if (slowest < 0 || slow) life[i] = 0;
          put(now, i, contact);
          put(old, i, contact);
          continue;
        }
        if (slow) life[i] = 0;
        const back = bounce(s, i), along = slide(s, i), wild = scatter(s, i), into = dot(b, normal);
        for (let k = 0; k < 3; k++) c[k] = (b[k] - 2 * into * normal[k]) / step;
        if (wild > 0) {
          s.random.ball(a);
          for (let k = 0; k < 3; k++) c[k] += a[k] * wild;
          normalize(c);
        }
        const pace = def.m_bDecayBounce ? step : 1;
        for (let k = 0; k < 3; k++) {
          const out = c[k] * pace * back + (b[k] - into * normal[k]) * along;
          now[3 * i + k] = contact[k] + out * Math.max(0, 1 - fraction);
          old[3 * i + k] = now[3 * i + k] - out;
          a[k] = out;
        }
        const least = stop(s, i) * s.step, rests = stick !== FIELD.none && (least < 0 || length(a) < least);
        if (rests) put(stuck, i, get(now, i, a));
        if (def.m_bSetNormal && (rests || stick === FIELD.none)) put(s.vector(NORMAL), i, normal);
      }
      return any;
    };
    // Bouncing and sliding come after every other constraint has settled.
    run.last = bounce.literal !== 0 || slide.literal !== 0;
    return run;
  },
};

/** Run at the start of each step, before particles are made. */
export const BEFORE = {
  C_OP_ChooseRandomChildrenInGroup(def) {
    const count = number(def.m_flNumberOfChildren, 1);
    let done = false;
    const run = (s) => {
      if (done || !s.emitting) return;
      done = true;
      const waiting = s.children.filter((child) => child.group === (def.m_nChildGroupID ?? 1));
      for (let left = count(s, -1); left > 0 && waiting.length; left--) {
        waiting.splice(s.random.index(waiting.length), 1)[0].age = 0;
      }
    };
    run.holds = def.m_nChildGroupID ?? 1;
    return run;
  },

  C_OP_DistanceBetweenCPsToCP(def) {
    let done = false;
    return (s) => {
      if (done) return;
      done = def.m_bSetOnce ?? false;
      const p = s.point(def.m_nStartCP ?? 0).position, q = s.point(def.m_nEndCP ?? 1).position;
      const far = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
      const point = s.point(def.m_nOutputCP ?? 2), value = [...point.position];
      value[def.m_nOutputCPField ?? 0] =
        remap(far, def.m_flInputMin ?? 0, def.m_flInputMax ?? 128, def.m_flOutputMin ?? 0, def.m_flOutputMax ?? 1);
      point.move(value);
    };
  },

  C_OP_EnableChildrenFromParentParticleCount(def) {
    const most = number(def.m_nNumChildrenToEnable, -1), first = def.m_nFirstChild ?? 0, group = def.m_nChildGroupID ?? 0;
    let running = 0;
    const run = (s) => {
      const cap = Math.trunc(most(s, -1));
      let target = Math.min(s.count - first, s.children.length);
      if (cap >= 0) target = Math.min(target, cap);
      s.children.filter((child) => child.group === group).forEach((child, i) => {
        if (i >= first && running < target && child.age < 0) {
          child.age = 0;
          running++;
        }
      });
    };
    run.holds = group;
    return run;
  },

  C_OP_SetControlPointOrientation(def) {
    let done = false;
    return (s) => {
      if (done) return;
      done = def.m_bSetOnce ?? false;
      const low = def.m_vecRotation ?? ZERO, high = def.m_vecRotationB ?? ZERO;
      const turned = angles(low.map((part, k) => (def.m_bRandomize ? mix(part, high[k], s.random.next()) : part)));
      const head = s.point(def.m_nHeadLocation ?? 0);
      if (!def.m_bUseWorldLocation) for (const side of ["forward", "left", "up"]) turn(turned[side], head, turned[side]);
      s.point(def.m_nCP ?? 1).face(turned);
    };
  },

  C_OP_SetControlPointPositions(def) {
    const usual = [[128, 0, 0], [0, 128, 0], [-128, 0, 0], [0, -128, 0]];
    let done = false;
    return (s) => {
      if (done) return;
      done = def.m_bSetOnce ?? false;
      const head = s.point(def.m_nHeadLocation ?? 0);
      usual.forEach((at, n) => {
        const point = s.point(def[`m_nCP${n + 1}`] ?? n + 1);
        const place = [...(def[`m_vecCP${n + 1}Pos`] ?? at)];
        if (!def.m_bUseWorldLocation) {
          turn(place, head, place);
          for (let k = 0; k < 3; k++) place[k] += head.position[k];
          if (def.m_bOrient) point.face(head);
        }
        point.move(place);
      });
    };
  },

  C_OP_SetControlPointToPlayer(def) {
    return (s) => {
      const { position, turned } = s.viewer, more = def.m_vecCP1Pos ?? ZERO, point = s.point(def.m_nCP1 ?? 1);
      point.move(position.map((at, k) => at + more[k]));
      if (def.m_bOrientToEyes) point.face(turned);
    };
  },

  C_OP_SetSingleControlPointPosition(def) {
    const value = vector(def.m_vecCP1Pos, [128, 0, 0]), from = transform(def.m_transformInput);
    let done = false;
    return (s) => {
      if (done) return;
      done = def.m_bSetOnce ?? false;
      value(s, -1, a);
      const point = from(s);
      if (point) {
        turn(a, point, a);
        for (let k = 0; k < 3; k++) a[k] += point.position[k];
      }
      s.point(def.m_nCP1 ?? 1).move(a);
    };
  },

  C_OP_StopAfterCPDuration(def) {
    const duration = number(def.m_flDuration, 1);
    return (s) => {
      if (s.emitting && s.age > duration(s, -1)) s.stop(def.m_bDestroyImmediately ?? false, def.m_bPlayEndCap ?? true);
    };
  },
};
