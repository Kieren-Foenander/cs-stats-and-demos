// The 3D view of a whole round: out of anyone's eyes, behind them, or flying.
import * as THREE from "three";
import { add } from "./body.js";
import { gunModel } from "./cs2/looks.js";
import { Props } from "./cs2/props.js";
import { RoundEffects } from "./effects.js";
import { SHADE } from "./cs2/scene.js";
import { FOV, Stage, eyeOf, place, radians } from "./stage.js";
import { SECOND } from "./round.js";

/** How long to stay with someone who died before moving on, in ticks. */
const LINGER = 2.5 * SECOND;
/** Where the camera over a shoulder wants to be: back, and to the right. */
const BEHIND = [105, 20];
const FREE_FOV = 60;

/** The game's fields of view are as wide as a 4:3 screen. */
const vertical = (fov) => THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(radians(fov) / 2) * 0.75));

export class ReplayStage extends Stage {
  constructor(element, { round, player, ...stage }) {
    super(element, {
      ...stage, ticks: round.ticks, watched: [player], looks: round.match.players.map(({ look }) => look),
      held: (seat, tick) => this.round.items.get(this.round.track(seat, "held", tick)),
    });
    this.round = round;
    /** Whose replay this is, and whose eyes were asked for. */
    this.chosen = player;
    this.mode = "eyes";
    this.names = true;
    this.fly = new Fly(this);
    this.tick = round.from;
  }

  setRound(round) {
    this.round = round;
    this.ticks = round.ticks;
    this.tick = round.from;
    if (this.loaded) this.fillAir();
    if (this.hands) this.prepare();
  }

  fillAir() {
    this.air = this.round.smokes();
    this.game.smokes?.set(this.air.smokes);
    if (this.game.cards) (this.effects ??= new RoundEffects(this.game)).set(this.round);
  }

  /** Also everyone's own arms, for when they are looked through, and what lies about in this round. */
  prepare() {
    const { looks } = this.world;
    this.props ??= new Props(looks, this.scene, place);
    const loose = this.props.set({
      grenades: this.round.detail.grenades,
      items: this.round.loose().map(({ name, item, ...rest }) => ({ ...rest, gun: looks.gun(gunModel(name), item) })).filter(({ gun }) => gun),
    });
    const others = this.actors.filter(({ player }) => !this.watched.includes(player)).flatMap(({ player }) => this.armsOf(player).map(([arms, guns]) => arms.carry(guns)));
    return Promise.all([super.prepare(), loose, ...others]);
  }

  async build(map) {
    const problems = await super.build(map);
    if (this.loaded) this.fillAir();
    return problems;
  }

  doing(player, tick) {
    return this.round.doing(player, tick);
  }

  follow(player) {
    this.chosen = player;
    if (this.mode === "free") this.setMode("eyes");
  }

  setMode(mode) {
    if (mode === "free" && this.mode !== "free") this.fly.start();
    this.mode = mode;
  }

  /** The chosen player, or while they are dead whoever got them, like the game does. */
  watching() {
    const { round, tick, chosen } = this;
    let player = chosen;
    for (let hop = 0; hop < 10; hop++) {
      const death = round.deaths.get(player);
      if (!death || tick < death.tick + LINGER) return player;
      const killer = round.seats.get(death.attacker);
      const next = killer !== undefined && killer !== player ? killer : null;
      if (next === null) break;
      player = next;
    }
    const alive = round.sides.findIndex((side, seat) => side && !round.dead(seat, tick) && this.ticks.row(seat, Math.floor(tick))?.health > 0);
    return alive < 0 ? chosen : alive;
  }

  /** The dead lie where they fell until the round is over. */
  seen(player, tick) {
    const death = this.round.deaths.get(player);
    if (!death || tick < death.tick) return super.seen(player, tick);
    for (let back = 1; back < 8; back++) {
      const state = this.ticks.row(player, death.tick - back);
      if (state?.health > 0) return { ...state, velocity: [0, 0, 0], health: 0, fallen: tick - death.tick };
    }
    return null;
  }

