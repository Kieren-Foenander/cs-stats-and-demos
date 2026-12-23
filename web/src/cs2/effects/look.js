// What a system's particles look like at a moment: where the corners of every card go and how it is painted.
// After ValveResourceFormat's RenderSprites, RenderTrails and RenderRopes (MIT).

import { ROPE, SPRITE, TRAIL } from "./cards.js";
import { FIELD } from "./fields.js";
import { clamp, mix, number, remap, unit, vector } from "./inputs.js";
import { strength } from "./system.js";
import { cross, dot, length, normalize, spin } from "./vectors.js";

const MANUAL_FRAME = 38, RANDOM_SLOT = 235;
export const KINDS = { C_OP_RenderSprites: SPRITE, C_OP_RenderTrails: TRAIL, C_OP_RenderRopes: ROPE };
/** Numbers a card takes; a rope's cards have four corners of this size. */
export const STRIDE = { [SPRITE]: 26, [TRAIL]: 27, [ROPE]: 26 };
const MOST_CUTS = 128;

const kind = (value, prefix) => (value ?? "").replace(prefix, "");
const Z = [0, 0, 1], X = [1, 0, 0];

/** One renderer of one running system. `rows` maps sequence numbers to where the picture's sheet has them. */
export class Look {
  constructor(def, system, rows) {
    Object.assign(this, { def, system, rows, kind: KINDS[def._class] });
    this.running = strength(def, system.random);
    const n = (key, fallback) => number(def[key], fallback);
    this.scale = { radius: n("m_flRadiusScale", 1), alpha: n("m_flAlphaScale", 1), roll: n("m_flRollScale", 1), color: vector(def.m_vecColorScale, [1, 1, 1]) };
    this.adds = def.m_nColorBlendType === "PARTICLE_COLOR_BLEND_ADD";
    this.alpha2 = def.m_nAlpha2Field ?? FIELD.alpha2;
    this.facing = kind(def.m_nOrientationType, "PARTICLE_ORIENTATION_");
    this.visibility = def.VisibilityInputs;
    this.ages = kind(def.m_nAnimationType, "ANIMATION_TYPE_");
    // Sprites of older systems always play by age.
    if (this.kind === SPRITE && (system.def.m_nBehaviorVersion ?? 12) < 10) this.ages = "";
    this.sorted = (def.m_nSortMethod ?? "PARTICLE_SORTING_NEAREST") === "PARTICLE_SORTING_NEAREST" || this.kind === TRAIL;
    this.override = n("m_nSequenceOverride", -1);
    if (this.kind !== SPRITE) this.sees = (system.def.m_nBehaviorVersion ?? 12) >= 11;
    if (this.kind === TRAIL) {
      this.taper = [n("m_flRadiusHeadTaper", 1), n("m_flRadiusTaper", 1)];
      this.ends = [n("m_flHeadAlphaScale", 1), n("m_flTailAlphaScale", 1)];
      this.from = def.m_nPrevPntSource ?? FIELD.previous;
    }
    if (this.kind === ROPE) {
      this.along = { size: n("m_flTextureVWorldSize", 10), pace: n("m_flTextureVScrollRate", 0), offset: n("m_flTextureVOffset", 0) };
      this.rope = [0, 1];
    }
  }

  /** How much of the system a control point's place lets through. */
  visible(eye, ahead) {
    const inputs = this.visibility;
    if (!inputs || (inputs.m_nCPin ?? -1) < 0) return [1, 1];
    const { m_flInputMin: a = 0, m_flInputMax: b = 1, m_flDotInputMin: c = 0, m_flDotInputMax: d = 0, m_flDistanceInputMin: e = 0, m_flDistanceInputMax: f = 0 } = inputs;
    const point = this.system.point(inputs.m_nCPin), to = point.position.map((part, k) => part - eye[k]);
    let much = a === b ? 1 : remap(inputs.m_flProxyRadius ?? 1, a, b, 0, 1);
    const far = length(to);
    normalize(to);
    if (c !== d) much *= remap(dot(inputs.m_bDotCameraAngles ? ahead : to, inputs.m_bDotCPAngles ?? true ? point.forward : to.map((part) => -part)), c, d, 0, 1);
    if (e !== f) much *= remap(far, e, f, 0, 1);
    return [mix(inputs.m_flAlphaScaleMin ?? 0, inputs.m_flAlphaScaleMax ?? 1, much), mix(inputs.m_flRadiusScaleMin ?? 1, inputs.m_flRadiusScaleMax ?? 1, much)];
  }

