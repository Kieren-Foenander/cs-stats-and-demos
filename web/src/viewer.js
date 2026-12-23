// The 3D duel viewer. Everything is driven by one Demo tick, so scrubbing,
// slow motion and jumping between shots always show the same thing.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { Actor, Hands, gunModel, loadGun, loadPlayers } from "./cs2/people.js";
import { GameScene, SHADE } from "./cs2/scene.js";
import { VERDICTS, add, sub } from "./body.js";

const UNIT = 0.0254;
const ROW_BYTES = 28;
const EYE = 64;
const DUCKED_EYE = 46;
/** CS2's 90 degree horizontal view is measured on a 4:3 screen. */
const FOV = 73.74;
/** How far into the past a gun change or a death still shows, in ticks. */
const MEMORY = 64 * 3;
/** Metres around the middle of a person that hold all of them, gun and fall included. */
const BODY = 1.7;

/** Source space (z up, inches) to the exported models' space (y up, metres). */
const place = ([x, y, z]) => new THREE.Vector3(y * UNIT, z * UNIT, x * UNIT);
const radians = THREE.MathUtils.degToRad;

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

/** The last map stays on the graphics card, so the next duel opens at once. */
let kept = null;
function borrow(map) {
  if (kept?.map === map) return kept;
  release();
  const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.info.autoReset = true;
  const game = new GameScene(renderer, map);
  kept = { map, renderer, game, progress: null };
  kept.loading = game.load((share) => kept?.progress?.(share));
  return kept;
}
function release() {
  if (!kept) return;
  clearTimeout(kept.idle);
  kept.game.dispose();
  kept.renderer.dispose();
  kept.renderer.forceContextLoss();
  kept = null;
}

