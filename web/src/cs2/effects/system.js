// One running particle system and its children, after ValveResourceFormat's ParticleSystemSimulation (MIT).
//
// Everything a system does follows from its definition, its seed and its control points, one fixed step after
// another, so the same moment of an effect always looks the same.

import { FIELD, isVector } from "./fields.js";
import { mix, number, Random, unit } from "./inputs.js";
import { BEFORE, CONSTRAINTS, FORCES, OPERATORS, ORPHAN } from "./operate.js";
import { EMITTERS, INITIALIZERS } from "./spawn.js";

/** Steps a second: one for every tick of the game. */
export const RATE = 64;

/** What is blended between two steps when a moment between them is drawn. */
const BLENDED = [FIELD.position, FIELD.radius, FIELD.roll, FIELD.yaw, FIELD.color, FIELD.alpha];

const missing = new Set();
function make(kinds, def) {
  const kind = kinds[def._class];
  if (!kind && !missing.has(def._class)) {
    missing.add(def._class);
    console.warn(`particles: ${def._class} is not known and does nothing`);
  }
  return kind?.(def);
}

/** How strongly a function runs now: faded in and out over the system's age, and off outside its phase. */
export function strength(def, seed) {
  const input = number(def.m_flOpStrength, 1), phase = def.m_nOpEndCapState ?? "PARTICLE_ENDCAP_ALWAYS_ON";
  const inStart = def.m_flOpStartFadeInTime ?? 0, inEnd = Math.max(def.m_flOpEndFadeInTime ?? 0, inStart);
  const over = def.m_flOpEndFadeOutTime ?? 0, outStart = Math.max(def.m_flOpStartFadeOutTime ?? 0, inEnd);
  const outEnd = Math.max(over, outStart), period = def.m_flOpFadeOscillatePeriod ?? 0;
  const plain = !inStart && !inEnd && !outStart && !outEnd;
  const drawn = (key, low, high) => (key ? mix(low, high, seed.at(key)) : null);
  const later = drawn(def.m_nOpTimeOffsetSeed, def.m_flOpTimeOffsetMin ?? 0, def.m_flOpTimeOffsetMax ?? 0) ?? 0;
  const pace = 1 / Math.max(1e-4, drawn(def.m_nOpTimeScaleSeed, def.m_flOpTimeScaleMin ?? 1, def.m_flOpTimeScaleMax ?? 1) ?? 1);
  return (s) => {
    if (phase !== "PARTICLE_ENDCAP_ALWAYS_ON" && s.ending !== (phase === "PARTICLE_ENDCAP_ENDCAP_ON")) return 0;
    const much = input(s, -1);
    if (plain || much <= 0) return much;
    let time = period > 0 ? (s.age / period) % 1 : Math.max(0, s.age + later);
    if (time > inStart) time = inStart + pace * (time - inStart);
    if (time < inStart || (over > 0 && time > over)) return 0;
    let faded = 1;
    if (time < inEnd) faded = (time - inStart) / (inEnd - inStart);
    if (time > outStart && outEnd > outStart) faded = Math.min(faded, (outEnd - time) / (outEnd - outStart));
    return much * faded;
  };
}

/** A place, and the way it faces, that whoever starts an effect hands to it. */
class Point {
  constructor(system, index) {
    this.system = system;
    this.index = index;
    this.position = [0, 0, 0];
    this.forward = [1, 0, 0];
    this.left = [0, 1, 0];
    this.up = [0, 0, 1];
    this.changed = -1;
    this.record();
    this.between = [0, 0, 0];
  }

  /** Remembers where it is as where it was before the next step. */
  record() {
    this.before = [...this.position];
    this.turnedBefore = { forward: this.forward, left: this.left, up: this.up };
  }

  move(to) {
    const { position } = this;
    if (position[0] !== to[0] || position[1] !== to[1] || position[2] !== to[2]) {
      this.position = [to[0], to[1], to[2]];
      this.changed = Math.max(0, this.system.age);
    }
    for (const child of this.system.children) child.point(this.index).move(to);
  }

  face({ forward, left, up }) {
    [this.forward, this.left, this.up] = [[...forward], [...left], [...up]];
    this.changed = Math.max(0, this.system.age);
    for (const child of this.system.children) child.point(this.index).face(this);
  }