  /**
   * Fills `out(cards)` with cards as they are `share` of the way through the running step, seen by
   * `view` = {eye, ahead, right, up, zoom}. Returns how many there are.
   */
  cards(view, share, out) {
    const s = this.system, { count } = s;
    if (!count || this.running(s) <= 0) return 0;
    // Asking for a number here must not change what the system does next.
    const { asked, offset } = s.random;
    s.random.offset = 0;
    const [seen, wide] = this.kind === SPRITE || this.sees ? this.visible(view.eye, view.ahead) : [1, 1];
    const scales = { radius: this.scale.radius(s, -1) * wide, alpha: this.scale.alpha(s, -1), seen, roll: this.scale.roll(s, -1), color: this.scale.color(s, -1, []) };
    const made = scales.radius === 0 || scales.alpha === 0 ? 0 : this.kind === SPRITE ? this.sprites(view, share, scales, out) : this.kind === TRAIL ? this.trails(view, share, scales, out) : this.ropes(view, share, scales, out);
    Object.assign(s.random, { asked, offset });
    return made;
  }

  /** Reads a field, blended where it is drawn between two steps. */
  read(field, share) {
    const { now, last } = this.system.field(field);
    return last && share < 1 ? (at) => last[at] + (now[at] - last[at]) * share : (at) => now[at];
  }

  /** What every kind of card needs to know about its particles. */
  common(share, scales) {
    const s = this.system, { adds } = this, [r, g, b] = scales.color;
    const color = this.read(FIELD.color, share), alpha = this.read(FIELD.alpha, share);
    const second = this.alpha2 === FIELD.none || this.alpha2 < 0 ? () => 1 : this.read(this.alpha2, share);
    const tint = [r, g, b];
    const part = (value, k) => unit(adds ? unit(value) + tint[k] : unit(value) * tint[k]);
    // The time shown, and nothing that is only made later in the step.
    const time = s.step ? mix(s.shown, s.age, share) : s.age;
    const born = s.scalar(FIELD.born), life = s.scalar(FIELD.life), ids = s.scalar(FIELD.id), manual = this.ages === "MANUAL_FRAMES" && s.scalar(MANUAL_FRAME);
    return {
      time, born,
      hidden: (i) => born[i] > time + 1e-6 && s.shown > 0,
      paint: (i, to, at) => {
        to[at] = part(color(3 * i), 0);
        to[at + 1] = part(color(3 * i + 1), 1);
        to[at + 2] = part(color(3 * i + 2), 2);
        return (to[at + 3] = unit(unit(alpha(i) * second(i) * scales.seen) * scales.alpha));
      },
      sheetAge: (i) => {
        if (manual) return manual[i];
        const age = Math.max(0, time - born[i]);
        return this.ages === "FIT_LIFETIME" ? (life[i] > 0 ? age / life[i] : 0) : age;
      },
      random: (i) => s.random.of(ids[i], RANDOM_SLOT),
      extra: [s.scalar(FIELD.extra1), s.scalar(FIELD.extra2)],
      sequence: (value) => {
        const number = Math.round(value);
        return this.def.m_bSequenceNumbersAreRawSequenceIndices || !this.rows?.count ? number : (this.rows.order.get(number) ?? 0);
      },
    };
  }

  /** Indices from the farthest to the nearest, or the newest first. */
  order(position, eye) {
    const { count } = this.system;
    if (!this.sorted || count < 2) return Array.from({ length: count }, (_, i) => count - 1 - i);
    const far = Array.from({ length: count }, (_, i) => (position(3 * i) - eye[0]) ** 2 + (position(3 * i + 1) - eye[1]) ** 2 + (position(3 * i + 2) - eye[2]) ** 2);
    return far.map((_, i) => i).sort((a, b) => far[b] - far[a] || a - b);
  }

  towards(position, eye) {
    const bias = this.visibility?.m_flCameraBias ?? 0;
    if (!bias) return position;
    const way = normalize([eye[0] - position[0], eye[1] - position[1], eye[2] - position[2]]);
    return position.map((part, k) => part + way[k] * bias);
  }

