// What burns, flashes and flies in a round, played with the game's own particle systems. Everything follows from the
// tick: going back plays an effect again from its start, and ends up with the same picture.
import * as THREE from "three";
import { clock } from "./clock.js";
import { DISC, Fire } from "./cs2/effects/fire.js";
import { RATE, System } from "./cs2/effects/system.js";
import { angles, frame, spin } from "./cs2/effects/vectors.js";
import { valueAt } from "./round.js";

/** Milliseconds a picture may spend on moving particles; after a jump they catch up over the next few. */
const BUDGET = 9;
/** Seconds each kind of fire burns if nothing puts it out, and how high up its flames look for a floor. */
const BURNS = { molotov: 7, incendiary: 5.5 }, FLOOR = 80;
const FIRE = "particles/inferno_fx/", BLAST = "particles/explosions_fx/", BLOOD = "particles/blood_impact/blood_impact_", IMPACT = "particles/impact_fx/";
/** Damage from which a hit bleeds more, and how far behind someone their blood reaches a wall. */
const BLEEDS = [[60, "high"], [25, "med"], [0, "low"]], SPLASH = 172, HEAD = 1;
/** Weapon names of the game where the model is called something else. */
const MODELS = { m4a1: "m4a4", glock: "glock18" };
/** How far a shot into the open goes, and where a gun is from the eyes when nobody sees it: ahead, right, down. */
const FAR = 8192, HELD = [30, 6, 7];
/** Where the bomb's lamp is on its model: the attachment "led". */
const LAMP = [0, 0.16, 0.87];
const INCH = 0.0254;

/** One effect of a round: a particle system that starts at a tick. `seat` is who would have it in their face. */
class Show {
  constructor(library, plan) {
    Object.assign(this, { library, plan, steps: 0, system: null, share: 1 });
  }

  /** Moves on to `age` in ticks, as far as `until` allows. Returns whether it got there. */
  to(age, until, now) {
    const wanted = Math.floor(age) + 1;
    if (wanted < this.steps) this.system = null;
    if (!this.system) {
      this.steps = 0;
      this.system = new System(this.library, this.plan.name, { seed: this.plan.seed });
      this.plan.start?.(this.system, now);
    }
    this.system.watcher = now.eye;
    while (this.steps < wanted) {
      this.plan.step?.(this.system, this.steps, now);
      this.system.advance(1 / RATE);
      this.steps++;
      if (!clock.patient && performance.now() > until && this.steps < wanted) break;
    }
    this.share = this.steps === wanted ? age - Math.floor(age) : 1;
    return this.steps === wanted;
  }
}

/** Puts a control point somewhere, facing along `forward` if given. */
function put(system, index, at, turned) {
  const point = system.point(index);
  point.move(at);
  if (turned) point.face(turned);
}

/** A flat floor to land on. */
const floor = (height) => (from, to) => (from[2] > height && to[2] <= height ? { fraction: (from[2] - height) / (from[2] - to[2]), normal: [0, 0, 1] } : null);

export class RoundEffects {
  constructor(game) {
    const { cards } = game;
    Object.assign(this, { game, cards, book: cards.book, library: cards.library });
    this.plans = this.marks = [];
    /** Our own marks, over those of the game: `[{ material, mark }]`. */
    this.painted = [];
    this.running = new Map();
    this.sight = new THREE.Frustum();
    this.ball = new THREE.Sphere();
  }

  /** Lists what happens in a round. */
  set(round) {
    this.clear();
    const { grenades, fires } = round.detail;
    const plans = [...fires.flatMap((fire) => this.burn(fire, grenades)), ...grenades.flatMap((grenade) => this.burst(grenade, fires)), ...this.shoot(round), ...this.bleed(round), ...this.tick(round), ...this.explode(round)];
    this.marks = this.strike(round);
    this.plans = plans.filter(({ name }) => this.library.systems[name]).map((plan, index) => ({ seed: (plan.from * 7 + index * 129) & 4095, reach: 300, ...plan })).sort((a, b) => a.from - b.from);
  }

