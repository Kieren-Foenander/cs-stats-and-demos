// The 3D stage both viewers share: the map, the people on it and the camera.
// Everything follows from a Demo tick, so any moment looks the same every time.
import * as THREE from "three";
import { CLOSE, Looks, gunModel } from "./cs2/looks.js";
import { Actor, Hands } from "./cs2/people.js";
import { GameScene, SHADE } from "./cs2/scene.js";
import { add } from "./body.js";

export const UNIT = 0.0254;
const ROW_BYTES = 28;
const EYE = 64;
const DUCKED_EYE = 46;
/** CS2's 90 degree horizontal view is measured on a 4:3 screen. */
export const FOV = 73.74;
/** How far into the past a death still shows, in ticks. */
const MEMORY = 64 * 3;
/** How far below someone's feet nothing falls any more, in inches. */
const DEEP = 400;
/** Metres around the middle of a person that hold all of them, gun and fall included. */
const BODY = 1.7;

/** Source space (z up, inches) to the exported models' space (y up, metres). */
export const place = ([x, y, z]) => new THREE.Vector3(y * UNIT, z * UNIT, x * UNIT);
export const radians = THREE.MathUtils.degToRad;

export class Ticks {
  constructor(buffer, players, from) {
    this.view = new DataView(buffer);
    this.players = players;
    this.from = from;
    this.count = buffer.byteLength / ROW_BYTES / players;
  }

  row(player, tick) {
    const index = tick - this.from;
    if (index < 0 || index >= this.count) return null;
    const at = (index * this.players + player) * ROW_BYTES;
    const side = this.view.getUint8(at + 25);
    if (!side) return null;
    const value = (slot) => this.view.getFloat32(at + slot * 4, true);
    return {
      origin: [value(0), value(1), value(2)],
      pitch: value(3),
      yaw: value(4),
      duck: value(5),
      health: this.view.getUint8(at + 24),
      side,
      weapon: this.view.getUint16(at + 26, true),
    };
  }

  at(player, tick) {
    const floor = Math.floor(tick);
    const a = this.row(player, floor);
    if (!a) return null;
    const b = this.row(player, floor + 1) ?? a;
    const t = tick - floor;
    const mix = (x, y) => x + (y - x) * t;
    const turn = ((b.yaw - a.yaw + 540) % 360) - 180;
    return {
      ...a,
      origin: a.origin.map((value, axis) => mix(value, b.origin[axis])),
      pitch: mix(a.pitch, b.pitch),
      yaw: a.yaw + turn * t,
      duck: mix(a.duck, b.duck),
      velocity: a.origin.map((value, axis) => (b.origin[axis] - value) * 64),
    };
  }
}

const NOTHING = { kind: null, age: 0, since: Infinity };

/** The last map stays on the graphics card, so the next duel opens at once. */
let kept = null;
function borrow(map) {
  if (kept?.map === map) return kept;
  release();
  const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.info.autoReset = true;
  const game = new GameScene(renderer, map);
  kept = { map, renderer, game, looks: new Looks(game), progress: null };
  kept.loading = game.load((share) => kept?.progress?.(share));
  return kept;
}
function release() {
  if (!kept) return;
  clearTimeout(kept.idle);
  kept.looks.dispose();
  kept.game.dispose();
  kept.renderer.dispose();
  kept.renderer.forceContextLoss();
  kept = null;
}

/**
 * `guns` are model names by the weapon numbers in `ticks`. `watched` lists
 * out of whose eyes to look first, by place in `ticks`. `looks` says what each
 * player wears and `held` finds the item a player holds at a tick; without them
 * everyone has the default ones. `falls` finds what is known about a death. `viewmodel` is how the first of `watched` has
 * their gun on screen, `{fov, x, y, z, left}`; the others' is in their looks.
 */
export class Stage {
  constructor(element, { map, ticks, weapons, viewmodel, watched, looks = [], held = () => null, falls = null, progress }) {
    Object.assign(this, { element, ticks, viewmodel, watched, looks, held, falls });
    this.guns = weapons.map(gunModel);
    this.zoom = { fov: FOV, turn: null };
    this.tick = ticks.from;
    this.world = borrow(map);
    this.world.progress = progress;
    clearTimeout(this.world.idle);
    this.game = this.world.game;
    this.renderer = this.world.renderer;
    element.prepend(this.renderer.domElement);
    this.scene = new THREE.Scene();
    this.scene.add(this.game.group);
    this.camera = new THREE.PerspectiveCamera(FOV, 1, 0.03, 900);
    this.actors = [];
    this.labels = new Map();
    this.size = { width: 0, height: 0 };
    this.resizer = new ResizeObserver(() => this.resize());
    this.resizer.observe(element);
    this.running = true;
    this.ready = this.build(map);
    this.frame = requestAnimationFrame((now) => this.loop(now));
  }

