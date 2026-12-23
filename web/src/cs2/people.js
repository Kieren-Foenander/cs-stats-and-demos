// Players and what they hold, posed from the Demo with the game's own
// animations: whole bodies for others, arms and gun for whoever you look out of.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import * as SkeletonUtils from "three/addons/utils/SkeletonUtils.js";
import { CASTERS } from "./scene.js";
import { INCH } from "./surface.js";

const TICKS = 64;

/** Weapon names as Demos give them, where they differ from the model name. */
const RENAMED = {
  m4a1s: "m4a1_silencer", usps: "usp_silencer", p2000: "hkp2000", dualberettas: "elite", deserteagle: "deagle", r8revolver: "revolver",
  cz75auto: "cz75a", zeusx27: "taser", ppbizon: "bizon", sg553: "sg556", c4explosive: "c4", highexplosivegrenade: "hegrenade",
  incendiarygrenade: "incendiary", decoygrenade: "decoy", knifet: "knife_t",
};
const PLAIN = new Set(["ak47", "aug", "awp", "famas", "fiveseven", "g3sg1", "galilar", "glock18", "m249", "m4a4", "mac10", "mag7", "mp5sd", "mp7", "mp9", "negev", "nova",
  "p250", "p90", "sawedoff", "scar20", "ssg08", "tec9", "ump45", "xm1014", "flashbang", "smokegrenade", "molotov"]);
const PISTOLS = new Set(["cz75a", "deagle", "elite", "fiveseven", "glock18", "hkp2000", "p250", "revolver", "taser", "tec9", "usp_silencer"]);
const THROWN = new Set(["hegrenade", "flashbang", "smokegrenade", "decoy", "molotov", "incendiary"]);

export function gunModel(name) {
  const plain = name.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (RENAMED[plain]) return RENAMED[plain];
  if (PLAIN.has(plain)) return plain;
  return /knife|karambit|bayonet|dagger/.test(plain) ? "knife_ct" : null;
}
/** Which body movements it builds on; its own clips only add the difference. */
const stance = (gun) => (!gun || gun.startsWith("knife") || THROWN.has(gun) ? "knife" : PISTOLS.has(gun) || gun === "c4" ? "pistol" : "rifle");

const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
const loaded = new Map();
function load(name) {
  if (!loaded.has(name)) {
    const loading = loader.loadAsync(`/assets/${name}`).then((gltf) => {
      gltf.scene.traverse(({ geometry }) => geometry?.attributes.tangent && geometry.setAttribute("frame", geometry.attributes.tangent));
      return gltf;
    });
    // A failed download should be tried again, not remembered.
    loading.catch(() => loaded.delete(name));
    loaded.set(name, loading);
  }
  return loaded.get(name);
}
/** Both teams' models; falling over is a clip of its own. */
export async function loadPlayers() {
  const [fall, ...sides] = await Promise.all([load("fall.glb"), load("player-t.glb"), load("player-ct.glb")]);
  return sides.map((gltf) => ({ scene: gltf.scene, animations: [...gltf.animations, ...fall.animations] }));
}
/** A gun or grenade by itself. */
export const loadBody = (name) => load(`gun-${name}.glb`);
export const loadGun = (name) => Promise.all([load(`gun-${name}.glb`), load(`hold-${name}.glb`)]);

/** A copy of a model whose materials are lit from where `point` is. */
export function dress(game, gltf, point, waiting, casts) {
  const root = SkeletonUtils.clone(gltf.scene);
  const made = new Map();
  const drop = [];
  root.traverse((node) => {
    if (!node.isMesh) return;
    const vmat = node.material.userData.vmat;
    // Marks where stickers would go.
    if (!vmat || /sticker_gaps/.test(vmat.Name)) return drop.push(node);
    if (!made.has(vmat.Name)) {
      const material = game.modelMaterial({
        name: vmat.Name, shader: vmat.ShaderName.replace(".vfx", ""),
        params: { ...vmat.IntParams, ...vmat.FloatParams, ...vmat.VectorParams }, textures: vmat.TextureParams ?? {},
      });
      if (!casts) material.uniforms.uCastOn = { value: 0 };
      made.set(vmat.Name, material);
      waiting.push(material.userData.ready);
    }
    node.material = made.get(vmat.Name);
    node.frustumCulled = false;
    if (casts) node.layers.enable(CASTERS);
    node.onBeforeRender = () => game.follow(node.material, point);
  });
  for (const node of drop) node.removeFromParent();
  return { root, materials: [...made.values()] };
}

/** A skeleton that plays clips at an exact time instead of over time. */
class Puppet {
  constructor(game, gltf, casts) {
    this.game = game;
    this.casts = casts;
    /** Where its light is taken from, in the game's coordinates. */
    this.point = [0, 0, 0];
    this.waiting = [];
    const { root, materials } = dress(game, gltf, this.point, this.waiting, casts);
    this.root = root;
    this.materials = materials;
    this.hand = root.getObjectByName("wpn");
    this.mixer = new THREE.AnimationMixer(root);
    this.clips = new Map(gltf.animations.map((clip) => {
      clip.tracks = clip.tracks.filter((track) => root.getObjectByName(track.name.split(".")[0]));
      return [clip.name, clip];
    }));
    this.actions = new Map();
    this.held = new Map();
  }