  /** The burst of a fire grenade and the fire it leaves. */
  burn({ thrower, from, to, flames }, grenades) {
    const grenade = grenades.find((each) => BURNS[each.kind] && each.thrower === thrower && Math.abs(each.popped - from) < 16);
    const kind = grenade?.kind ?? "molotov", life = BURNS[kind], at = flames[0].at;
    const height = (x, y) => {
      const near = flames.reduce((best, flame) => (Math.hypot(x - flame.at[0], y - flame.at[1]) < Math.hypot(x - best.at[0], y - best.at[1]) ? flame : best));
      return Math.hypot(x - near.at[0], y - near.at[1]) < 2 * DISC ? near.at[2] : null;
    };
    const collide = (a, b) => {
      const floor_ = height(b[0], b[1]);
      return floor_ === null ? null : floor(floor_)(a, b);
    };
    const fire = new Fire(flames, height, from & 4095), nothing = { count: 0, columns: {} };
    // Put out early, by a smoke.
    const out = (to - from) / RATE < life - 0.25 ? to - from : Infinity;
    let burning = 0;
    const step = (system, steps) => {
      const now = flames.filter((flame) => flame.from <= from + steps).length;
      if (steps === out) system.stop();
      if (now === burning && steps) return;
      burning = now;
      const { core, edge, filler } = fire.points(now);
      system.given.set(1, core).set(9, nothing).set(10, edge).set(11, filler).set(12, filler);
      // Systems look at when this last moved to see that the fire has grown.
      put(system, 12, [now, 0, 0]);
    };
    return [
      { name: `${FIRE}${kind}_explosion.vpcf`, from, length: 5, at, start: (system) => ((system.collide = floor(at[2])), put(system, 0, at)) },
      { name: `${FIRE}${kind}_groundfire.vpcf`, from, length: Math.min(out / RATE, life) + 4, at, reach: 350, step, start: (system) => {
        burning = 0;
        system.collide = collide;
        put(system, 0, at);
        put(system, 3, [life, DISC, FLOOR]);
      } },
      ...(out < Infinity ? [{ name: `${FIRE}extinguish_fire.vpcf`, from: to, length: 3, at, start: (system) => ((system.collide = collide), put(system, 0, at)) }] : []),
    ];
  }

  /** What a grenade does as it goes off, other than smoke and fire on the ground. */
  burst({ kind, thrower, popped, position: at, ground }, fires) {
    if (!popped) return [];
    const start = (system) => ((system.collide = ground && floor(ground[0])), put(system, 0, at));
    if (kind === "he") return [{ name: `${BLAST}explosion_hegrenade_brief.vpcf`, from: popped, length: 27, at, reach: 600, start }];
    if (kind === "flash") return [{ name: `${BLAST}explosion_flashbang.vpcf`, from: popped, length: 0.5, at, reach: 600, start }];
    if (!BURNS[kind] || fires.some((fire) => fire.thrower === thrower && Math.abs(popped - fire.from) < 16)) return [];
    return [{ name: `${FIRE}explosion_${kind === "molotov" ? "molotov" : "incend"}_air.vpcf`, from: popped, length: 4, at, reach: 400, start }];
  }

  /** The lamp of the planted bomb, which blinks faster the less time is left. */
  tick({ about, detail }) {
    const bomb = detail.bombs.at(-1);
    if (!bomb) return [];
    const over = about.bomb.find(({ moment }) => moment === "exploded" || moment === "defused")?.tick ?? Infinity, all = bomb.seconds * RATE, blinks = [];
    const { forward, left, up } = angles(bomb.angles), at = bomb.at.map((value, k) => value + forward[k] * LAMP[0] + left[k] * LAMP[1] + up[k] * LAMP[2]);
    for (let from = bomb.from + RATE; from < Math.min(over, bomb.to, bomb.from + all); from += RATE * Math.max(0.15, 0.1 + 0.9 * (1 - (from - bomb.from) / all))) {
      blinks.push({ name: `${BLAST}c4_timer_light.vpcf`, from: Math.round(from), length: 0.5, at, reach: 130, start: (system) => put(system, 0, at) });
    }
    return blinks;
  }

  /** The planted bomb going off. */
  explode({ about, detail }) {
    const from = about.bomb.find(({ moment }) => moment === "exploded")?.tick, at = detail.bombs.at(-1)?.at;
    if (!from || !at) return [];
    return [{ name: `${BLAST}explosion_c4_500.vpcf`, from, length: 30, at, reach: 3000, start: (system) => ((system.collide = floor(at[2])), put(system, 0, at)) }];
  }