  async build(map) {
    const problems = [];
    const world = this.world.loading.catch((problem) => {
      release();
      problems.push(`The ${map} map could not be loaded: ${problem.message}.`);
    });
    const people = this.addPeople().catch((problem) => problems.push(`The player models could not be loaded: ${problem.message}.`));
    await Promise.all([world, people]);
    if (this.running && !problems.length) {
      this.game.onlookers = () => this.onlookers();
      await this.game.compile(this, this.hands);
      this.world.looks.turns.watching = true;
      this.loaded = true;
    }
    return problems;
  }

  async addPeople() {
    const { looks: wardrobe } = this.world;
    await wardrobe.open();
    if (!this.running) return;
    wardrobe.turns.watching = false;
    const gunOf = (state, player, tick) => this.gunOf(state, player, tick);
    for (let player = 0; player < this.ticks.players; player++) this.actors.push(new Actor(wardrobe, this.scene, player, { gunOf, doing: (player, tick) => this.doing(player, tick), look: this.looks[player] }));
    this.hands = new Hands(wardrobe);
    this.resize();
    await this.prepare();
  }

  /** Gets everything people wear and hold in the loaded ticks. */
  prepare() {
    const bodies = this.actors.flatMap((actor) => {
      const carried = this.gunsOf(actor.player);
      for (const people of [actor, this.hands]) people.keep(Object.keys(carried), actor.player);
      return Object.entries(carried).map(([side, guns]) => actor.body(Number(side)).carry(guns));
    });
    const arms = this.watched.flatMap((player) => this.armsOf(player, CLOSE).map(([arms, guns]) => arms.carry(guns)));
    return Promise.all([...bodies, ...arms]);
  }

  /** A player's own arms with the guns for them, on every side they are on. */
  armsOf(player, size) {
    return Object.entries(this.gunsOf(player)).map(([side, guns]) => [this.hands.arms(player, Number(side), this.looks[player], size), guns]);
  }

  /** Every gun someone holds in the loaded ticks, by the side they are on. */
  gunsOf(player) {
    const sides = {};
    for (let tick = this.ticks.from; tick < this.ticks.from + this.ticks.count; tick++) {
      const state = this.ticks.row(player, tick);
      if (state) (sides[state.side] ??= new Set()).add(this.gunOf(state, player, tick));
    }
    return Object.fromEntries(Object.entries(sides).map(([side, guns]) => [side, [...guns].filter(Boolean)]));
  }

  /** What `state` has in hand, or null. */
  gunOf(state, player, tick) {
    return state && this.world.looks.gun(this.guns[state.weapon], this.held(player, tick), state.side);
  }

  /** What someone is busy with, and for how long; `since` is ticks from their last shot. */
  doing() {
    return NOTHING;
  }

  /** Someone at a tick. The dead stay where they fell, `fallen` ticks ago. */
  seen(player, tick) {
    const now = this.ticks.at(player, tick);
    return now?.health > 0 ? now : this.fallen(player, tick, Math.floor(tick), MEMORY);
  }

  /** Someone dead at a tick, who was alive less than `most` ticks before `by`. */
  fallen(player, tick, by, most) {
    for (let last = by - 1; last > by - most; last--) {
      const state = this.ticks.row(player, last);
      if (!(state?.health > 0)) continue;
      const before = this.ticks.row(player, last - 1) ?? state;
      const velocity = state.origin.map((value, axis) => (value - before.origin[axis]) * 64);
      const death = { tick: last + 1, state: { ...state, velocity, tick: last }, fall: () => ({ floor: state.origin[2] - DEEP, ...this.fallOf(player, last + 1) }) };
      return { ...state, velocity: [0, 0, 0], health: 0, fallen: Math.max(0, tick - last - 1), death };
    }
    return null;
  }

  /** What is known about how someone fell: `{hit, ground}`. Without it the ground is where they stood. Slow, so only asked once. */
  fallOf(player, tick) {
    const fall = this.falls?.(player, tick);
    return fall?.ground ? fall : { ...fall, floor: this.ticks.row(player, tick - 1).origin[2] };
  }

  /** Where everyone's eyes are, and will be in a second. */
  onlookers() {
    return this.actors.flatMap(({ player }) => [0, 64].map((ahead) => this.ticks.at(player, this.tick + ahead))).filter((state) => state?.health).map((state) => place(eyeOf(state)));
  }

