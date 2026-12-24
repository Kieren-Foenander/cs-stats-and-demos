// The stage a movie is filmed on: draws any moment of any shot, one at a time
// and as slowly as it takes.
import * as THREE from "three";
import { clock } from "../clock.js";
import { ReplayStage } from "../replay3d.js";
import { SECOND } from "../round.js";
import { FOV, place, radians } from "../stage.js";

/** Beyond this many metres the shadows of people are not worth following. */
const NEAR = 8;
/** How long a kill shakes the picture, and a whip lasts, in seconds. */
const KNOCK = 0.16;
const WHIP = 0.15;
/** How long the picture takes to rush at a target, in seconds. */
const RUSH = 0.16;
/** How far a whip turns, in degrees. */
const SWEEP = 42;
/** How light paint is where it is dark, before the picture is exposed. */
const GLOW = 0.09;
const INCH = 0.0254;

/** The value at a fractional place of a list. */
const between = (list, at) => {
  const low = Math.max(0, Math.min(list.length - 1, Math.floor(at)));
  const high = Math.min(list.length - 1, low + 1);
  return [list[low], list[high], Math.min(1, Math.max(0, at - low))];
};
const mix = (a, b, share) => a + (b - a) * share;
const turned = (a, b, share) => a + ((((b - a + 540) % 360) + 360) % 360 - 180) * share;

/** The knock of a kill at `second` of a shot, 1 as it happens. */
export function knock(shot, second) {
  return shot.kills.reduce((most, [at]) => (second >= at ? Math.max(most, Math.exp((at - second) / KNOCK)) : most), 0);
}

/** How many times closer a shot is at a second of it. */
function rush({ zoom, kills }, second) {
  const since = second - (kills[0]?.[0] ?? Infinity);
  return since > 0 ? 1 + (zoom - 1) * (1 - (1 - Math.min(1, since / RUSH)) ** 3) + 0.05 * (zoom > 1) * since : 1;
}

export class FilmStage extends ReplayStage {
  constructor(element, { reel, round, ...stage }) {
    super(element, { ...stage, round, player: reel.hero });
    this.reel = reel;
    this.mode = "film";
    this.names = false;
    this.moment = null;
  }

  /** Nobody else will be looked through, which leaves more room for sharp textures. */
  onlookers() {
    return [];
  }

  /** Nothing moves by itself here. */
  loop() {}

  resize() {
    const [width, height] = this.reel?.size ?? [this.element.clientWidth, this.element.clientHeight];
    this.element.style.cssText = `width:${width}px;height:${height}px`;
    super.resize();
  }

  /** Everything of a round, however long it takes. */
  async enter(round) {
    if (this.round !== round) {
      await super.setRound(round);
      await this.work;
    }
    this.still = false;
  }

  /** Where the camera is at a second of a shot, or null out of someone's eyes. */
  viewAt(shot, second) {
    if (!shot.views.length) return null;
    const [a, b, share] = between(shot.views, second * this.reel.places);
    const [x, y, z, pitch, yaw, roll, fov, focus, open] = a.map((value, part) => (part === 4 ? turned : mix)(value, b[part], share));
    return { at: [x, y, z], pitch, yaw, roll, fov, focus: focus * INCH, reach: open * INCH };
  }

  tickAt(shot, second) {
    const [a, b, share] = between(shot.ticks, second * this.reel.places);
    return mix(a, b, share);
  }

  /** Loads the sharp textures for wherever the camera goes in a shot. */
  async scout(shot) {
    const last = shot.seconds;
    for (const share of [0, 0.25, 0.5, 0.75, 1]) {
      this.set(shot, share * last * 0.999, {});
      this.aim(this.viewpoint(), this.watching());
      this.camera.updateMatrixWorld();
      this.game.detail.looked = -Infinity;
      this.game.lookBehind(this.camera);
      await this.game.sharpen(this.camera);
    }
  }

  /** `lens` is where on the lens this picture is taken, from -1 to 1 across and up. */
  set(shot, second, { lens = [0, 0], next = null }) {
    this.moment = { shot, second, lens, next };
    this.tick = this.tickAt(shot, second);
    this.chosen = shot.seat ?? this.reel.hero;
    clock.now = () => (this.tick / SECOND) * 1000;
  }