  /** Blood where bullets went into someone, or sparks off a helmet. */
  bleed({ detail, seats, ticks }) {
    const shooters = new Map(detail.shots.map(([tick, steamId, eye]) => [`${tick} ${steamId}`, eye]));
    return detail.hits.map(([from, shooter, victim, at, way, part, damage]) => {
      const seat = seats.get(victim), feet = ticks.row(seat, from)?.origin ?? ticks.row(seat, from - 1)?.origin;
      const helmet = part === HEAD && valueAt(detail.players[victim]?.helmet, from - 1);
      const eye = shooters.get(`${from} ${shooter}`) ?? at.map((value, k) => value - way[k] * 500);
      return {
        name: helmet ? `${IMPACT}impact_helmet_headshot.vpcf` : `${BLOOD}${BLEEDS.find(([least]) => damage >= least)[1]}.vpcf`, from, length: helmet ? 2 : 20.5, at, reach: 200, seat,
        start: (system) => {
          system.collide = feet && floor(feet[2]);
          if (helmet) return struck(system, at, way.map((value) => -value), way);
          // Away from the shooter, where they stand, and back to them.
          put(system, 0, at, frame(way));
          put(system, 1, eye);
          put(system, 2, at, frame(way.map((value) => -value)));
          put(system, 3, [1, 1, 0]);
        },
      };
    });
  }

  /** The marks bullets leave: holes, and blood on a wall close behind someone. */
  strike({ detail }) {
    const { decals, holes } = this.book, hits = new Map(detail.hits.map((hit) => [`${hit[0]} ${hit[1]}`, hit]));
    return detail.shots.flatMap(([from, steamId, eye, way, distance, normal], index) => {
      if (!normal) return [];
      const mark = (material, salt) => {
        const { width = 6, height = width, varies = 0, depth = 12, offset = 0 } = decals[material], more = (chance(index, salt) * 2 - 1) * varies;
        const up = spin(upright(normal).left, normal, chance(index, salt + 1) * 2 * Math.PI);
        return { from, material, mark: { at: eye.map((value, k) => value + way[k] * distance + normal[k] * offset), normal, up, size: [width + more, height + more, depth] } };
      };
      const marks = [mark(holes[Math.floor(chance(index, 0) * holes.length)], 1)], hit = hits.get(`${from} ${steamId}`);
      const behind = hit && distance - Math.hypot(...hit[3].map((value, k) => value - eye[k]));
      if (behind > 0 && behind < SPLASH) marks.push(mark(`materials/decals/blood/blood_decals_spray_${BLEEDS.find(([least]) => hit[6] >= least)[1]}.vmat`, 3));
      return marks;
    });
  }

  /** The flash and the tracer of every bullet. */
  shoot({ detail, seats }) {
    const guns = new Map(detail.fired.map(([tick, steamId, weapon]) => [`${tick} ${steamId}`, weapon.replace("weapon_", "")])), fired = new Map();
    return detail.shots.flatMap(([from, steamId, eye, way, distance, normal]) => {
      const name = guns.get(`${from} ${steamId}`), model = MODELS[name] ?? name, gun = this.book.guns[model], seat = seats.get(steamId);
      if (!gun) return [];
      const count = fired.get(`${steamId} ${name}`) ?? 0;
      fired.set(`${steamId} ${name}`, count + 1);
      // The second place on a silenced gun is the end of its silencer; on a pair of guns it is the other one.
      const barrel = { seat, model, muzzle: gun.muzzles[model === "elite" ? count % 2 : gun.muzzles.length - 1], eye, way };
      // Whoever puts the gun away takes its flash along.
      const away = detail.players[steamId]?.held?.find(([tick]) => tick >= from)?.[0] ?? Infinity;
      const flash = ({ name, points }, held) => {
        const follow = (system, _, now) => {
          const { at, turned } = now.muzzle(barrel, held);
          const [ahead = 0] = points[0] ?? [];
          put(system, 0, at.map((value, k) => value + turned.forward[k] * ahead), turned);
        };
        return {
          name, from, length: Math.min(2, (away - from) / RATE), at: eye, reach: 120, held, wanted: ({ viewpoint }) => held === (viewpoint === seat), step: follow,
          start: (system) => Object.entries(points).forEach(([index, at]) => Number(index) && put(system, Number(index), at)),
        };
      };
      const end = eye.map((value, k) => value + way[k] * (distance ?? FAR));
      const tracer = {
        name: gun.tracer, from, length: 2, at: eye, reach: Infinity,
        start: (system, now) => {
          put(system, 0, now.muzzle(barrel, null).at);
          put(system, 1, end);
        },
      };
      const impact = { name: `${IMPACT}impact_concrete.vpcf`, from, length: 1.5, at: end, reach: 100, start: (system, now) => {
        struck(system, end, normal, way);
        // The nearer the eye, the denser the dust.
        put(system, 5, now.eye.position);
      } };
      return [...(normal ? [impact] : []), flash(gun.flash, false), flash(gun.view, true), ...(gun.every && count % gun.every === 0 ? [tracer] : [])];
    });
  }