  /** Where it was at a moment of the running step. */
  at(system, time, out = this.between) {
    const { step, age } = system;
    const t = step ? unit((step - (age - time)) / step) : 1;
    for (let k = 0; k < 3; k++) out[k] = mix(this.before[k], this.position[k], t);
    return out;
  }
}

export class System {
  constructor(library, name, { parent = null, seed = 0, child = {} } = {}) {
    const def = library.systems[name];
    this.library = library;
    this.name = name;
    this.def = def;
    this.parent = parent;
    this.root = parent?.root ?? this;
    this.group = def.m_nGroupID ?? 0;
    this.random = new Random(seed);
    this.most = Math.max(1, def.m_nMaxParticles ?? 1000);
    this.closing = child.m_bEndCap ?? false;
    this.age = this.closing ? -Infinity : -(child.m_flDelay ?? 0) || 0;
    this.points = new Map();
    this.snapshots = new Map();
    this.constants = constants(def);
    this.fields = new Map();
    this.room = 0;
    this.count = 0;
    this.made = 0;
    this.nextId = 0;
    this.started = false;
    this.emitting = true;
    this.ending = false;
    this.endedAt = 0;
    this.step = 0;
    this.stepBefore = 0.05;
    this.frames = 0;
    this.spawning = false;
    this.spawned = 0;
    this.dead = new Set();
    // What whoever starts the effect hands over goes before the examples the definitions carry.
    this.given = new Map();
    if (def.m_hSnapshot) this.snapshots.set(def.m_nSnapshotControlPoint ?? 0, library.snapshot(def.m_hSnapshot));

    const all = (list, kinds) =>
      (list ?? []).flatMap((each, index) => {
        const run = make(kinds, each);
        return run ? [{ def: each, run, strength: strength(each, this.random), index }] : [];
      });
    this.emitters = all(def.m_Emitters, EMITTERS);
    this.initializers = all(def.m_Initializers, INITIALIZERS);
    this.operators = all(def.m_Operators, OPERATORS);
    this.forces = all(def.m_ForceGenerators, FORCES);
    this.constraints = all(def.m_Constraints, CONSTRAINTS);
    this.beforehand = all(def.m_PreEmissionOperators, BEFORE);
    this.children = [];
    (def.m_Children ?? []).forEach((each, slot) => {
      if (!library.systems[each.m_ChildRef]) return;
      this.children.push(new System(library, each.m_ChildRef, { parent: this, seed: seed + 129 * (slot + 1), child: each }));
    });
    for (const { run } of this.beforehand) {
      if (run.holds === undefined) continue;
      for (const other of this.children) if (other.group === run.holds) other.age = -Infinity;
    }
  }

  /** Every system of the tree. */
  *all() {
    yield this;
    for (const child of this.children) yield* child.all();
  }

  get viewer() {
    return this.root.watcher;
  }

  get worldTime() {
    return this.root.startedAt ?? 0;
  }

  get free() {
    return this.most - this.count;
  }

  get endingFor() {
    return this.ending ? this.age - this.endedAt : 0;
  }

  trace(from, to) {
    return this.root.collide?.(from, to) ?? null;
  }

  light(at) {
    return this.root.lighting?.(at) ?? [0.5, 0.5, 0.5];
  }

  point(index) {
    let point = this.points.get(index);
    if (!point) this.points.set(index, (point = new Point(this, index)));
    return point;
  }

  snapshot(point) {
    return this.root.given.get(point) ?? this.snapshots.get(point) ?? this.parent?.snapshot(point);
  }

  // ---- What the particles carry: one array a field, made when somebody first asks for it. ----

  field(field) {
    let store = this.fields.get(field);
    if (!store) {
      const width = isVector(field) ? 3 : 1, constant = this.constants[field] ?? (width === 3 ? [0, 0, 0] : 0);
      store = { width, constant, now: null, first: null, last: null, blended: BLENDED.includes(field) };
      this.fields.set(field, store);
      this.widen(store);
    }
    return store;
  }

  widen(store) {
    const { width, constant } = store;
    for (const part of store.blended ? ["now", "first", "last"] : ["now", "first"]) {
      const old = store[part], next = new Float32Array(this.room * width);
      if (width === 1) next.fill(constant);
      else for (let i = 0; i < next.length; i++) next[i] = constant[i % 3];
      if (old) next.set(old);
      store[part] = next;
    }
  }

