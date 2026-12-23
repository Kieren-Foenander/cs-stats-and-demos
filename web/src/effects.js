// What burns, flashes and flies in a round, played with the game's own particle systems. Everything follows from the
// tick: going back plays an effect again from its start, and ends up with the same picture.
import * as THREE from "three";
import { DISC, Fire } from "./cs2/effects/fire.js";
import { RATE, System } from "./cs2/effects/system.js";

/** Milliseconds a picture may spend on moving particles; after a jump they catch up over the next few. */
const BUDGET = 9;
/** Seconds each kind of fire burns if nothing puts it out, and how high up its flames look for a floor. */
const BURNS = { molotov: 7, incendiary: 5.5 }, FLOOR = 80;
const FIRE = "particles/inferno_fx/", BLAST = "particles/explosions_fx/";
/** Weapon names of the game where the model is called something else. */
const MODELS = { m4a1: "m4a4", glock: "glock18" };
/** How far a shot into the open goes, and where a gun is from the eyes when nobody sees it: ahead, right, down. */
const FAR = 8192, HELD = [30, 6, 7];
const INCH = 0.0254;

/** One effect of a round: a particle system that starts at a tick. */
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
      if (performance.now() > until && this.steps < wanted) break;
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
    this.plans = [];
    this.running = new Map();
    this.sight = new THREE.Frustum();
    this.ball = new THREE.Sphere();
  }

  /** Lists what happens in a round. */
  set(round) {
    this.clear();
    const { grenades, fires } = round.detail;
    const plans = [...fires.flatMap((fire) => this.burn(fire, grenades)), ...this.shoot(round)];
    // Pictures and shaders of what is coming up arrive before it does, most of the time.
    this.ready = this.cards.prepare(plans.map(({ name }) => name), this.game.finish.target);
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
    ];
  }

  /** The flash and the tracer of every bullet. */
  shoot({ detail, seats }) {
    const guns = new Map(detail.fired.map(([tick, steamId, weapon]) => [`${tick} ${steamId}`, weapon.replace("weapon_", "")])), fired = new Map();
    return detail.shots.flatMap(([from, steamId, eye, way, distance]) => {
      const name = guns.get(`${from} ${steamId}`), model = MODELS[name] ?? name, gun = this.book.guns[model], seat = seats.get(steamId);
      if (!gun) return [];
      const count = fired.get(`${steamId} ${name}`) ?? 0;
      fired.set(`${steamId} ${name}`, count + 1);
      // The second place on a silenced gun is the end of its silencer; on a pair of guns it is the other one.
      const barrel = { seat, model, muzzle: gun.muzzles[model === "elite" ? count % 2 : gun.muzzles.length - 1], eye, way };
      const flash = ({ name, points }, held) => {
        const follow = (system, _, now) => {
          const { at, turned } = now.muzzle(barrel, held);
          const [ahead = 0] = points[0] ?? [];
          put(system, 0, at.map((value, k) => value + turned.forward[k] * ahead), turned);
        };
        return {
          name, from, length: 2, at: eye, reach: 120, held, wanted: ({ viewpoint }) => held === (viewpoint === seat), step: follow,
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
      return [flash(gun.flash, false), flash(gun.view, true), ...(gun.every && count % gun.every === 0 ? [tracer] : [])];
    });
  }

  /**
   * Where a gun's muzzle is and how it is turned, taken from the people as they stand on stage now. `held` asks for
   * the one in front of the eye as it is drawn there, null for whoever's gun it is as part of the world.
   */
  muzzle({ seat, model, muzzle, eye, way }, held, { viewpoint, actors, hands, camera }) {
    const own = seat === viewpoint, puppets = own ? hands?.sides : actors[seat]?.sides;
    let place = null;
    for (const puppet of puppets ?? []) place ??= puppet.muzzle(model, muzzle);
    if (!place) {
      const turned = facing(way);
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
      if (plan.held || this.sight.intersectsSphere(this.ball)) shows.push({ system: show.system, share: show.share, at: plan.at, held: plan.held });
    }
    this.cards.lay(shows, { world: camera, held: hands?.camera });
    return this.settled;
  }

  clear() {
    this.plans = [];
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

/** The same for something that looks along `forward` without leaning. */
function facing(forward) {
  const flat = Math.hypot(forward[0], forward[1]) || 1, left = [-forward[1] / flat, forward[0] / flat, 0];
  const up = [forward[1] * left[2] - forward[2] * left[1], forward[2] * left[0] - forward[0] * left[2], forward[0] * left[1] - forward[1] * left[0]];
  return { forward: [...forward], left, up };
}
