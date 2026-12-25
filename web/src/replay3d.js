// The 3D view of a whole round: out of anyone's eyes, behind them, or flying.
import * as THREE from "three";
import { add } from "./body.js";
import { gunModel } from "./cs2/looks.js";
import { Multimeter } from "./cs2/multimeter.js";
import { Props, turned } from "./cs2/props.js";
import { RoundEffects } from "./effects.js";
import { SHADE } from "./cs2/scene.js";
import { FOV, Stage, eyeOf, place, radians } from "./stage.js";
import { fallOf } from "./round.js";

/** Where the camera over a shoulder wants to be: back, and to the right. */
const BEHIND = [105, 20];
const FREE_FOV = 60;
/** The longest a picture stands still for the next round, in milliseconds. */
const PATIENCE = 2000;

/** The game's fields of view are as wide as a 4:3 screen. */
const vertical = (fov) => THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(radians(fov) / 2) * 0.75));

export class ReplayStage extends Stage {
  constructor(element, { round, player, ...stage }) {
    super(element, {
      ...stage, ticks: round.ticks, watched: [player], looks: round.match.players.map(({ look }) => look),
      held: (seat, tick) => this.round.items.get(this.round.track(seat, "held", tick)),
      falls: (seat) => fallOf(this.round.detail, this.round.steamId(seat)),
    });
    this.round = round;
    /** Whose replay this is, and whose eyes were asked for. */
    this.chosen = player;
    this.mode = "eyes";
    this.names = true;
    this.fly = new Fly(this);
    this.tick = round.from;
    this.still = true;
  }

  /** Resolves once the round can be shown. The picture stands still until then, or it would stutter with all that is new. */
  async setRound(round) {
    this.round = round;
    this.ticks = round.ticks;
    this.tick = round.from;
    if (this.loaded) this.fillAir();
    if (!this.hands) return;
    const { turns } = this.world.looks;
    this.still = turns.still = true;
    const work = (this.work = this.prepare());
    await Promise.race([work, new Promise((next) => setTimeout(next, PATIENCE))]);
    if (this.work === work && this.opened) this.still = turns.still = false;
  }

  fillAir() {
    this.air = this.round.smokes();
    this.game.smokes?.set(this.air.smokes);
    if (this.game.cards) (this.effects ??= new RoundEffects(this.game)).set(this.round);
  }

  /** Also everyone's own arms, for when they are looked through, and what lies about in this round. */
  async prepare() {
    const { looks } = this.world;
    this.props ??= new Props(looks, this.scene, place);
    this.meter ??= new Multimeter(looks, this.scene);
    const loose = this.props.set({
      grenades: this.round.detail.grenades,
      items: this.round.loose().map(({ name, item, ...rest }) => ({ ...rest, gun: looks.gun(gunModel(name), item) })).filter(({ gun }) => gun),
    });
    const others = this.actors.filter(({ player }) => !this.watched.includes(player)).flatMap(({ player }) => this.armsOf(player).map(([arms, guns]) => arms.carry(guns)));
    // Nice to have; people defuse without it as well.
    const meter = this.meter.ready().catch((problem) => console.warn(problem.message));
    await Promise.all([super.prepare(), loose, meter, ...others]);
    if (this.opened) await this.rehearse();
  }

  /** Everyone, their arms and guns, and what lies about, also those nobody sees yet. */
  rehearse() {
    const bodies = this.actors.flatMap(({ sides }) => Object.values(sides)), props = this.props.things.map(({ prop }) => ({ root: prop.body }));
    return this.game.rehearse([...bodies, ...this.hands.owners.values(), ...props, { root: this.meter.body }].map(({ root }) => root).filter(Boolean), this.world.looks.turns);
  }