  scalar(field) {
    return this.field(field).now;
  }

  vector(field) {
    return this.field(field).now;
  }

  /** The values the particles were made with. */
  first(field) {
    return this.field(field).first;
  }

  firstVector(field) {
    return this.field(field).first;
  }

  add(born) {
    if (this.count === this.room) {
      this.room = Math.min(this.most, Math.max(16, this.room * 2));
      for (const store of this.fields.values()) this.widen(store);
    }
    const at = this.count++;
    for (const { width, constant, now } of this.fields.values()) {
      if (width === 1) now[at] = constant;
      else now.set(constant, 3 * at);
    }
    this.scalar(FIELD.born)[at] = born;
  }

  kill(index) {
    this.dead.add(index);
  }

  bury() {
    if (!this.dead.size) return;
    const dead = [...this.dead].sort((x, y) => x - y);
    this.dead.clear();
    for (const child of this.children) child.emit(dead);
    for (const { width, now, first, last } of this.fields.values()) {
      for (const array of last ? [now, first, last] : [now, first]) {
        let to = dead[0], next = 0;
        for (let from = dead[0]; from < this.count; from++) {
          if (dead[next] === from) {
            next++;
            continue;
          }
          for (let k = 0; k < width; k++) array[to * width + k] = array[from * width + k];
          to++;
        }
      }
    }
    this.count -= dead.length;
    this.rejoin();
  }

  /** Tells the children where the particles they hang on are now. */
  rejoin() {
    for (const child of this.children) {
      if (!child.count || !child.fields.has(FIELD.parentId)) continue;
      const ids = this.scalar(FIELD.id), rows = new Map();
      for (let i = 0; i < this.count; i++) rows.set(ids[i], i);
      const parents = child.scalar(FIELD.parentId), at = child.scalar(FIELD.parentIndex);
      for (let i = 0; i < child.count; i++) {
        if (parents[i] === ORPHAN) continue;
        const row = rows.get(parents[i]);
        if (row === undefined) parents[i] = ORPHAN;
        else at[i] = row;
      }
    }
  }

  // ---- Time ----

  /** Moves the system and its children on by `time` seconds. */
  advance(time) {
    if (this.age < 0) {
      this.age += time;
      this.record(time);
      return;
    }
    if (!this.started) this.begin();
    const { m_flMaximumSimTime: longest = 0, m_flMinimumSimTime: shortest = 0, m_nMinimumFrames: held = 0 } = this.def;
    let step = time;
    // Flashes hold their first moment for a few frames so that nobody misses them.
    if (longest && this.frames <= held) {
      if (this.age + time > longest) step = Math.max(shortest, longest - this.age);
      this.frames++;
    }
    if (step > 0) this.simulate(step);
    for (const child of this.children) child.advance(time);
    this.record(time);
  }

  record(time) {
    this.stepBefore = time;
    for (const point of this.points.values()) point.record();
  }

  /** The moment before the first step: control points are set up and the first particles made. */
  begin() {
    this.started = true;
    this.step = 0;
    for (const point of this.points.values()) point.record();
    for (const { run, strength } of this.beforehand) {
      const much = strength(this);
      if (much > 0) run(this, much);
      this.record(0.05);
    }
    const from = this.count;
    for (let i = Math.min(this.def.m_nInitialParticles ?? 0, this.most); i > 0; i--) this.add(this.age);
    this.initialize(from, -1);
  }

  simulate(step) {
    if (this.step) this.stepBefore = this.step;
    this.shown = this.age;
    for (const { blended, now, last } of this.fields.values()) if (blended) last.set(now);
    this.age += step;
    this.step = step;
    this.random.offset = 0;
    for (const { def, run, strength } of this.beforehand) {
      if (def.m_bRunOnce) continue;
      const much = strength(this);
      if (much <= 0) continue;
      run(this, much);
      this.random.offset += 17;
    }
    this.emit(null);
    this.random.offset = 0;
    for (const { run, strength } of this.operators) {
      if (!this.count) break;
      const much = strength(this);
      if (much <= 0) continue;
      run(this, much);
      this.bury();
      this.random.offset += 17;
    }
  }

