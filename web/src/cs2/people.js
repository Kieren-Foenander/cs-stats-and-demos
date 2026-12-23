// Players and what they hold, posed from the Demo with the game's own
// animations: whole bodies for others, arms and gun for whoever you look out of.
import * as THREE from "three";
import { FAR, load } from "./looks.js";
import { CASTERS } from "./scene.js";
import { INCH } from "./surface.js";

const TICKS = 64;

const PISTOLS = new Set(["cz75a", "deagle", "elite", "fiveseven", "glock18", "hkp2000", "p250", "revolver", "taser", "tec9", "usp_silencer"]);
const THROWN = new Set(["hegrenade", "flashbang", "smokegrenade", "decoy", "molotov", "incendiary"]);
/** Which body movements it builds on; its own clips only add the difference. */
const stance = (gun) => (!gun || gun.model.startsWith("knife") || THROWN.has(gun.model) ? "knife" : PISTOLS.has(gun.model) || gun.model === "c4" ? "pistol" : "rifle");

/** How everyone on a side moves; falling over is a clip of its own. */
async function movements(side) {
  const all = await Promise.all([load(side === 2 ? "player-t" : "player-ct"), load("fall")]);
  return all.flatMap(({ animations }) => animations);
}

/** A skeleton that plays clips at an exact time instead of over time. */
class Puppet {
  /** `inside` is for the arms alone, as their owner sees them. */
  constructor(looks, { side, look, size, inside = false }) {
    Object.assign(this, { looks, size, casts: !inside, materials: [] });
    /** Where its light is taken from, in the game's coordinates. */
    this.point = [0, 0, 0];
    this.clips = new Map();
    this.actions = new Map();
    this.held = new Map();
    this.ready = Promise.all([looks.person(side, look, this.point, { inside, size }), movements(side)]).then(([{ root, materials }, clips]) => {
      this.root = root;
      this.materials.push(...materials);
      this.hand = root.getObjectByName("wpn");
      this.mixer = new THREE.AnimationMixer(root);
      for (const { name, duration, tracks } of clips) this.clips.set(name, new THREE.AnimationClip(name, duration, tracks.filter((track) => root.getObjectByName(track.name.split(".")[0]))));
    });
  }

  /** Guns hang from a `weapon` bone that the clips move as the player's `wpn`. */
  async pick(gun) {
    await this.ready;
    if (this.held.has(gun)) return this.held.get(gun).ready;
    const slot = { group: new THREE.Group(), clips: {} };
    this.held.set(gun, slot);
    slot.group.visible = false;
    slot.ready = Promise.all([this.looks.weapon(gun, this.point, this), load(`hold-${gun.model}`)]).then(([{ root, materials }, hold]) => {
      // Dropped again while it was loading.
      if (this.held.get(gun) !== slot) return this.looks.free(materials);
      const name = (slot.name = `gun${++guns}`);
      root.updateMatrixWorld(true);
      const grip = root.getObjectByName("weapon");
      if (grip) root.matrix.copy(grip.matrixWorld).invert();
      root.matrixAutoUpdate = false;
      // Gun parts share names between guns; clips must find their own.
      const own = new Map();
      root.traverse((node) => {
        if (!node.isBone) return;
        own.set(node.name, `${name}-${node.name}`);
        node.name = own.get(node.name);
      });
      slot.materials = materials;
      slot.group.add(root);
      const known = (bone) => this.root.getObjectByName(bone);
      for (const clip of hold.animations) {
        const tracks = clip.tracks.flatMap((track) => {
          const [bone, property] = track.name.split(".");
          const target = own.get(bone) ?? (known(bone) ? bone : null);
          if (!target || bone === "weapon") return [];
          const copy = track.clone();
          copy.name = `${target}.${property}`;
          return [copy];
        });
        const kind = /^view-(idle|draw)/.exec(clip.name)?.[1] ?? (clip.name.startsWith("view-") ? "shoot" : /crouch/.test(clip.name) ? "crouch" : "stand");
        slot.clips[kind] ??= `${name}-${kind}`;
        const adds = clip.name.startsWith("view-") ? THREE.NormalAnimationBlendMode : THREE.AdditiveAnimationBlendMode;
        this.clips.set(`${name}-${kind}`, new THREE.AnimationClip(`${name}-${kind}`, clip.duration, tracks, adds));
      }
      this.hand.add(slot.group);
    });
    slot.ready.catch(() => this.held.delete(gun));
    return slot.ready;
  }

