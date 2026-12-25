// Players and what they hold, posed from the Demo with the game's own
// animations: whole bodies for others, arms and gun for whoever you look out of.
import * as THREE from "three";
import { FAR, load } from "./looks.js";
import { fall, lying } from "./ragdoll.js";
import { CASTERS } from "./scene.js";
import { INCH } from "./surface.js";

const TICKS = 64;
/** About how many milliseconds a gun's further clips take to take in. */
const LEARNING = 0.5;

const PISTOLS = new Set(["cz75a", "deagle", "elite", "fiveseven", "glock18", "hkp2000", "p250", "revolver", "taser", "tec9", "usp_silencer"]);
const THROWN = new Set(["hegrenade", "flashbang", "smokegrenade", "decoy", "molotov", "incendiary"]);
/** Which body movements it builds on; its own clips only add the difference. */
const stance = (gun) => (!gun || gun.model.startsWith("knife") || THROWN.has(gun.model) ? "knife" : PISTOLS.has(gun.model) || gun.model === "c4" ? "pistol" : "rifle");

/** How everyone on a side moves; falling over is a clip of its own. */
async function movements(side) {
  const all = await Promise.all([load(side === 2 ? "player-t" : "player-ct"), load("fall"), load("defuse")]);
  return all.flatMap(({ animations }) => animations);
}