  sprites({ eye, ahead, right, up }, share, scales, out) {
    const s = this.system, { facing } = this, to = out(s.count);
    const position = this.read(FIELD.position, share), radius = this.read(FIELD.radius, share), rolls = this.read(FIELD.roll, share), yaws = this.read(FIELD.yaw, share);
    const pitches = s.scalar(FIELD.pitch), normals = s.vector(FIELD.normal), first = s.scalar(FIELD.sequence), second = s.scalar(FIELD.sequence2);
    const { hidden, paint, sheetAge, random, extra, sequence } = this.common(share, scales);
    const aligned = facing === "ALIGN_TO_PARTICLE_NORMAL" || facing === "SCREENALIGN_TO_PARTICLE_NORMAL";
    const flat = aligned && !this.def.m_bUseYawWithNormalAligned;
    const asked = Math.trunc(this.override(s, -1)), forced = asked === -1 || !this.rows?.count ? -1 : (this.rows.order.get(asked) ?? 0);
    let at = 0;
    for (const i of this.order(position, eye)) {
      if (hidden(i)) continue;
      if (paint(i, to, at + 9) < 1 / 255) continue;
      const roll = rolls(i) * scales.roll, yaw = flat ? 0 : yaws(i), c = Math.cos(roll), n = Math.sin(roll);
      const normal = [normals[3 * i], normals[3 * i + 1], normals[3 * i + 2]];
      let across = right, along = up;
      if (facing === "SCREEN_Z_ALIGNED") [across, along] = [cross(Z, ahead, []), Z];
      else if (facing === "WORLD_Z_ALIGNED") [across, along] = [[0, -1, 0], X];
      else if (facing === "ALIGN_TO_PARTICLE_NORMAL") {
        along = normalize(cross(normal, Math.abs(normal[2]) > 0.1 ? [0, -1, 0] : Z, []));
        across = cross(along, normal, []);
      } else if (facing === "SCREENALIGN_TO_PARTICLE_NORMAL") {
        const way = normalize([...normal]), side = cross(way, ahead, []);
        if (dot(side, side) > 1e-6) [across, along] = [way, normalize(side)];
      }
      let u, v;
      if (facing === "FULL_3AXIS_ROTATION") {
        const [sp, cp, sy, cy] = [Math.sin(pitches[i]), Math.cos(pitches[i]), Math.sin(yaw), Math.cos(yaw)];
        u = [cp * cy, cp * sy, -sp];
        v = [n * sp * cy - c * sy, n * sp * sy + c * cy, n * cp];
      } else {
        u = [0, 1, 2].map((k) => across[k] * c + along[k] * n);
        v = [0, 1, 2].map((k) => along[k] * c - across[k] * n);
        if (yaw && dot(v, v) > 1e-6) spin(u, normalize([...v]), yaw);
      }
      const place = this.towards([position(3 * i), position(3 * i + 1), position(3 * i + 2)], eye);
      for (let k = 0; k < 3; k++) {
        to[at + k] = place[k];
        to[at + 3 + k] = u[k];
        to[at + 6 + k] = v[k];
        to[at + 23 + k] = normal[k];
      }
      to[at + 13] = random(i);
      to[at + 14] = extra[0][i];
      to[at + 15] = sheetAge(i);
      to[at + 16] = extra[1][i];
      to[at + 17] = forced >= 0 ? forced : sequence(first[i]);
      to[at + 18] = forced >= 0 ? forced : sequence(second[i]);
      to[at + 19] = roll;
      to[at + 20] = yaw;
      to[at + 21] = pitches[i];
      to[at + 22] = radius(i) * scales.radius;
      at += STRIDE[SPRITE];
    }
    return at / STRIDE[SPRITE];
  }