  hold(gun) {
    if (gun && !this.held.has(gun)) this.pick(gun).catch(() => {});
    for (const [other, { group }] of this.held) group.visible = other === gun;
    return this.held.get(gun)?.clips ?? {};
  }

  /** Has these guns ready, and lets go of all others. */
  carry(guns) {
    for (const [gun, slot] of this.held) {
      if (guns.includes(gun)) continue;
      this.held.delete(gun);
      this.drop(slot);
    }
    // A gun that is missing only leaves hands empty.
    return Promise.all([this.ready, Promise.allSettled(guns.map((gun) => this.pick(gun)))]);
  }

  drop({ group, clips, materials = [] }) {
    group.removeFromParent();
    this.looks.free(materials);
    for (const name of Object.values(clips)) {
      this.actions.get(name)?.stop();
      this.actions.delete(name);
      this.mixer.uncacheClip(this.clips.get(name));
      this.clips.delete(name);
    }
  }

  /** Where the end of the barrel of a gun in hand is, along its bone; `at` is in game units. Null without that gun. */
  muzzle(model, { bone, at }) {
    const [gun, slot] = [...this.held].find(([, { group }]) => group.visible) ?? [];
    const node = this.root?.parent && gun?.model === model && slot.group.getObjectByName(`${slot.name}-${bone}`);
    if (!node) return null;
    node.updateWorldMatrix(true, false);
    return new THREE.Matrix4().makeTranslation(new THREE.Vector3(...at).multiplyScalar(INCH)).premultiply(node.matrixWorld);
  }

  /** `pose` lists [clip, weight, time in it]; `added` goes on top. */
  strike(pose, added = []) {
    const total = pose.reduce((sum, [, weight]) => sum + weight, 0) || 1;
    const used = new Set();
    for (const [name, share, time] of [...pose, ...added.map(([name, weight, time]) => [name, weight * total, time])]) {
      const weight = share / total;
      const clip = this.clips.get(name);
      if (!clip || weight < 0.001) continue;
      if (!this.actions.has(name)) this.actions.set(name, this.mixer.clipAction(clip));
      const action = this.actions.get(name);
      if (!action.isRunning()) action.reset().play();
      action.setEffectiveWeight(weight);
      action.time = Math.min(time, clip.duration);
      used.add(name);
    }
    for (const [name, action] of this.actions) if (!used.has(name)) action.stop();
    this.mixer.update(0);
  }

  dispose() {
    this.ready.then(() => {
      this.carry([]);
      this.root.removeFromParent();
      this.mixer.stopAllAction();
      this.looks.free(this.materials);
    }, () => {});
  }
}
/** Gun parts share names between guns, so each gets a number. */
let guns = 0;

const SPINE = ["spine_1", "spine_2", "spine_3"];
const RUN = 225;
const WALK = 120;
const LEFT = new THREE.Vector3(1, 0, 0);

/** Someone seen from outside. `look` and what `gunOf` gives come from Looks. */
export class Actor {
  constructor(looks, scene, player, { gunOf, look }) {
    Object.assign(this, { looks, scene, player, gunOf, look });
    this.sides = {};
  }

  /** Their body on a side, made the first time it is needed. */
  body(side) {
    return (this.sides[side] ??= this.dress(side));
  }