  /**
   * Where a gun's muzzle is and how it is turned, taken from the people as they stand on stage now. `held` asks for
   * the one in front of the eye as it is drawn there, null for whoever's gun it is as part of the world.
   */
  muzzle({ seat, model, muzzle, eye, way }, held, { viewpoint, actors, hands, camera }) {
    const own = seat === viewpoint, puppets = own ? hands?.owners.values() : Object.values(actors[seat]?.sides ?? {});
    let place = null;
    for (const puppet of puppets ?? []) place ??= puppet.muzzle(model, muzzle);
    if (!place) {
      const turned = frame(way);
      return { at: eye.map((value, k) => value + turned.forward[k] * HELD[0] - turned.left[k] * HELD[1] - turned.up[k] * HELD[2]), turned };
    }
    const at = new THREE.Vector3().setFromMatrixPosition(place);
    if (own && held === null) {
      // Hands have a field of view of their own; this is what lies behind the same spot of the picture.
      const wider = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) / Math.tan(THREE.MathUtils.degToRad(hands.camera.fov) / 2);
      at.applyMatrix4(camera.matrixWorldInverse).multiply(new THREE.Vector3(wider, wider, 1)).applyMatrix4(camera.matrixWorld);
    }
    const [forward, left, up] = [0, 1, 2].map((column) => new THREE.Vector3().setFromMatrixColumn(place, column).normalize()).map(({ x, y, z }) => [z, x, y]);
    return { at: toGame(at), turned: { forward, left, up } };
  }

  /**
   * Moves everything to `tick` and lays it out for the cameras. Returns whether all of it got there; after a jump
   * that takes a few pictures.
   */
  update(tick, { camera, viewpoint, actors, hands }) {
    const now = { viewpoint, eye: { position: toGame(camera.position), turned: turned(camera.quaternion) }, muzzle: (barrel, held) => this.muzzle(barrel, held, { viewpoint, actors, hands, camera }) };
    const until = performance.now() + BUDGET, shows = [];
    this.sight.setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    const plans = new Set(this.plans.filter(({ from, length, wanted }) => tick >= from && tick < from + length * RATE && (!wanted || wanted(now))));
    for (const plan of this.running.keys()) if (!plans.has(plan)) this.running.delete(plan);
    this.settled = true;
    for (const plan of [...plans].reverse()) {
      let show = this.running.get(plan);
      if (!show) this.running.set(plan, (show = new Show(this.library, plan)));
      this.settled = show.to(tick - plan.from, until, now) && this.settled;
      this.ball.center.copy(place(plan.at));
      this.ball.radius = plan.reach * INCH;
      if (plan.held || this.sight.intersectsSphere(this.ball)) shows.push({ system: show.system, share: show.share, at: plan.at, held: plan.held, bare: viewpoint !== null && plan.seat === viewpoint, veil: plan.held ? 1 : (this.game.smokes?.through(now.eye.position, plan.at) ?? 1) });
    }
    this.cards.lay(shows, { world: camera, held: hands?.camera }, [...this.marks.filter(({ from }) => from <= tick), ...this.painted].map(({ material, mark }) => [material, mark]));
    return this.settled;
  }

  clear() {
    this.plans = this.marks = [];
    this.running.clear();
  }

  dispose() {
    this.clear();
    this.cards.lay([], {});
  }
}

const place = ([x, y, z]) => new THREE.Vector3(y * INCH, z * INCH, x * INCH);
const toGame = ({ x, y, z }) => [z / INCH, x / INCH, y / INCH];
/** Which way something faces, as control points want it. Cameras look along -z. */
function turned(quaternion) {
  const way = (x, y, z) => {
    const { x: a, y: b, z: c } = new THREE.Vector3(x, y, z).applyQuaternion(quaternion);
    return [c, a, b];
  };
  return { forward: way(0, 0, -1), left: way(-1, 0, 0), up: way(0, 1, 0) };
}

/** A frame that stands on a surface: up is away from it. */
function upright(normal) {
  const { forward, left, up } = frame(normal);
  return { forward: left, left: up, up: forward };
}

/** Places what a bullet does to something hard: up is out of it, then the way a ricochet goes, then back to the gun. */
function struck(system, at, normal, way) {
  const into = way.reduce((sum, value, k) => sum + value * normal[k], 0);
  put(system, 0, at, upright(normal));
  put(system, 1, at, upright(way.map((value, k) => value - 2 * into * normal[k])));
  put(system, 2, at, frame(way.map((value) => -value)));
  put(system, 3, [1, 1, 0]);
}

/** A number from 0 to 1 that is always the same for the same two. */
function chance(index, salt) {
  const value = Math.sin(index * 12.9898 + salt * 78.233) * 43758.5453;
  return value - Math.floor(value);
}