export class Viewer {
  constructor(stage, { map, ticks, me, enemy, shots, weapons, enemyName, settings, progress }) {
    Object.assign(this, { stage, ticks, me, enemy, shots, enemyName, settings });
    this.guns = weapons.map(gunModel);
    this.mode = "mine";
    this.zoom = { fov: FOV, turn: null };
    this.tick = shots[0]?.tick ?? ticks.from;
    this.focus = null;
    this.world = borrow(map);
    this.world.progress = progress;
    clearTimeout(this.world.idle);
    this.game = this.world.game;
    this.renderer = this.world.renderer;
    stage.prepend(this.renderer.domElement);
    this.scene = new THREE.Scene();
    this.scene.add(this.game.group);
    this.camera = new THREE.PerspectiveCamera(FOV, 1, 0.03, 900);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.marks = new THREE.Group();
    this.scene.add(this.marks);
    this.actors = [];
    this.labels = Object.fromEntries(["me", "enemy", "bullet", "aim"].map((name) => {
      const label = document.createElement("div");
      label.className = `tag ${name}`;
      stage.append(label);
      return [name, label];
    }));
    this.size = { width: 0, height: 0 };
    this.resizer = new ResizeObserver(() => this.resize());
    this.resizer.observe(stage);
    this.ready = this.build(map);
    this.buildShots();
    this.running = true;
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
      await this.game.compile(this, this.hands);
      this.loaded = true;
    }
    this.setMode(this.mode);
    return problems;
  }

  async addPeople() {
    const gltfs = await loadPlayers();
    if (!this.running) return;
    const gun = (state) => this.gunOf(state);
    for (let player = 0; player < this.ticks.players; player++) this.actors.push(new Actor(this.game, this.scene, gltfs, player, gun));
    this.hands = new Hands(this.game, gltfs, this.settings.viewmodel);
    this.resize();
    const held = new Set();
    for (const player of [this.me, this.enemy]) {
      for (let tick = this.ticks.from; tick < this.ticks.from + this.ticks.count; tick++) held.add(this.gunOf(this.ticks.row(player, tick)));
    }
    held.delete(null);
    await Promise.all([...this.actors, this.hands].map(({ ready }) => ready));
    // Other guns load a moment after they appear, and a missing one only leaves hands empty.
    await Promise.allSettled([...held].flatMap((name) => [...this.hands.sides, ...[this.me, this.enemy].flatMap((player) => this.actors[player].sides)].map((side) => side.pick(name))));
  }

  gunOf(state) {
    if (!state) return null;
    const gun = this.guns[state.weapon] ?? null;
    return gun === "knife_ct" && state.side === 2 ? "knife_t" : gun;
  }

  buildShots() {
    for (const shot of this.shots) {
      const color = VERDICTS[shot.verdict].color;
      const reach = shot.hit ? shot.along : Math.min(shot.worldDistance ?? shot.along + 200, shot.along + 600);
      const group = new THREE.Group();
      // Drawn from the gun rather than the eye, or it would be a dot in first person.
      const [x, y] = shot.bullet;
      const flat = Math.hypot(x, y) || 1;
      const gun = add(add(shot.origin, shot.bullet, 30), [(y / flat) * 7, (-x / flat) * 7, -8]);
      const end = add(shot.origin, shot.bullet, reach);
      const trail = tube(gun, end, 0.22, color, 0.95);
      const mark = new THREE.Mesh(new THREE.SphereGeometry(1.3 * UNIT, 16, 12), new THREE.MeshBasicMaterial({ color }));
      // Misses are marked where they passed the target; the line carries on.
      mark.position.copy(place(add(shot.origin, shot.bullet, Math.min(reach, shot.along))));
      group.add(trail, mark);
      group.userData = { shot, trail, mark };
      this.marks.add(group);
    }
  }

  setMode(mode) {
    this.mode = mode;
    this.controls.enabled = mode === "free";
    if (mode === "free") this.frameTarget();
  }

  /** Looks past the shooter's shoulder at whoever was being shot at. */
  frameTarget() {
    const shot = this.focus ?? this.shots.find((shot) => shot.tick >= this.tick) ?? this.shots.at(-1);
    const target = shot?.targetOrigin ?? this.ticks.at(this.enemy, this.tick)?.origin;
    if (!target) return;
    const centre = place(add(target, [0, 0, 42]));
    const from = shot ? place(shot.origin) : centre.clone().add(new THREE.Vector3(3, 1, 3));
    const back = from.sub(centre).setY(0).normalize();
    const side = new THREE.Vector3(back.z, 0, -back.x);
    this.controls.target.copy(centre);
    this.camera.position.copy(centre).addScaledVector(back, 3.1).addScaledVector(side, 1.1).add(new THREE.Vector3(0, 0.5, 0));
  }

  show(tick, focus = null) {
    const moved = focus !== this.focus;
    this.tick = tick;
    this.focus = focus;
    if (moved && focus && this.mode === "free") this.frameTarget();
  }

  /** What the player saw, at the game's own field of view. */
  eye(player) {
    const state = this.seen(player, this.tick);
    if (!state) return;
    const low = state.fallen === undefined ? 0 : Math.min(1, state.fallen / 30) * (EYE - 14);
    const eye = add(state.origin, [0, 0, EYE + (DUCKED_EYE - EYE) * state.duck - low]);
    this.look(eye, new THREE.Euler(-radians(state.pitch), radians(state.yaw) + Math.PI, 0, "YXZ"), FOV);
  }

  /** Someone at a tick. The dead stay where they fell, `fallen` ticks ago. */
  seen(player, tick) {
    const now = this.ticks.at(player, tick);
    if (now?.health > 0) return now;
    for (let back = 1; back < MEMORY; back++) {
      const state = this.ticks.row(player, Math.floor(tick) - back);
      if (state?.health > 0) return { ...state, velocity: [0, 0, 0], health: 0, fallen: tick - Math.floor(tick) + back - 1 };
    }
    return null;
  }

  /** The arms and gun, unless a bullet is being looked at up close. */
  drawHands(viewpoint) {
    if (!this.hands || viewpoint === null || this.focus) return null;
    const state = this.ticks.at(viewpoint, this.tick);
    if (!state?.health) return null;
    const gun = this.gunOf(state);
    const last = this.shots.findLast((shot) => this.shooterOf(shot) === viewpoint && shot.tick <= this.tick);
    let drawn = Infinity;
    for (let back = 1; back < 96; back++) {
      const before = this.ticks.row(viewpoint, Math.floor(this.tick) - back);
      if (!before) break;
      if (before.weapon !== state.weapon) {
        drawn = this.tick - Math.floor(this.tick) + back - 1;
        break;
      }
    }
    const shown = this.hands.update(state, gun, { fired: last ? this.tick - last.tick : Infinity, drawn }, this.camera);
    return shown ? this.hands : null;
  }

  /** The chosen bullet from the shooter's eye, zoomed in on the target. */
  closeUp(shot) {
    const middle = add(shot.targetOrigin, [0, 0, 38 - 10 * shot.targetDuck]);
    const landed = add(shot.origin, shot.bullet, shot.along);
    const wild = Math.min(110, Math.hypot(...sub(landed, middle)) * 1.25);
    const angle = 2 * Math.atan(Math.max(52, wild) / Math.max(40, shot.along));
    const facing = new THREE.Matrix4().lookAt(place(shot.origin), place(middle), new THREE.Vector3(0, 1, 0));
    this.look(shot.origin, new THREE.Euler().setFromRotationMatrix(facing), Math.min(FOV, THREE.MathUtils.radToDeg(angle)), true);
  }

  look(eye, turn, fov, settle = false) {
    const wanted = new THREE.Quaternion().setFromEuler(turn);
    this.camera.position.copy(place(eye));
    // Zooming in and out of a bullet eases; following the Demo does not lag.
    const ease = settle || this.settled ? 0.16 : 1;
    if (this.zoom.turn && ease < 1) this.zoom.turn.slerp(wanted, ease);
    else this.zoom.turn = wanted;
    if (this.settled && !settle && this.zoom.turn.angleTo(wanted) < 0.01) this.settled = false;
    if (settle) this.settled = true;
    this.zoom.fov += (fov - this.zoom.fov) * 0.14;
    this.camera.quaternion.copy(this.zoom.turn);
    this.setFov(this.zoom.fov);
  }

  setFov(fov) {
    if (Math.abs(this.camera.fov - fov) < 0.001) return;
    this.camera.fov = fov;
    this.camera.updateProjectionMatrix();
  }

  /** Names and markers drawn over the picture, so nobody has to be guessed. */
  tag(name, point, text) {
    const label = this.labels[name];
    const at = point && place(point).project(this.camera);
    const shown = at && at.z < 1 && Math.abs(at.x) < 1 && Math.abs(at.y) < 1;
    const display = shown ? "" : "none";
    if (label.style.display !== display) label.style.display = display;
    if (!shown) return null;
    if (label.textContent !== text) label.textContent = text;
    const { width, height } = this.size;
    const [x, y] = [((at.x + 1) / 2) * width, ((1 - at.y) / 2) * height];
    label.style.transform = `translate(${x}px, ${y}px)`;
    return [x, y];
  }

  drawTags() {
    const shot = this.focus;
    for (const [name, player, text, hidden] of [
      ["me", this.me, "You", this.viewpoint() === this.me],
      ["enemy", this.enemy, this.enemyName, this.viewpoint() === this.enemy],
    ]) {
      const tick = shot && player !== this.shooterOf(shot) ? shot.seenTick : this.tick;
      const state = hidden ? null : this.ticks.at(player, tick);
      const alive = state?.health > 0;
      this.tag(name, alive && add(state.origin, [0, 0, 80 - 18 * state.duck]), text);
    }
    const landed = shot && add(shot.origin, shot.bullet, shot.along);
    const pointed = shot && add(shot.origin, shot.aim, shot.along);
    const bullet = this.tag("bullet", landed, "Bullet");
    const aim = this.tag("aim", pointed, "Gun pointed here");
    // Too close together to read as two places.
    if (bullet && aim && Math.hypot(bullet[0] - aim[0], bullet[1] - aim[1]) < 14) this.labels.aim.style.display = "none";
    this.labels.aim.classList.toggle("left", Boolean(bullet && aim && aim[0] < bullet[0]));
    this.labels.bullet.classList.toggle("left", Boolean(bullet && aim && aim[0] >= bullet[0]));
  }

  /** Whose eyes the camera is in, or null for the free camera. */
  viewpoint() {
    if (this.mode === "free") return null;
    if (this.focus) return this.shooterOf(this.focus);
    return this.mode === "mine" ? this.me : this.enemy;
  }

  loop(now) {
    if (!this.running) return;
    this.frame = requestAnimationFrame((next) => this.loop(next));
    if (!this.loaded) return;
    this.onFrame?.(now);
    const viewpoint = this.viewpoint();
    for (const group of this.marks.children) {
      const { shot, trail, mark } = group.userData;
      const focused = shot === this.focus;
      group.visible = this.focus ? focused : shot.tick <= this.tick;
      const age = this.tick - shot.tick;
      trail.material.opacity = focused ? 0.55 : Math.max(0, 0.95 - age / 24);
      // Seen from the eye, a mark on a far wall would be a speck.
      const away = this.camera.position.distanceTo(mark.position) * Math.tan(radians(this.camera.fov / 2));
      mark.scale.setScalar(Math.max(0.6, away * (focused ? 0.34 : 0.22)));
    }
    if (viewpoint === null) {
      this.setFov(50);
      this.controls.update();
      this.zoom.turn = null;
    } else if (this.focus) this.closeUp(this.focus);
    else this.eye(viewpoint);
    this.camera.updateMatrixWorld();
    const middle = this.focus?.targetOrigin ?? this.ticks.at(this.enemy, this.tick)?.origin ?? this.ticks.at(this.me, this.tick)?.origin;
    const centre = middle ? place(middle) : this.camera.position;
    this.pose(viewpoint, centre);
    this.drawTags();
    this.game.render(this.scene, this.camera, this.drawHands(viewpoint), centre);
  }

  /** Moves everyone the camera or the light around `centre` can reach. */
  pose(viewpoint, centre) {
    const view = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse));
    for (const actor of this.actors) {
      // On a selected shot, show the target where the shooter saw it.
      const tick = this.focus && actor.player !== this.shooterOf(this.focus) ? this.focus.seenTick : this.tick;
      const state = this.seen(actor.player, tick);
      const body = state && new THREE.Sphere(place(add(state.origin, [0, 0, 36])), BODY);
      actor.update(state, tick, {
        seen: Boolean(body) && actor.player !== viewpoint && view.intersectsSphere(body),
        casts: Boolean(body) && body.center.distanceTo(centre) < SHADE * Math.SQRT2 + BODY,
      }, place);
    }
  }

  shooterOf(shot) {
    return shot.mine ? this.me : this.enemy;
  }

  resize() {
    const { clientWidth: width, clientHeight: height } = this.stage;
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
    this.controls.dispose();
    for (const actor of this.actors) actor.dispose();
    this.hands?.dispose();
    this.scene.remove(this.game.group);
    this.renderer.domElement.remove();
    // Hands the memory back when nobody opens another duel.
    if (kept) kept.idle = setTimeout(release, 120_000);
    for (const label of Object.values(this.labels)) label.remove();
  }
}

function tube(from, to, radius, color, opacity) {
  const [a, b] = [place(from), place(to)];
  const length = a.distanceTo(b);
  const mesh = new THREE.Mesh(
    new THREE.CylinderGeometry(radius * UNIT, radius * UNIT, length, 6),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false }),
  );
  mesh.position.copy(a).lerp(b, 0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.sub(a).normalize());
  return mesh;
}
