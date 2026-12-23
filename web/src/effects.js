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
const INCH = 0.0254;

/** One effect of a round: a particle system that starts at a tick. */
class Show {
  constructor(library, plan) {
    Object.assign(this, { library, plan, steps: 0, system: null, share: 1 });
  }

  /** Moves on to `age` in ticks, as far as `until` allows. Returns whether it got there. */
  to(age, until) {
    const wanted = Math.floor(age) + 1;
    if (wanted < this.steps) this.system = null;
    if (!this.system) {
      this.steps = 0;
      this.system = new System(this.library, this.plan.name, { seed: this.plan.seed });
      this.plan.start?.(this.system);
    }
    this.system.watcher = this.watcher;
    while (this.steps < wanted) {
      this.plan.step?.(this.system, this.steps);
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
    const plans = [...fires.flatMap((fire) => this.burn(fire, grenades))];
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

  /**
   * Moves everything to `tick` and lays it out for the cameras. Returns whether all of it got there; after a jump
   * that takes a few pictures.
   */
  update(tick, { camera, held }) {
    const eye = { position: toGame(camera.position), turned: turned(camera.quaternion) }, until = performance.now() + BUDGET;
    this.sight.setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    const now = new Set(this.plans.filter(({ from, length }) => tick >= from && tick < from + length * RATE));
    for (const plan of this.running.keys()) if (!now.has(plan)) this.running.delete(plan);
    this.settled = true;
    const shows = [];
    for (const plan of [...now].reverse()) {
      let show = this.running.get(plan);
      if (!show) this.running.set(plan, (show = new Show(this.library, plan)));
      show.watcher = eye;
      this.settled = show.to(tick - plan.from, until) && this.settled;
      const [x, y, z] = plan.at;
      this.ball.center.set(y * INCH, z * INCH, x * INCH);
      this.ball.radius = plan.reach * INCH;
      if (this.sight.intersectsSphere(this.ball)) shows.push({ system: show.system, share: show.share, at: plan.at });
    }
    this.cards.lay(shows, { world: camera, held });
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

const toGame = ({ x, y, z }) => [z / INCH, x / INCH, y / INCH];
/** Which way something faces, as control points want it. Cameras look along -z. */
function turned(quaternion) {
  const way = (x, y, z) => {
    const { x: a, y: b, z: c } = new THREE.Vector3(x, y, z).applyQuaternion(quaternion);
    return [c, a, b];
  };
  return { forward: way(0, 0, -1), left: way(-1, 0, 0), up: way(0, 1, 0) };
}
