// The numbered values a particle carries, and how a new value joins the one that is there.

export const FIELD = {
  position: 0,
  life: 1,
  previous: 2,
  radius: 3,
  roll: 4,
  rollSpeed: 5,
  color: 6,
  alpha: 7,
  born: 8,
  sequence: 9,
  trail: 10,
  id: 11,
  yaw: 12,
  sequence2: 13,
  hitbox: 15,
  alpha2: 16,
  scratchVector: 17,
  scratch: 18,
  none: 19,
  pitch: 20,
  normal: 21,
  glowColor: 22,
  glowAlpha: 23,
  scratch1: 26,
  scratch2: 27,
  scratchVector2: 30,
  parentIndex: 33,
  force: 34,
  extra1: 39,
  extra2: 40,
  parentId: 46,
};

const VECTORS = new Set([0, 2, 6, 15, 17, 21, 22, 30, 32, 41, 42, 43, 48]);
const WHOLE = new Set([11, 14, 33, 44, 45, 46, 47]);

export const isVector = (field) => VECTORS.has(field);
export const isWhole = (field) => WHOLE.has(field);
export const isAngle = (field) => field === 4 || field === 5 || field === 12 || field === 20;
export const isTurn = (field) => field === 4 || field === 12 || field === 20;
export const isAlpha = (field) => field === FIELD.alpha || field === FIELD.alpha2;

/** The lowest and highest value a field may take. */
export function range(field) {
  if (isAlpha(field)) return [0, 1];
  if (field === FIELD.radius || field === FIELD.trail) return [0, Infinity];
  return [-Infinity, Infinity];
}

/** How a set method joins a value with the first and the current one. */
export function setter(method = "PARTICLE_SET_REPLACE_VALUE") {
  switch (method) {
    case "PARTICLE_SET_SCALE_INITIAL_VALUE":
      return (value, first) => value * first;
    case "PARTICLE_SET_ADD_TO_INITIAL_VALUE":
      return (value, first) => value + first;
    case "PARTICLE_SET_SCALE_CURRENT_VALUE":
      return (value, first, now) => value * now;
    case "PARTICLE_SET_ADD_TO_CURRENT_VALUE":
      return (value, first, now) => value + now;
    case "PARTICLE_SET_RAMP_CURRENT_VALUE":
      return (value, first, now, step) => now + value * step;
    default:
      return (value) => value;
  }
}

export const isScaling = (method) =>
  method === "PARTICLE_SET_SCALE_INITIAL_VALUE" || method === "PARTICLE_SET_SCALE_CURRENT_VALUE";