  trails({ eye }, share, scales, out) {
    const s = this.system, { def, facing } = this, to = out(s.count);
    const { m_flMaxLength: longest = 2000, m_flMinLength: shortest = 0, m_flLengthScale: stretch = 1, m_flLengthFadeInTime: grows = 0, m_flConstrainRadiusToLengthRatio: slim = 1, m_flForwardShift: shift = 0 } = def;
    const verlet = this.from === FIELD.previous;
    const position = this.read(FIELD.position, share), radius = this.read(FIELD.radius, share), now = s.vector(FIELD.position), before = s.vector(this.from < 0 ? FIELD.previous : this.from);
    const normals = s.vector(FIELD.normal), lengths = s.scalar(FIELD.trail), first = s.scalar(FIELD.sequence);
    const { time, born, hidden, paint, sheetAge, random, extra, sequence } = this.common(share, scales);
    const flips = def.m_bFlipUVBasedOnPitchYaw && [s.scalar(FIELD.yaw), s.scalar(FIELD.pitch)];
    const cuts = [def.m_nHorizCropField, def.m_nVertCropField].map((field) => (field === undefined || field < 0 || field === FIELD.none ? null : s.scalar(field)));
    const crop = (list, i) => (list ? 1 - Math.floor(unit(list[i] * 0.5) * 255) / 255 : 1);
    const perSecond = def.m_bIgnoreDT || !verlet || !s.step ? 1 : 1 / s.step;
    const wide = scales.radius < 0 ? 1 : scales.radius;
    let at = 0;
    for (const i of this.order(position, eye)) {
      if (hidden(i)) continue;
      const place = this.towards([position(3 * i), position(3 * i + 1), position(3 * i + 2)], eye);
      // Its speed is that of the whole step, wherever in it this is.
      const way = [0, 1, 2].map((k) => before[3 * i + k] - (verlet ? now[3 * i + k] : place[k]));
      const far = Math.max(length(way), 1.1920929e-7);
      for (let k = 0; k < 3; k++) way[k] /= far;
      let long = stretch * lengths[i] * far * perSecond * Math.min(1, (time - born[i]) / Math.max(grows, 1e-9));
      long = Math.max(shortest, Math.min(longest, long));
      const thick = Math.min(radius(i) * wide, slim * long);
      const alpha = paint(i, to, at + 4);
      const normal = [normals[3 * i], normals[3 * i + 1], normals[3 * i + 2]];
      const plane = facing === "ALIGN_TO_PARTICLE_NORMAL" ? normal : facing === "WORLD_Z_ALIGNED" ? Z : [eye[0] - place[0], eye[1] - place[1], eye[2] - place[2]];
      const across = widthAxis(way, plane);
      for (let k = 0; k < 3; k++) {
        to[at + k] = place[k] + way[k] * long * (0.5 - shift);
        to[at + 10 + k] = across[k];
        to[at + 14 + k] = way[k] * long * 0.5;
        to[at + 24 + k] = (facing === "ALIGN_TO_PARTICLE_NORMAL" ? normal : way)[k];
      }
      to[at + 3] = unit(alpha * this.ends[1](s, i));
      to[at + 7] = unit(alpha * this.ends[0](s, i));
      to[at + 8] = crop(cuts[0], i) * (flips && flips[0][i] >= Math.PI ? -1 : 1);
      to[at + 9] = crop(cuts[1], i) * (flips && flips[1][i] >= Math.PI ? -1 : 1);
      to[at + 13] = thick * this.taper[0](s, i);
      to[at + 17] = thick * this.taper[1](s, i);
      to[at + 18] = random(i);
      to[at + 19] = extra[0][i];
      to[at + 20] = sheetAge(i);
      to[at + 21] = extra[1][i];
      to[at + 22] = sequence(first[i]);
      to[at + 23] = 0;
      at += STRIDE[TRAIL];
    }
    return at / STRIDE[TRAIL];
  }