  /** What a player saw, at the game's own field of view. */
  eye(player, fov = FOV, [down = 0, left = 0, roll = 0] = []) {
    const state = this.seen(player, this.tick);
    if (!state) return;
    this.look(eyeOf(state), new THREE.Euler(-radians(state.pitch + down), radians(state.yaw + left) + Math.PI, radians(-roll), "YXZ"), fov);
  }

  look(eye, turn, fov) {
    this.camera.position.copy(place(eye));
    this.camera.quaternion.setFromEuler(turn);
    this.setFov(fov);
  }

  setFov(fov) {
    if (Math.abs(this.camera.fov - fov) < 0.001) return;
    this.camera.fov = fov;
    this.camera.updateProjectionMatrix();
  }

  /** How many ticks ago someone took out the gun they hold. */
  drawnSince(player, weapon) {
    for (let back = 1; back < 96; back++) {
      const before = this.ticks.row(player, Math.floor(this.tick) - back);
      if (!before) break;
      if (before.weapon !== weapon) return this.tick - Math.floor(this.tick) + back - 1;
    }
    return Infinity;
  }

  /** The arms and gun of whoever the camera looks out of, `fired` ticks after a shot. */
  drawHands(player, fired) {
    if (!this.hands || player === null) return null;
    const state = this.ticks.at(player, this.tick);
    if (!state?.health) return null;
    const { looks: { [player]: look }, hands } = this;
    const [fov, x, y, z] = look?.viewmodel ?? [];
    hands.hold({ fov, x, y, z, left: look?.leftHanded, ...(player === this.watched[0] && this.viewmodel) });
    const arms = hands.arms(player, state.side, look);
    const shown = hands.update(arms, this.gunOf(state, player, this.tick), { fired, drawn: this.drawnSince(player, state.weapon) }, this.camera, this.doing(player, this.tick));
    return shown ? hands : null;
  }

  /** Something drawn over the picture at a point in it; returns where, or null. */
  tag(name, point, text) {
    let label = this.labels.get(name);
    if (!label) {
      label = document.createElement("div");
      label.className = `tag ${name.split(" ")[0]}`;
      this.labels.set(name, label);
      this.element.append(label);
    }
    const at = point && place(point).project(this.camera);
    const shown = at && at.z < 1 && Math.abs(at.x) < 1 && Math.abs(at.y) < 1;
    const display = shown ? "" : "none";
    if (label.style.display !== display) label.style.display = display;
    if (!shown) return null;
    if (text !== undefined && label.textContent !== text) label.textContent = text;
    const { width, height } = this.size;
    const [x, y] = [((at.x + 1) / 2) * width, ((1 - at.y) / 2) * height];
    label.style.transform = `translate(${x}px, ${y}px)`;
    return [x, y];
  }

  /** Moves everyone the camera or the light around `centre` can reach. */
  pose(viewpoint, centre, tickOf = () => this.tick) {
    const view = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse));
    for (const actor of this.actors) {
      const tick = tickOf(actor.player);
      const state = this.seen(actor.player, tick);
      const body = state && new THREE.Sphere(place(actor.middle(state)), BODY);
      actor.update(state, tick, {
        seen: Boolean(body) && actor.player !== viewpoint && view.intersectsSphere(body),
        casts: Boolean(body) && body.center.distanceTo(centre) < SHADE * Math.SQRT2 + BODY,
      }, place);
    }
  }

  loop(now) {
    if (!this.running) return;
    this.frame = requestAnimationFrame((next) => this.loop(next));
    if (!this.loaded) return;
    this.onFrame?.(now);
    this.draw(now);
  }

  resize() {
    const { clientWidth: width, clientHeight: height } = this.element;
    if (!width || !height) return;
    this.size = { width, height };
    this.renderer.setSize(width, height, false);
    const { x, y } = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    this.game.finish.resize(x, y);
    this.hands?.resize(width / height);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  dispose() {
    this.running = false;
    cancelAnimationFrame(this.frame);
    this.resizer.disconnect();
    for (const actor of this.actors) actor.dispose();
    this.hands?.dispose();
    this.scene.remove(this.game.group);
    this.renderer.domElement.remove();
    // Hands the memory back when nobody opens another replay.
    if (kept) kept.idle = setTimeout(release, 120_000);
    for (const label of this.labels.values()) label.remove();
  }
}

/** Where someone's eyes are; they sink to the floor with the dead. */
export function eyeOf(state) {
  const low = state.fallen === undefined ? 0 : Math.min(1, state.fallen / 30) * (EYE - 14);
  return add(state.origin, [0, 0, EYE + (DUCKED_EYE - EYE) * state.duck - low]);
}