  dress(side) {
    const puppet = new Puppet(this.looks, { side, look: this.look, size: FAR });
    puppet.ready = puppet.ready.then(() => {
      const { root } = puppet;
      puppet.spine = SPINE.map((name) => root.getObjectByName(name)).filter(Boolean).map((bone) => ({ bone, straight: bone.quaternion.clone() }));
      // The gun has its own bone beside the spine, not on it.
      puppet.pivot = root.getObjectByName("wpnPivot");
      puppet.rest = { position: puppet.pivot.position.clone(), quaternion: puppet.pivot.quaternion.clone() };
    });
    return puppet;
  }

  /** Bodies can be `seen`, cast a shadow, or neither, and then cost nothing. */
  update(state, tick, { seen, casts }, place) {
    const shown = state && (seen || casts) ? state.side : null;
    for (const [side, { root }] of Object.entries(this.sides)) if (Number(side) !== shown) root?.removeFromParent();
    if (!shown) return;
    const puppet = this.body(shown);
    const { root } = puppet;
    if (!puppet.rest) return;
    if (!root.parent) this.scene.add(root);
    // Counted too, because a gun can finish loading while its owner is hidden.
    const drawn = `${seen}${casts}${[...puppet.held.values()].filter(({ materials }) => materials).length}`;
    if (puppet.drawn !== drawn) {
      puppet.drawn = drawn;
      root.traverse((node) => {
        if (!node.isMesh) return;
        node.layers[seen ? "enable" : "disable"](0);
        node.layers[casts ? "enable" : "disable"](CASTERS);
      });
    }
    puppet.point.splice(0, 3, state.origin[0], state.origin[1], state.origin[2] + 40);
    root.position.copy(place(state.origin));
    root.rotation.y = THREE.MathUtils.degToRad(state.yaw);
    // Clips skip bones they think have not moved, so undo the last lean first.
    for (const { bone, straight } of puppet.spine) bone.quaternion.copy(straight);
    puppet.pivot.position.copy(puppet.rest.position);
    puppet.pivot.quaternion.copy(puppet.rest.quaternion);
    if (state.fallen !== undefined) {
      puppet.hold(null);
      puppet.strike([["world-death_chest_a", 1, state.fallen / TICKS]]);
      return;
    }
    const gun = this.gunOf(state, this.player, tick);
    const own = puppet.hold(gun);
    puppet.strike(steps(state, tick, stance(gun)), [[own.stand, 1 - state.duck, 0], [own.crouch, state.duck, 0]]);
    this.lean(puppet, state.pitch);
  }

  /** Bends the back to look up or down, taking arms and gun along. */
  lean(puppet, pitch) {
    const { root, spine, pivot, rest } = puppet;
    rest.position.copy(pivot.position);
    rest.quaternion.copy(pivot.quaternion);
    for (const joint of spine) joint.straight.copy(joint.bone.quaternion);
    const last = spine.at(-1).bone;
    root.updateMatrixWorld(true);
    const upright = root.getWorldQuaternion(new THREE.Quaternion());
    const axis = LEFT.clone().applyQuaternion(upright);
    const turn = new THREE.Quaternion().setFromAxisAngle(axis, THREE.MathUtils.degToRad(pitch) / spine.length);
    const before = last.matrixWorld.clone();
    for (const { bone } of spine) {
      const parent = bone.parent.getWorldQuaternion(new THREE.Quaternion());
      const inside = parent.clone().invert().multiply(turn).multiply(parent);
      bone.quaternion.premultiply(inside);
      bone.updateMatrixWorld(true);
    }
    const carried = last.matrixWorld.clone().multiply(before.invert()).multiply(pivot.matrixWorld);
    carried.premultiply(pivot.parent.matrixWorld.clone().invert()).decompose(pivot.position, pivot.quaternion, pivot.scale);
  }

  dispose() {
    for (const puppet of Object.values(this.sides)) puppet.dispose();
  }
}