  /** Lets the emitters make particles; `killed` are the parent's particles that just died, for those that wait for them. */
  emit(killed) {
    if (killed && (this.age < 0 || !this.started)) return;
    this.killed = killed;
    this.emitters.forEach(({ run, strength }, index) => {
      if (Boolean(run.onKilled) !== Boolean(killed)) return;
      const much = strength(this);
      if (much <= 0) return;
      const from = this.count;
      run(this, much, (born) => this.add(born), killed?.length ?? 0);
      this.initialize(from, index);
    });
    this.killed = null;
  }

  initialize(from, emitter) {
    const to = this.count;
    if (to === from) return;
    this.spawning = true;
    this.spawned = from;
    const number = () => {
      const ids = this.scalar(FIELD.id);
      for (let i = from; i < to; i++) ids[i] = (this.nextId + i - from + this.random.seed) & 4095;
      this.nextId += (to - from + 3) & ~3;
    };
    number();
    for (const { def, run, strength } of this.initializers) {
      if ((def.m_nAssociatedEmitterIndex ?? -1) !== -1 && def.m_nAssociatedEmitterIndex !== emitter) continue;
      if (strength(this) <= 0) continue;
      run(this, from, to);
      number();
    }
    this.spawning = false;
    this.made += to - from;
    for (const { width, now, first, last } of this.fields.values()) {
      const fresh = now.subarray(from * width, to * width);
      first.set(fresh, from * width);
      last?.set(fresh, from * width);
    }
  }

  /** The forces on every particle, three numbers each, on top of a pull that is the same for all. */
  push(pull) {
    if (!this.pushed || this.pushed.length < 3 * this.room) this.pushed = new Float32Array(3 * this.room);
    const out = this.pushed;
    for (let i = 0; i < 3 * this.count; i++) out[i] = 0;
    for (const { run, strength } of this.forces) {
      const much = strength(this);
      if (much > 0) run(this, much, out);
    }
    for (let i = 0; i < 3 * this.count; i++) out[i] += pull[i % 3];
    return out;
  }

  constrain(passes) {
    for (let pass = 0; pass < passes; pass++) {
      let moved = false;
      for (const { run, strength } of this.constraints) if (!run.last && strength(this) > 0) moved = run(this) || moved;
      if (!moved) break;
    }
    for (const { run, strength } of this.constraints) if (run.last && strength(this) > 0) run(this);
  }

  /** Makes nothing new from here on; the end, if the system has one, plays. */
  stop(destroy = false, ending = true) {
    this.emitting = false;
    if (destroy) {
      this.count = 0;
      this.rejoin();
    }
    if (!this.closing || ending) this.ending = true;
    if (ending) this.endedAt = this.age;
    for (const child of this.children) {
      if (!child.closing || !ending) {
        child.stop(destroy, ending);
        continue;
      }
      child.age = 0;
      child.endedAt = 0;
      for (const each of child.all()) each.ending = true;
    }
  }
}

/** What a new particle has before anything sets it. */
function constants(def) {
  const values = {
    [FIELD.life]: 1,
    [FIELD.alpha]: 1,
    [FIELD.alpha2]: 1,
    [FIELD.color]: [1, 1, 1],
    [FIELD.radius]: 5,
    [FIELD.trail]: 0.1,
    [FIELD.force]: 1,
    [FIELD.normal]: [0, 0, 1],
    [FIELD.parentIndex]: -1,
    [FIELD.parentId]: ORPHAN,
    [FIELD.glowColor]: [1, 1, 1],
    [FIELD.glowAlpha]: 1,
    [FIELD.extra1]: 1,
    [FIELD.extra2]: 1,
  };
  const color = def.m_ConstantColor;
  if (color) {
    values[FIELD.color] = color.slice(0, 3).map((part) => (part ?? 0) / 255);
    if (color.length > 3) values[FIELD.alpha] = (color[3] ?? 0) / 255;
  }
  const named = {
    [FIELD.radius]: "m_flConstantRadius",
    [FIELD.life]: "m_flConstantLifespan",
    [FIELD.roll]: "m_flConstantRotation",
    [FIELD.rollSpeed]: "m_flConstantRotationSpeed",
    [FIELD.normal]: "m_ConstantNormal",
    [FIELD.sequence]: "m_nConstantSequenceNumber",
    [FIELD.sequence2]: "m_nConstantSequenceNumber1",
  };
  for (const field in named) if (def[named[field]] !== undefined) values[field] = def[named[field]];
  return values;
}