  /** Guns hang from a `weapon` bone that the clips move as the player's `wpn`. */
  async pick(name) {
    if (this.held.has(name)) return this.held.get(name).ready;
    const slot = { group: new THREE.Group(), clips: {} };
    this.held.set(name, slot);
    slot.group.visible = false;
    this.hand.add(slot.group);
    slot.ready = loadGun(name).then(async ([gun, hold]) => {
      const waiting = [];
      const { root, materials } = dress(this.game, gun, this.point, waiting, this.casts);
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
      this.materials.push(...materials);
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
        slot.clips[kind] = `${name}-${kind}`;
        const adds = clip.name.startsWith("view-") ? THREE.NormalAnimationBlendMode : THREE.AdditiveAnimationBlendMode;
        this.clips.set(`${name}-${kind}`, new THREE.AnimationClip(`${name}-${kind}`, clip.duration, tracks, adds));
      }
      await Promise.all(waiting);
    });
    slot.ready.catch(() => this.held.delete(name));
    return slot.ready;
  }

  hold(name) {
    if (name) this.pick(name).catch(() => {});
    for (const [other, { group }] of this.held) group.visible = other === name;
    return this.held.get(name)?.clips ?? {};
  }

  /** Where the end of the barrel of a gun in hand is, along its bone; `at` is in game units. Null without that gun. */
  muzzle(name, { bone, at }) {
    const slot = this.held.get(name), node = this.root.visible && this.root.parent && slot?.group.visible && slot.group.getObjectByName(`${name}-${bone}`);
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
    this.root.removeFromParent();
    this.mixer.stopAllAction();
    for (const material of this.materials) material.dispose();
  }
}

const SPINE = ["spine_1", "spine_2", "spine_3"];
const RUN = 225;
const WALK = 120;
const LEFT = new THREE.Vector3(1, 0, 0);

/** Someone seen from outside. */
export class Actor {
  constructor(game, scene, gltfs, player, guns) {
    Object.assign(this, { scene, player, guns });
    this.sides = gltfs.map((gltf) => {
      const puppet = new Puppet(game, gltf, true);
      puppet.root.traverse((node) => {
        // Arms made for the first person view.
        if (/firstperson/.test(node.name)) node.visible = false;
      });
      puppet.root.visible = false;
      puppet.spine = SPINE.map((name) => puppet.root.getObjectByName(name)).filter(Boolean).map((bone) => ({ bone, straight: bone.quaternion.clone() }));
      // The gun has its own bone beside the spine, not on it.
      puppet.pivot = puppet.root.getObjectByName("wpnPivot");
      puppet.rest = { position: puppet.pivot.position.clone(), quaternion: puppet.pivot.quaternion.clone() };
      scene.add(puppet.root);
      return puppet;
    });
    this.ready = Promise.all(this.sides.flatMap(({ waiting }) => waiting));
  }

  /** Bodies can be `seen`, cast a shadow, or neither, and then cost nothing. */
  update(state, tick, { seen, casts }, place) {
    const shown = state && (seen || casts) ? state.side - 2 : -1;
    this.sides.forEach(({ root }, index) => {
      if (index !== shown) return root.removeFromParent();
      root.visible = true;
      if (!root.parent) this.scene.add(root);
    });
    if (shown < 0) return;
    const puppet = this.sides[shown];
    const { root } = puppet;
    // Counted too, because a gun can finish loading while its owner is hidden.
    const look = `${seen}${casts}${puppet.materials.length}`;
    if (puppet.look !== look) {
      puppet.look = look;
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
    const gun = this.guns(state);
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
    for (const puppet of this.sides) puppet.dispose();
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

/** The arms and gun of whoever the camera looks out of. */
export class Hands {
  constructor(game, gltfs, { fov = 60, x = 1, y = 1, z = -1 } = {}) {
    this.scene = new THREE.Scene();
    const vertical = 2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(fov) / 2) * 0.75);
    this.camera = new THREE.PerspectiveCamera(THREE.MathUtils.radToDeg(vertical), 1, 0.01, 20);
    this.offset = new THREE.Vector3(-x, z, y).multiplyScalar(INCH);
    this.sides = gltfs.map((gltf) => {
      const puppet = new Puppet(game, gltf, false);
      puppet.root.traverse((node) => {
        if (/thirdperson/.test(node.name)) node.visible = false;
      });
      puppet.root.visible = false;
      this.scene.add(puppet.root);
      return puppet;
    });
    this.ready = Promise.all(this.sides.flatMap(({ waiting }) => waiting));
  }

  /** `since` counts ticks: from the last bullet, and from taking the gun out. */
  update(state, gun, since, camera) {
    const shown = state ? state.side - 2 : -1;
    this.sides.forEach(({ root }, index) => (root.visible = index === shown));
    if (shown < 0) return false;
    const puppet = this.sides[shown];
    const own = puppet.hold(gun);
    if (!own.idle) return (puppet.root.visible = false);
    const reach = (kind) => (own[kind] ? puppet.clips.get(own[kind]).duration : -1);
    const [fired, drawn] = [since.fired / TICKS, since.drawn / TICKS];
    const pose = fired < reach("shoot") ? [own.shoot, 1, fired] : drawn < reach("draw") ? [own.draw, 1, drawn] : [own.idle, 1, 0];
    puppet.strike([pose]);
    const { root } = puppet;
    root.quaternion.copy(camera.quaternion).multiply(HALF_TURN);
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
    for (const puppet of this.sides) puppet.dispose();
  }
}
/** Models face along +z, cameras along -z. */
const HALF_TURN = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);