  /** What any round can show is made ready while the map loads. */
  async build(map) {
    const effects = this.game.reading.then((cards) => cards?.prepare(this.game.finish.target, this.world.loading)).catch((problem) => console.warn(problem.message));
    const problems = await super.build(map);
    await effects;
    if (!this.loaded) return problems;
    const { turns } = this.world.looks;
    this.fillAir();
    turns.watching = false;
    await this.rehearse();
    turns.watching = true;
    this.opened = true;
    this.still = false;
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
    if (mode !== "free" && this.fly.caught) document.exitPointerLock();
    this.mode = mode;
  }

  /** The chosen player, or while they are dead whoever got them, like the game does. */
  watching() {
    return this.round.watched(this.chosen, this.tick);
  }

  /** The dead lie where they fell until the round is over. */
  seen(player, tick) {
    const death = this.round.deaths.get(player);
    return !death || tick < death.tick ? super.seen(player, tick) : this.fallen(player, tick, death.tick, 8);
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

  /** The meter of whoever is defusing, with its cables in the bomb. */
  wire() {
    const bomb = this.round.bomb(this.tick);
    const seat = bomb?.planted ? this.actors.findIndex((_, seat) => !this.round.dead(seat, this.tick) && this.round.doing(seat, this.tick).kind === "defuse") : -1;
    const hand = seat < 0 ? null : this.actors[seat].bone("hand_L");
    if (hand) this.meter.show(hand, new THREE.Matrix4().compose(place(bomb.at), turned(bomb.angles), new THREE.Vector3(1, 1, 1)), this.round.player(seat, this.tick)?.kit ?? false);
    else this.meter?.hide();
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

  /** Puts the camera where it has to be. */
  aim(viewpoint, watched, now) {
    if (this.mode === "eyes") this.eye(viewpoint, this.fovOf(viewpoint), this.round.dead(viewpoint, this.tick) ? [] : this.round.punch(viewpoint, this.tick));
    else if (this.mode === "behind") this.behind(watched);
    else this.fly.move(now);
  }

  /** The middle of what matters, which gets the players' shadows. */
  centre(watched) {
    const middle = watched === null ? null : this.ticks.at(watched, this.tick)?.origin;
    return middle ? place(middle) : this.camera.position;
  }

  draw(now) {
    if (this.still) return;
    const viewpoint = this.viewpoint();
    const watched = this.mode === "free" ? null : this.watching();
    this.aim(viewpoint, watched, now);
    this.camera.updateMatrixWorld();
    const centre = this.centre(watched);
    this.pose(viewpoint, centre);
    if (this.meter) this.wire();
    this.drawTags(viewpoint);
    if (this.props) {
      this.props.trails = viewpoint === null;
      this.props.update(this.tick, this.camera, (at) => at.distanceTo(centre) < SHADE);
    }
    if (this.air) this.game.smokes?.update(this.tick, this.air);
    const scoped = viewpoint !== null && this.fovOf(viewpoint) < 50;
    const hands = viewpoint === null || scoped ? null : this.drawHands(viewpoint, this.round.kicked(viewpoint, this.tick));
    this.effects?.update(this.tick, { camera: this.camera, viewpoint, actors: this.actors, hands });
    this.game.render(this.scene, this.camera, hands, centre);
  }

  dispose() {
    super.dispose();
    this.game.smokes?.clear();
    this.props?.clear();
    this.meter?.dispose();
    this.effects?.dispose();
    this.fly.dispose();
  }
}

const KEYS = { KeyW: [0, 0, -1], KeyS: [0, 0, 1], KeyA: [-1, 0, 0], KeyD: [1, 0, 0], KeyE: [0, 1, 0], KeyQ: [0, -1, 0] };

/** How far the view turns for a pixel of mouse, in radians, and how long a press is still a click, in milliseconds. */
const TURN = 0.0026;
const CLICK = 220;
/** Metres a second: how fast it flies at first, and what the wheel can make of it. */
const [CRUISE, SLOWEST, FASTEST] = [14, 1.5, 80];

/**
 * Flying as in the game: the mouse looks, WASD moves, shift is faster and alt slower, the wheel sets the speed.
 * A click on the picture catches the mouse until the next one or Esc; holding a button down works as well.
 */
class Fly {
  constructor(stage) {
    this.stage = stage;
    this.pressed = new Set();
    this.angles = new THREE.Euler(0, 0, 0, "YXZ");
    this.position = new THREE.Vector3();
    this.speed = Number(localStorage.getItem("fly-speed")) || CRUISE;
    this.last = 0;
    const canvas = stage.renderer.domElement;
    const listen = (target, type, react, options) => {
      target.addEventListener(type, react, options);
      return () => target.removeEventListener(type, react, options);
    };
    this.undo = [
      listen(canvas, "pointerdown", (event) => {
        if (event.button > 0) return;
        if (this.caught) return document.exitPointerLock();
        // Dragging takes off from whatever is on screen.
        if (stage.mode !== "free") this.pending = [event.clientX, event.clientY];
        canvas.setPointerCapture(event.pointerId);
        this.drag = [event.clientX, event.clientY];
        this.pressedAt = event.timeStamp;
      }),
      listen(canvas, "pointermove", (event) => {
        const { clientX: x, clientY: y } = event;
        if (this.caught) return this.turn(event.movementX, event.movementY);
        if (!this.drag) return;
        if (this.pending) {
          if (Math.hypot(x - this.pending[0], y - this.pending[1]) < 6) return;
          this.pending = null;
          stage.onTakeOff?.();
        }
        this.turn(x - this.drag[0], y - this.drag[1]);
        this.drag = [x, y];
      }),
      listen(canvas, "pointerup", (event) => {
        const click = this.drag && event.pointerType === "mouse" && event.timeStamp - this.pressedAt < CLICK;
        this.drag = this.pending = null;
        // Where the browser refuses, dragging still works.
        if (click && stage.mode === "free") Promise.resolve(canvas.requestPointerLock()).catch(() => {});
      }),
      listen(canvas, "pointercancel", () => (this.drag = this.pending = null)),
      listen(canvas, "wheel", (event) => {
        if (stage.mode !== "free") return;
        event.preventDefault();
        this.speed = Math.max(SLOWEST, Math.min(FASTEST, this.speed * (event.deltaY < 0 ? 1.2 : 1 / 1.2)));
        localStorage.setItem("fly-speed", this.speed);
      }, { passive: false }),
      listen(window, "keydown", ({ code, target, ctrlKey, metaKey }) => KEYS[code] && !ctrlKey && !metaKey && !/INPUT|SELECT|TEXTAREA/.test(target.tagName) && this.pressed.add(code)),
      listen(window, "keyup", ({ code }) => this.pressed.delete(code)),
      listen(window, "blur", () => {
        this.pressed.clear();
        this.hurry = 1;
      }),
      ...["keydown", "keyup"].map((type) => listen(window, type, ({ shiftKey, altKey }) => (this.hurry = shiftKey ? 3 : altKey ? 0.3 : 1))),
    ];
  }

  /** Whether the mouse is held by the picture, as in the game. */
  get caught() {
    return document.pointerLockElement === this.stage.renderer.domElement;
  }

  /** Mouse to the right looks right, mouse up looks up; zoomed in, it turns less. */
  turn(right, down) {
    const scale = TURN * Math.min(1, this.stage.camera.fov / FREE_FOV);
    this.angles.y -= right * scale;
    this.angles.x = Math.max(-1.55, Math.min(1.55, this.angles.x - down * scale));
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
    this.glide = (this.glide ?? new THREE.Vector3()).lerp(way.multiplyScalar(this.speed * (this.hurry ?? 1)), 1 - Math.exp(-seconds * 12));
    this.position.addScaledVector(this.glide, seconds);
    this.fov = (this.fov ?? FREE_FOV) + (FREE_FOV - (this.fov ?? FREE_FOV)) * (1 - Math.exp(-seconds * 6));
    const { camera } = this.stage;
    camera.position.copy(this.position);
    camera.quaternion.setFromEuler(this.angles);
    this.stage.setFov(this.fov);
  }

  dispose() {
    if (this.caught) document.exitPointerLock();
    for (const undo of this.undo) undo();
  }
}