  viewpoint() {
    return this.mode === "eyes" ? this.watching() : null;
  }

  /** Over someone's shoulder, as far as the walls allow. Has to agree with `behind` in replay/json.rs. */
  behind(player) {
    const state = this.seen(player, this.tick);
    if (!state) return;
    const eye = add(eyeOf({ ...state, fallen: undefined }), [0, 0, 12]);
    const pitch = Math.max(-35, Math.min(50, state.pitch * 0.6 + 8));
    const turn = new THREE.Euler(-radians(pitch), radians(state.yaw) + Math.PI, 0, "YXZ");
    const [back, side] = [new THREE.Vector3(0, 0, 1), new THREE.Vector3(1, 0, 0)].map((way) => way.applyEuler(turn));
    const way = back.multiplyScalar(BEHIND[0]).addScaledVector(side, BEHIND[1]);
    const room = Math.max(0.12, this.round.room(player, this.tick) - 0.06);
    // Walls push it in at once; it eases back out.
    this.reach = this.reached !== player || room < this.reach ? room : this.reach + (room - this.reach) * 0.05;
    this.reached = player;
    this.look(add(eye, [way.z, way.x, way.y], this.reach), turn, FREE_FOV);
  }

  /** What the player's scope does to their view. */
  fovOf(player) {
    const zoom = this.round.track(player, "zoom", this.tick);
    return zoom && zoom !== 90 ? vertical(zoom) : FOV;
  }

  drawTags(viewpoint) {
    const own = viewpoint === null ? null : this.round.sides[viewpoint];
    for (let player = 0; player < this.ticks.players; player++) {
      const state = this.ticks.at(player, this.tick);
      // Out of someone's eyes, only show what helps to tell people apart.
      const wanted = this.names && player !== viewpoint && state?.health > 0 && !this.round.dead(player, this.tick) && (own === null || own === state.side || this.names === "all");
      const at = wanted && add(state.origin, [0, 0, 82 - 18 * state.duck]);
      this.tag(`player ${player}`, at);
      const label = this.labels.get(`player ${player}`);
      if (!wanted) continue;
      const look = `${state.side}${state.health}`;
      if (label.dataset.look === look) continue;
      label.dataset.look = look;
      label.style.setProperty("--health", `${state.health}%`);
      label.classList.toggle("t", state.side === 2);
      if (!label.firstChild) label.append(Object.assign(document.createElement("span"), { textContent: this.round.match.players[player].name }));
    }
  }

  draw(now) {
    const viewpoint = this.viewpoint();
    const watched = this.mode === "free" ? null : this.watching();
    if (this.mode === "eyes") this.eye(viewpoint, this.fovOf(viewpoint), this.round.dead(viewpoint, this.tick) ? [] : this.round.punch(viewpoint, this.tick));
    else if (this.mode === "behind") this.behind(watched);
    else this.fly.move(now);
    this.camera.updateMatrixWorld();
    const middle = watched === null ? null : this.ticks.at(watched, this.tick)?.origin;
    const centre = middle ? place(middle) : this.camera.position;
    this.pose(viewpoint, centre);
    this.drawTags(viewpoint);
    if (this.props) {
      this.props.trails = viewpoint === null;
      this.props.update(this.tick, this.camera, (at) => at.distanceTo(centre) < SHADE);
    }
    if (this.air) this.game.smokes?.update(this.tick, this.air);
    const scoped = viewpoint !== null && this.fovOf(viewpoint) < 50;
    const hands = viewpoint === null || scoped ? null : this.drawHands(viewpoint, this.round.fired(viewpoint, this.tick));
    this.effects?.update(this.tick, { camera: this.camera, viewpoint, actors: this.actors, hands });
    this.game.render(this.scene, this.camera, hands, centre);
  }

  dispose() {
    super.dispose();
    this.game.smokes?.clear();
    this.props?.clear();
    this.effects?.dispose();
    this.fly.dispose();
  }
}