/** Mixes standing, walking, running and crouching the way someone moved. */
function steps(state, tick, kind) {
  const [vx, vy, vz] = state.velocity;
  const yaw = THREE.MathUtils.degToRad(state.yaw);
  const ahead = vx * Math.cos(yaw) + vy * Math.sin(yaw);
  const right = vx * Math.sin(yaw) - vy * Math.cos(yaw);
  const speed = Math.hypot(ahead, right);
  const clamp = (value) => Math.min(1, Math.max(0, value));
  const airborne = clamp((Math.abs(vz) - 110) / 60) * (1 - state.duck);
  const running = clamp((speed - WALK) / (RUN - WALK));
  const walking = clamp(speed / WALK) - running;
  const total = Math.abs(ahead) + Math.abs(right) || 1;
  const headings = { n: Math.max(0, ahead) / total, s: Math.max(0, -ahead) / total, e: Math.max(0, right) / total, w: Math.max(0, -right) / total };
  const phase = ((tick / TICKS) * 1.3) % 1;
  const standing = (1 - state.duck) * (1 - airborne);
  const creeping = clamp(speed / 60);
  const pose = [
    [`world-idle_${kind}`, standing * (1 - running - walking), 0],
    [`world-idle_crouch_${kind}`, state.duck * (1 - creeping), 0],
    [`world-jump_stand_${kind}`, airborne, 0.25],
  ];
  for (const [way, share] of Object.entries(headings)) {
    pose.push([`world-run_${way}_${kind}`, standing * running * share, phase * 0.733]);
    pose.push([`world-walk_${way}_${kind}`, standing * walking * share, phase]);
    pose.push([`world-crouch_${way}_${kind}`, state.duck * creeping * share, phase * 0.8]);
  }
  return pose;
}

/** The arms and guns of whoever the camera looks out of. */
export class Hands {
  constructor(looks) {
    this.looks = looks;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(60, 1, 0.01, 20);
    this.owners = new Map();
  }

  /** A player's own arms; `size` is how large to paint their gun. */
  arms(player, side, look, size = FAR) {
    const key = `${player} ${side}`;
    if (!this.owners.has(key)) this.owners.set(key, new Puppet(this.looks, { side, look, size, inside: true }));
    return this.owners.get(key);
  }

  /** Where someone has their gun on screen, as their settings say. */
  hold({ fov = 60, x = 1, y = 1, z = -1, left = false }) {
    this.camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(fov) / 2) * 0.75));
    this.camera.updateProjectionMatrix();
    this.mirror = left ? -1 : 1;
    this.offset = new THREE.Vector3(-x * this.mirror, z, y).multiplyScalar(INCH);
  }

  /** `since` counts ticks: from the last bullet, and from taking the gun out. */
  update(puppet, gun, since, camera) {
    for (const { root } of this.owners.values()) if (root && root !== puppet?.root) root.removeFromParent();
    if (!puppet?.root) return false;
    this.scene.add(puppet.root);
    const own = puppet.hold(gun);
    if (!own.idle) return false;
    const reach = (kind) => (own[kind] ? puppet.clips.get(own[kind]).duration : -1);
    const [fired, drawn] = [since.fired / TICKS, since.drawn / TICKS];
    const pose = fired < reach("shoot") ? [own.shoot, 1, fired] : drawn < reach("draw") ? [own.draw, 1, drawn] : [own.idle, 1, 0];
    puppet.strike([pose]);
    const { root } = puppet;
    root.quaternion.copy(camera.quaternion).multiply(HALF_TURN);
    root.scale.x = this.mirror;
    root.position.copy(this.offset).applyQuaternion(root.quaternion).add(camera.position);
    puppet.point.splice(0, 3, camera.position.z / INCH, camera.position.x / INCH, camera.position.y / INCH);
    this.camera.position.copy(camera.position);
    this.camera.quaternion.copy(camera.quaternion);
    return true;
  }

  resize(aspect) {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  dispose() {
    for (const puppet of this.owners.values()) puppet.dispose();
  }
}
/** Models face along +z, cameras along -z. */
const HALF_TURN = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);