/** What a clip of a gun is for. Those that `add` only hold a difference, `upper` ones leave the legs alone. */
const CLIPS = [
  [/^view-(idle|draw|reload|pullpin|plant)/, (clip) => ({ kind: /-([a-z]+)/.exec(clip)[1] })],
  [/^view-throw_(over|under)hand/, (clip) => ({ kind: clip.includes("under") ? "toss" : "throw" })],
  [/^view-/, () => ({ kind: "shoot" })],
  [/^world-reload/, (clip) => ({ kind: clip.includes("crouch") ? "reloadLow" : "reloadBody", upper: true })],
  [/^world-throw/, (clip) => ({ kind: clip.includes("under") ? "tossBody" : "throwBody", upper: true })],
  [/^world-planting/, (clip) => ({ kind: clip.includes("crouch") ? "plantLow" : "plantBody" })],
  [/^world-shoot/, () => ({ kind: "kick", add: true })],
  [/crouch/, () => ({ kind: "crouch", add: true })],
  [/./, () => ({ kind: "stand", add: true })],
];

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
      this.bones = new Set();
      root.traverse(({ name }) => this.bones.add(name));
      this.upper = new Set();
      for (const top of ["spine_1", "wpnPivot"]) root.getObjectByName(top)?.traverse(({ name }) => this.upper.add(name));
      this.mixer = new THREE.AnimationMixer(root);
      for (const { name, duration, tracks } of clips) this.clips.set(name, new THREE.AnimationClip(name, duration, tracks.filter((track) => this.bones.has(track.name.split(".")[0]))));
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
      this.learn(slot, own, hold.animations);
      this.hand.add(slot.group);
      // Nice to have, so nothing waits for it. Knives have none.
      if (!gun.model.startsWith("knife")) load(`move-${gun.model}`).then(async ({ animations }) => {
        await this.looks.turns.next(LEARNING);
        if (this.held.get(gun) === slot) this.learn(slot, own, animations);
      }, () => {});
    });
    slot.ready.catch(() => this.held.delete(gun));
    return slot.ready;
  }

  /** Makes the clips of a gun move this body and its `own` parts. */
  learn(slot, own, animations) {
    for (const clip of animations) {
      const { kind, upper, add } = CLIPS.find(([name]) => name.test(clip.name))[1](clip.name);
      if (slot.clips[kind]) continue;
      const tracks = clip.tracks.flatMap((track) => {
        const [bone, property] = track.name.split(".");
        const target = own.get(bone) ?? (this.bones.has(bone) && (!upper || this.upper.has(bone)) ? bone : null);
        if (!target || bone === "weapon") return [];
        const copy = track.clone();
        copy.name = `${target}.${property}`;
        return [copy];
      });
      const name = (slot.clips[kind] = `${slot.name}-${kind}`);
      this.clips.set(name, new THREE.AnimationClip(name, clip.duration, tracks, add ? THREE.AdditiveAnimationBlendMode : THREE.NormalAnimationBlendMode));
    }
  }

  /** How many seconds a clip lasts, or -1 without it. */
  length(name) {
    return this.clips.get(name)?.duration ?? -1;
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

  /** `pose` lists [clip, weight, time in it]; `added` goes on top. `over` takes the place of both where it moves a bone. */
  strike(pose, added = [], over = null) {
    const total = pose.reduce((sum, [, weight]) => sum + weight, 0) || 1;
    const used = new Set();
    for (const [name, share, time] of [...pose, ...added.map(([name, weight, time]) => [name, weight * total, time]), ...(over ? [[over[0], over[1] * OVER * total, over[2]]] : [])]) {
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
/** Beside a weight this large all others vanish. */
const OVER = 1e4;
/** Gun parts share names between guns, so each gets a number. */
let guns = 0;

/** Ticks from the start of a throw until the grenade leaves the hand. */
export const LEAVES = 6;
const ease = (share) => share * share * (3 - 2 * share);

/** How many deaths of a player to remember. */
const FALLS = 8;
const SPINE = ["spine_1", "spine_2", "spine_3"];
const RUN = 225;
const WALK = 120;
const LEFT = new THREE.Vector3(1, 0, 0);

/** Turns the scene's axes into the game's. */
const GAME = new THREE.Quaternion(0.5, 0.5, 0.5, 0.5);
const SCENE = GAME.clone().invert();
const inGame = ({ x, y, z }) => [z / INCH, x / INCH, y / INCH];

/** Someone seen from outside. `look` and what `gunOf` gives come from Looks. */
export class Actor {
  constructor(looks, scene, player, { gunOf, doing, look }) {
    Object.assign(this, { looks, scene, player, gunOf, doing, look });
    this.sides = {};
    /** How they fell, by the tick of their death; the last few rounds can be gone back to. */
    this.falls = new Map();
  }

  /** The middle of their body, in the game's coordinates. */
  middle({ origin, fallen, death }) {
    const fell = this.falls.get(death?.tick);
    return fell ? lying(fell, fallen).find(({ bone }) => bone === "pelvis").at : [origin[0], origin[1], origin[2] + 36];
  }

  /** Their body on a side, made the first time it is needed. */
  body(side) {
    return (this.sides[side] ??= this.dress(side));
  }

  /** A bone of theirs as it was last posed, or null while they are nowhere to be seen. */
  bone(name) {
    const body = Object.values(this.sides).find(({ root }) => root?.parent);
    return body?.root.getObjectByName(name) ?? null;
  }

  /** Lets go of bodies on other sides than these. */
  keep(sides) {
    for (const [side, puppet] of Object.entries(this.sides)) {
      if (sides.includes(side)) continue;
      delete this.sides[side];
      puppet.dispose();
    }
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
    if (state.death && this.looks.body) return this.fall(puppet, state, place);
    this.rise(puppet);
    puppet.point.splice(0, 3, state.origin[0], state.origin[1], state.origin[2] + 40);
    this.stand(puppet, state, tick, place);
  }

  /** Poses them on their feet. */
  stand(puppet, state, tick, place) {
    const { root } = puppet;
    root.position.copy(place(state.origin));
    root.rotation.y = THREE.MathUtils.degToRad(state.yaw);
    // Clips skip bones they think have not moved, so undo the last lean first.
    for (const { bone, straight } of puppet.spine) bone.quaternion.copy(straight);
    puppet.pivot.position.copy(puppet.rest.position);
    puppet.pivot.quaternion.copy(puppet.rest.quaternion);
    if (state.fallen !== undefined) {
      puppet.hold(null);
      puppet.strike([["world-death_chest_a", 1, state.fallen / TICKS]]);
      // Lying still, clips leave the back alone too; without this it would sit up again.
      for (const { bone, straight } of puppet.spine) straight.copy(bone.quaternion);
      return;
    }
    const gun = this.gunOf(state, this.player, tick);
    const own = puppet.hold(gun);
    const { kind, age, since } = this.doing(this.player, tick);
    const time = age / TICKS;
    const low = state.duck > 0.5;
    if (kind === "plant" || kind === "defuse") {
      const clip = kind === "plant" ? own[low ? "plantLow" : "plantBody"] : low ? "world-defuse_crouch_loop_rifle" : "world-defuse_loop_rifle";
      const length = puppet.length(clip);
      if (length > 0) {
        puppet.strike([[clip, 1, kind === "plant" ? time : time % length]]);
        if (kind === "defuse") {
          // Both hands are at the bomb, and so are the eyes.
          puppet.hold(null);
          this.lean(puppet, state.pitch);
        }
        return;
      }
    }
    const busy = { reload: own[low ? "reloadLow" : "reloadBody"] ?? own.reloadBody, throw: own.throwBody, toss: own.tossBody }[kind];
    const left = busy ? puppet.length(busy) - time : -1;
    // Moves blend in and out in a moment instead of jumping.
    const share = Math.min(1, time / 0.12, left / 0.2);
    puppet.strike(steps(state, tick, stance(gun)), [[own.stand, 1 - state.duck, 0], [own.crouch, state.duck, 0], ...(since / TICKS < puppet.length(own.kick) ? [[own.kick, 1, since / TICKS]] : [])], share > 0 ? [busy, ease(share), time] : null);
    this.bare(puppet, gun, kind, age);
    if (share < 0.5 || kind === "reload") this.lean(puppet, state.pitch);
    else this.lean(puppet, state.pitch * 0.5);
  }

  /** From the pose they died in, their body falls as the game's own would. */
  fall(puppet, { origin, yaw, fallen, death }, place) {
    const { root } = puppet;
    if (puppet.limp !== death.tick) {
      this.rise(puppet);
      this.stand(puppet, { ...death.state, origin, yaw }, death.state.tick, place);
      puppet.hold(null);
      root.updateMatrixWorld(true);
      puppet.limp = death.tick;
      puppet.alive = [];
      root.traverse((node) => node.isBone && puppet.alive.push([node, node.position.clone(), node.quaternion.clone(), node.scale.clone()]));
    }
    if (!this.falls.has(death.tick)) {
      const [at, turned, size] = [new THREE.Vector3(), new THREE.Quaternion(), new THREE.Vector3()];
      const bones = this.looks.body.parts.map(({ bone }) => {
        root.getObjectByName(bone).matrixWorld.decompose(at, turned, size);
        return { at: inGame(at), turned: turned.premultiply(GAME).toArray() };
      });
      this.falls.set(death.tick, fall(this.looks.body, { bones, velocity: death.state.velocity, ...death.fall() }));
      if (this.falls.size > FALLS) this.falls.delete(this.falls.keys().next().value);
    }
    const lies = new Map(lying(this.falls.get(death.tick), fallen).map(({ bone, ...where }) => [bone, where]));
    const [x, y, z] = lies.get("pelvis").at;
    puppet.point.splice(0, 3, x, y, z + 12);
    // From the hips outwards, so that every bone knows where the one before it is.
    const size = new THREE.Vector3();
    const lay = (node) => {
      const where = node.isBone && lies.get(node.name);
      if (where) {
        const turned = new THREE.Quaternion(...where.turned).premultiply(SCENE);
        node.matrix.compose(place(where.at), turned, node.getWorldScale(size)).premultiply(node.parent.matrixWorld.clone().invert());
        node.matrix.decompose(node.position, node.quaternion, node.scale);
      }
      node.updateWorldMatrix(false, false);
      for (const child of node.children) if (child.isBone || child.children.length) lay(child);
    };
    lay(root);
  }

  /** Undoes a fall. Clips skip bones they think have not moved, so these go back to where clips left them. */
  rise(puppet) {
    if (puppet.limp === undefined) return;
    for (const [node, position, quaternion, scale] of puppet.alive) {
      node.position.copy(position);
      node.quaternion.copy(quaternion);
      node.scale.copy(scale);
    }
    puppet.limp = puppet.alive = undefined;
  }

  /** A grenade is gone once it has left the hand. */
  bare(puppet, gun, kind, age) {
    if (THROWN.has(gun?.model) && (kind === "throw" || kind === "toss") && age >= LEAVES) puppet.held.get(gun).group.visible = false;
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
    this.keep([]);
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

  /** Lets go of a player's arms on other sides than these. */
  keep(sides, player) {
    for (const [key, puppet] of this.owners) {
      const [owner, side] = key.split(" ");
      if (Number(owner) !== player || sides.includes(side)) continue;
      this.owners.delete(key);
      puppet.dispose();
    }
  }

  /** Where someone has their gun on screen, as their settings say. */
  hold({ fov = 60, x = 1, y = 1, z = -1, left = false }) {
    this.camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(fov) / 2) * 0.75));
    this.camera.updateProjectionMatrix();
    this.mirror = left ? -1 : 1;
    this.offset = new THREE.Vector3(-x * this.mirror, z, y).multiplyScalar(INCH);
  }

  /** `since` counts ticks: from the last bullet, and from taking the gun out. `doing` is what else goes on. */
  update(puppet, gun, since, camera, { kind, age } = {}) {
    for (const { root } of this.owners.values()) if (root && root !== puppet?.root) root.removeFromParent();
    if (!puppet?.root) return false;
    this.scene.add(puppet.root);
    const own = puppet.hold(gun);
    if (!own.idle) return false;
    const reach = (kind) => puppet.length(own[kind]);
    const [fired, drawn, time] = [since.fired / TICKS, since.drawn / TICKS, age / TICKS];
    const pose = () => {
      if (kind === "pullpin" && own.pullpin && drawn > time) return [own.pullpin, 1, time];
      if ((kind === "throw" || kind === "toss" || kind === "reload" || kind === "plant") && time < reach(kind)) return [own[kind], 1, time];
      // With another of the same in the bag, that one comes out.
      if ((kind === "throw" || kind === "toss") && own[kind] && time - reach(kind) < reach("draw")) return [own.draw, 1, time - reach(kind)];
      return fired < reach("shoot") ? [own.shoot, 1, fired] : drawn < reach("draw") ? [own.draw, 1, drawn] : [own.idle, 1, 0];
    };
    puppet.strike([pose()]);
    if (THROWN.has(gun.model) && (kind === "throw" || kind === "toss") && age >= LEAVES && time < reach(kind)) puppet.held.get(gun).group.visible = false;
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