const KEYS = { KeyW: [0, 0, -1], KeyS: [0, 0, 1], KeyA: [-1, 0, 0], KeyD: [1, 0, 0], KeyE: [0, 1, 0], KeyQ: [0, -1, 0] };

/** Flying: drag to look, WASD to move, shift to go faster, the wheel for speed. */
class Fly {
  constructor(stage) {
    this.stage = stage;
    this.pressed = new Set();
    this.angles = new THREE.Euler(0, 0, 0, "YXZ");
    this.position = new THREE.Vector3();
    this.speed = 6;
    this.last = 0;
    const canvas = stage.renderer.domElement;
    const listen = (target, type, react, options) => {
      target.addEventListener(type, react, options);
      return () => target.removeEventListener(type, react, options);
    };
    this.undo = [
      listen(canvas, "pointerdown", (event) => {
        if (event.button > 0) return;
        // Dragging takes off from whatever is on screen.
        if (stage.mode !== "free") this.pending = [event.clientX, event.clientY];
        canvas.setPointerCapture(event.pointerId);
        this.drag = [event.clientX, event.clientY];
      }),
      listen(canvas, "pointermove", (event) => {
        if (!this.drag) return;
        const { clientX: x, clientY: y } = event;
        if (this.pending) {
          if (Math.hypot(x - this.pending[0], y - this.pending[1]) < 6) return;
          this.pending = null;
          stage.onTakeOff?.();
        }
        const scale = radians(stage.camera.fov) / stage.size.height;
        this.angles.y += (x - this.drag[0]) * scale;
        this.angles.x = Math.max(-1.55, Math.min(1.55, this.angles.x + (y - this.drag[1]) * scale));
        this.drag = [x, y];
      }),
      listen(canvas, "pointerup", () => (this.drag = this.pending = null)),
      listen(canvas, "pointercancel", () => (this.drag = this.pending = null)),
      listen(canvas, "wheel", (event) => {
        if (stage.mode !== "free") return;
        event.preventDefault();
        this.speed = Math.max(1, Math.min(40, this.speed * (event.deltaY < 0 ? 1.15 : 1 / 1.15)));
      }, { passive: false }),
      listen(window, "keydown", ({ code, target, ctrlKey, metaKey }) => KEYS[code] && !ctrlKey && !metaKey && !/INPUT|SELECT|TEXTAREA/.test(target.tagName) && this.pressed.add(code)),
      listen(window, "keyup", ({ code }) => this.pressed.delete(code)),
      listen(window, "blur", () => this.pressed.clear()),
      listen(window, "keydown", ({ key }) => key === "Shift" && (this.fast = true)),
      listen(window, "keyup", ({ key }) => key === "Shift" && (this.fast = false)),
    ];
  }

  /** Whether a key that moves the camera is down. */
  get moving() {
    return this.pressed.size > 0;
  }

  start() {
    const { camera } = this.stage;
    this.position.copy(camera.position);
    this.angles.setFromQuaternion(camera.quaternion);
    this.angles.z = 0;
    this.fov = camera.fov;
  }

  move(now) {
    const seconds = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    const way = new THREE.Vector3();
    for (const code of this.pressed) way.add(new THREE.Vector3(...KEYS[code]));
    way.applyEuler(this.angles);
    this.glide = (this.glide ?? new THREE.Vector3()).lerp(way.multiplyScalar(this.speed * (this.fast ? 3 : 1)), 1 - Math.exp(-seconds * 12));
    this.position.addScaledVector(this.glide, seconds);
    this.fov = (this.fov ?? FREE_FOV) + (FREE_FOV - (this.fov ?? FREE_FOV)) * (1 - Math.exp(-seconds * 6));
    const { camera } = this.stage;
    camera.position.copy(this.position);
    camera.quaternion.setFromEuler(this.angles);
    this.stage.setFov(this.fov);
  }

  dispose() {
    for (const undo of this.undo) undo();
  }
}
