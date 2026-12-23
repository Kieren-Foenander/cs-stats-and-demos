// The 3D duel viewer: one fight, from either side, bullet by bullet.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { VERDICTS, add, sub } from "./body.js";
import { FOV, Stage, UNIT, place, radians } from "./stage.js";

export class Viewer extends Stage {
  constructor(element, { me, enemy, shots, enemyName, ...stage }) {
    super(element, { ...stage, watched: [me, enemy] });
    Object.assign(this, { me, enemy, shots, enemyName });
    this.mode = "mine";
    this.tick = shots[0]?.tick ?? this.ticks.from;
    this.focus = null;
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.enabled = false;
    this.marks = new THREE.Group();
    this.scene.add(this.marks);
    this.buildShots();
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

  /** Names and markers drawn over the picture, so nobody has to be guessed. */
  drawTags() {
    const shot = this.focus;
    for (const [name, player, text, hidden] of [
      ["me", this.me, "You", this.viewpoint() === this.me],
      ["enemy", this.enemy, this.enemyName, this.viewpoint() === this.enemy],
    ]) {
      const state = hidden ? null : this.ticks.at(player, this.tickOf(player));
      const alive = state?.health > 0;
      this.tag(name, alive && add(state.origin, [0, 0, 80 - 18 * state.duck]), text);
    }
    const landed = shot && add(shot.origin, shot.bullet, shot.along);
    const pointed = shot && add(shot.origin, shot.aim, shot.along);
    const bullet = this.tag("bullet", landed, "Bullet");
    const aim = this.tag("aim", pointed, "Gun pointed here");
    const [bulletLabel, aimLabel] = ["bullet", "aim"].map((name) => this.labels.get(name));
    // Too close together to read as two places.
    if (bullet && aim && Math.hypot(bullet[0] - aim[0], bullet[1] - aim[1]) < 14) aimLabel.style.display = "none";
    aimLabel.classList.toggle("left", Boolean(bullet && aim && aim[0] < bullet[0]));
    bulletLabel.classList.toggle("left", Boolean(bullet && aim && aim[0] >= bullet[0]));
  }

  /** On a selected shot, its target is shown where the shooter saw it. */
  tickOf(player) {
    return this.focus && player !== this.shooterOf(this.focus) ? this.focus.seenTick : this.tick;
  }

  /** Whose eyes the camera is in, or null for the free camera. */
  viewpoint() {
    if (this.mode === "free") return null;
    if (this.focus) return this.shooterOf(this.focus);
    return this.mode === "mine" ? this.me : this.enemy;
  }

  draw() {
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
    this.pose(viewpoint, centre, (player) => this.tickOf(player));
    this.drawTags();
    const last = this.shots.findLast((shot) => this.shooterOf(shot) === viewpoint && shot.tick <= this.tick);
    // A bullet looked at up close would be behind the gun.
    const hands = this.focus ? null : this.drawHands(viewpoint, last ? this.tick - last.tick : Infinity);
    this.game.render(this.scene, this.camera, hands, centre);
  }

  shooterOf(shot) {
    return shot.mine ? this.me : this.enemy;
  }

  dispose() {
    super.dispose();
    this.controls.dispose();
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