  /** Paints `board`, a picture that says `words`, where a shot wants the clock, or nothing. */
  paint(shot, board) {
    const { effects } = this;
    if (!effects) return;
    effects.painted = [];
    if (!shot.wall || !board) return;
    const { marks } = effects.cards;
    if (!this.board) {
      this.board = new THREE.CanvasTexture(board.canvas);
      this.board.colorSpace = THREE.SRGBColorSpace;
      this.board.generateMipmaps = false;
      this.board.minFilter = THREE.LinearFilter;
      marks.own("clock", this.board);
    }
    if (board.words !== this.words) this.board.needsUpdate = true;
    this.words = board.words;
    const bright = 1 + 0.7 * board.beat;
    effects.painted = [{ material: "clock", mark: { ...shot.wall, tint: [bright, bright, bright], alpha: GLOW } }];
  }

  viewpoint() {
    return this.moment.shot.seat;
  }

  watching() {
    return this.moment.shot.seat;
  }

  /** The turn of the camera as it whips out of one shot and into the next. */
  whip() {
    const { shot, second, next } = this.moment;
    const ease = (left) => Math.max(0, 1 - left / WHIP) ** 2;
    if (shot.enter === "whip" && second < WHIP) return SWEEP * ease(second);
    if (next?.enter === "whip" && shot.seconds - second < WHIP) return -SWEEP * ease(shot.seconds - second);
    return 0;
  }

  aim(viewpoint) {
    const { shot, second, lens } = this.moment;
    const { camera } = this;
    const hit = knock(shot, second);
    if (viewpoint !== null) {
      const wide = this.fovOf(viewpoint);
      const fov = (2 * Math.atan(Math.tan(radians(wide) / 2) / rush(shot, second)) * 180) / Math.PI;
      this.eye(viewpoint, fov * (wide < FOV - 1 ? 1 : 1 - 0.055 * hit), this.round.dead(viewpoint, this.tick) ? [] : this.round.punch(viewpoint, this.tick));
    } else {
      const { at, pitch, yaw, roll, fov, focus, reach } = this.viewAt(shot, second);
      // Nobody holds a camera perfectly still.
      const sway = [0.21, 0.34].map((pace, axis) => Math.sin(second * pace * 6.28 + axis * 2) * 0.22 + Math.sin(second * pace * 14.3 + axis) * 0.07);
      this.look(at, new THREE.Euler(-radians(pitch + sway[0]), radians(yaw + sway[1]) + Math.PI, radians(-roll), "YXZ"), fov * (1 - 0.03 * hit));
      const [right, up, back] = [0, 1, 2].map((column) => new THREE.Vector3().setFromMatrixColumn(camera.matrix.makeRotationFromQuaternion(camera.quaternion), column));
      const sharp = camera.position.clone().addScaledVector(back, -focus);
      camera.position.addScaledVector(right, lens[0] * reach).addScaledVector(up, lens[1] * reach);
      // What is in focus stays where it is in the picture.
      const way = sharp.sub(camera.position).normalize();
      camera.quaternion.premultiply(new THREE.Quaternion().setFromUnitVectors(back.negate(), way));
    }
    const sweep = this.whip();
    if (sweep) camera.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), radians(sweep)));
  }

  /** The body of someone alone, or null while they are not on the map. */
  body(seat) {
    const actor = this.actors[seat];
    const body = actor && Object.values(actor.sides).find((side) => side?.root?.visible && side.root.parent);
    return body?.root ?? null;
  }

  /** Where whoever a shot is about is across the picture, from 0 to 1. */
  across(shot) {
    const body = this.body(shot.about ?? -1);
    if (!body) return 0.5;
    return (new THREE.Vector3().setFromMatrixPosition(body.matrixWorld).project(this.camera).x + 1) / 2;
  }

  centre(watched) {
    if (watched !== null) return super.centre(watched);
    const { focus } = this.viewAt(this.moment.shot, this.moment.second);
    const ahead = new THREE.Vector3(0, 0, -Math.min(focus, NEAR)).applyQuaternion(this.camera.quaternion);
    return this.camera.position.clone().add(ahead);
  }
}