  /** A band through all the particles in the order they were made. */
  ropes({ eye, zoom }, share, scales, out) {
    const s = this.system, { def, facing } = this;
    const position = this.read(FIELD.position, share), radius = this.read(FIELD.radius, share);
    const { hidden, paint, extra } = this.common(share, scales);
    const normals = s.vector(def.m_nVectorFieldForOrientation ?? FIELD.normal), [rolls, yaws, pitches] = [FIELD.roll, FIELD.yaw, FIELD.pitch].map((field) => s.scalar(field));
    const nodes = [];
    for (let i = 0; i < s.count; i++) {
      if (hidden(i)) continue;
      const color = [0, 0, 0, 0];
      paint(i, color, 0);
      color[3] = unit(color[3] * scales.alpha * scales.seen);
      nodes.push({ i, at: [position(3 * i), position(3 * i + 1), position(3 * i + 2)], radius: radius(i) * scales.radius, color, normal: [normals[3 * i], normals[3 * i + 1], normals[3 * i + 2]] });
    }
    if (def.m_bReverseOrder) nodes.reverse();
    if (nodes.length < 2) return 0;
    const parts = def.m_bClosedLoop ? nodes.length : nodes.length - 1, cuts = this.cuts(nodes, eye, zoom), to = out(parts * cuts);
    const size = this.along.size(s, -1);
    this.rope = [this.along.offset(s, -1), 1 / Math.max(1.1920929e-7, size)];
    const pick = (index) => (def.m_bClosedLoop ? nodes[(index + nodes.length) % nodes.length] : nodes[clamp(index, 0, nodes.length - 1)]);
    let done = this.along.pace(s, -1) * s.age, quads = 0, strip = null;
    for (let part = 0; part < parts; part++) {
      const [n0, n1, n2, n3] = [-1, 0, 1, 2].map((step) => pick(part + step));
      const long = Math.hypot(n1.at[0] - n2.at[0], n1.at[1] - n2.at[1], n1.at[2] - n2.at[2]);
      const [start, end] = this.rows?.count ? [0, 0] : [done, done + long];
      done += long;
      if (!long) {
        strip = null;
        continue;
      }
      const sample = (t) => {
        const at = [0, 1, 2].map((k) => curved(n0.at[k], n1.at[k], n2.at[k], n3.at[k], t));
        const way = normalize([0, 1, 2].map((k) => slope(n0.at[k], n1.at[k], n2.at[k], n3.at[k], t)));
        if (!length(way)) way[0] = 1;
        const normal = n1.normal.map((value, k) => mix(value, n2.normal[k], t)), aligned = facing === "ALIGN_TO_PARTICLE_NORMAL";
        const across = widthAxis(way, aligned ? normal : facing === "WORLD_Z_ALIGNED" ? Z : at.map((value, k) => eye[k] - value));
        if (strip && dot(across, strip) < 0) for (let k = 0; k < 3; k++) across[k] = -across[k];
        strip = across;
        return { t, at, across, facing: aligned ? normal : way, radius: curved(n0.radius, n1.radius, n2.radius, n3.radius, t), color: n1.color.map((value, k) => mix(value, n2.color[k], t)) };
      };
      let from = sample(0);
      for (let cut = 1; cut <= cuts; cut++) {
        const next = sample(cut / cuts);
        [[from, -1], [next, -1], [from, 1], [next, 1]].forEach(([{ t, at, across, facing: faces, radius: thick, color }, side], corner) => {
          const o = (quads * 4 + corner) * STRIDE[ROPE];
          for (let k = 0; k < 3; k++) {
            to[o + k] = at[k] + across[k] * side * thick;
            to[o + 14 + k] = across[k] * side;
            to[o + 21 + k] = faces[k];
          }
          for (let k = 0; k < 4; k++) to[o + 3 + k] = color[k];
          to[o + 7] = 0;
          to[o + 8] = extra[0][n1.i];
          to[o + 9] = s.age;
          to[o + 10] = extra[1][n1.i];
          to[o + 11] = side;
          to[o + 12] = 1 - 2 * t;
          to[o + 13] = mix(start, end, t);
          to[o + 17] = rolls[n1.i];
          to[o + 18] = yaws[n1.i];
          to[o + 19] = pitches[n1.i];
          to[o + 20] = thick;
          to[o + 24] = n1.color[3];
          to[o + 25] = n1.radius;
        });
        quads++;
        from = next;
      }
    }
    return quads;
  }

  /** More pieces the more of the picture the rope takes. */
  cuts(nodes, eye, zoom) {
    const low = [0, 1, 2].map((k) => Math.min(...nodes.map(({ at }) => at[k]))), high = [0, 1, 2].map((k) => Math.max(...nodes.map(({ at }) => at[k])));
    const size = Math.hypot(...low.map((value, k) => high[k] - value)), far = Math.hypot(...low.map((value, k) => (value + high[k]) / 2 - eye[k]));
    const cover = size > far ? 1 : unit((size * zoom) / far);
    const wanted = Math.trunc((Math.sqrt(cover) * 1024) / nodes.length * (this.def.m_flTessScale ?? 1) * 0.1);
    const cuts = clamp(Math.max(this.def.m_nMinTesselation ?? 1, Math.min(wanted, this.def.m_nMaxTesselation ?? 128)), 1, MOST_CUTS);
    return cuts === 1 ? 1 : 2 ** Math.ceil(Math.log2(cuts));
  }
}

function widthAxis(way, plane) {
  const across = cross(way, plane, []);
  if (dot(across, across) > 1e-6) return normalize(across);
  normalize(cross(way, Math.abs(way[2]) < 0.999 ? Z : X, across));
  return length(across) ? across : [...X];
}

const curved = (a, b, c, d, t) => 0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t * t * t);
const slope = (a, b, c, d, t) => 0.5 * (c - a + (4 * a - 10 * b + 8 * c - 2 * d) * t + (9 * b - 3 * a - 9 * c + 3 * d) * t * t);
