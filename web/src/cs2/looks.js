// What players wear and hold. Turns the numbers Demos use into models and
// materials; painted ones are made once and shared by everyone who shows them.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import * as SkeletonUtils from "three/addons/utils/SkeletonUtils.js";
import { Finishes } from "./finish.js";
import { CASTERS } from "./scene.js";
import { Textures } from "./textures.js";

/** Weapon names as Demos give them, where they differ from the model name. */
const RENAMED = {
  m4a1s: "m4a1_silencer", usps: "usp_silencer", p2000: "hkp2000", dualberettas: "elite", deserteagle: "deagle", r8revolver: "revolver",
  cz75auto: "cz75a", zeusx27: "taser", ppbizon: "bizon", sg553: "sg556", c4explosive: "c4", highexplosivegrenade: "hegrenade",
  incendiarygrenade: "incendiary", decoygrenade: "decoy", knifet: "knife_t",
};
const PLAIN = new Set(["ak47", "aug", "awp", "famas", "fiveseven", "g3sg1", "galilar", "glock18", "m249", "m4a4", "mac10", "mag7", "mp5sd", "mp7", "mp9", "negev", "nova",
  "p250", "p90", "sawedoff", "scar20", "ssg08", "tec9", "ump45", "xm1014", "flashbang", "smokegrenade", "molotov"]);
/** What someone wears who has no agent of their own, by side. */
const DEFAULT_AGENTS = { 2: "tm_phoenix", 3: "ctm_sas" };
/** Width of painted textures: held up close, and seen on others. */
export const CLOSE = 2048;
export const FAR = 1024;

export function gunModel(name) {
  const plain = name.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (RENAMED[plain]) return RENAMED[plain];
  if (PLAIN.has(plain)) return plain;
  return /knife|karambit|bayonet|dagger/.test(plain) ? "knife_ct" : null;
}

const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
const loaded = new Map();
export function load(name) {
  if (!loaded.has(name)) {
    const loading = loader.loadAsync(`/assets/${name}.glb`).then((gltf) => {
      gltf.scene.traverse(({ geometry }) => geometry?.attributes.tangent && geometry.setAttribute("frame", geometry.attributes.tangent));
      return gltf;
    });
    // A failed download should be tried again, not remembered.
    loading.catch(() => loaded.delete(name));
    loaded.set(name, loading);
  }
  return loaded.get(name);
}

/** What the exporter noted about a mesh's material; markers have none worth drawing. */
const vmatOf = (node) => {
  const vmat = node.material?.userData.vmat;
  return vmat && !/sticker_gaps/.test(vmat.Name) ? vmat : null;
};
/** The exporter's name of the part a mesh belongs to. */
const partOf = (node) => `${node.parent?.name} ${node.name}`;

export class Looks {
  constructor(game) {
    this.game = game;
    this.textures = new Textures(game.renderer, game.map);
    this.guns = new Map();
  }

  /** Reads the numbers. Without them everyone has the default looks. */
  async open() {
    const reply = await fetch("/assets/looks.json");
    this.book = reply.ok ? await reply.json() : null;
    if (this.book) this.finishes = new Finishes(this.game.renderer, this.game.map, this.book);
  }

  /** The model someone wears on a side. */
  agent(side, look) {
    return `agent-${this.book?.agents[look?.model?.[side === 2 ? "T" : "CT"]] ?? DEFAULT_AGENTS[side]}`;
  }

  /** The gloves in a look, or null for the agent's own. */
  gloves(look) {
    const model = this.book?.gloves[look?.gloves];
    return model ? { model, paint: this.paint(look.glovePaint) } : null;
  }

  paint(paint) {
    const { recipe, legacy } = this.book?.paints[paint?.kit] ?? {};
    return recipe ? { recipe, legacy: Boolean(legacy), seed: paint.seed, wear: paint.wear } : null;
  }

  /**
   * A gun to hold: by its `model` name, and as the exact `item` when that is
   * known. The same item always gives the same answer.
   */
  gun(model, item, side) {
    const name = this.book?.guns[item?.definition] ?? model;
    if (!name) return null;
    const own = name === "knife_ct" && side === 2 ? "knife_t" : name;
    const paint = this.paint(item?.paint);
    const id = [own, paint && [paint.recipe, paint.seed, paint.wear]].join();
    if (!this.guns.has(id)) this.guns.set(id, { id, model: own, paint });
    return this.guns.get(id);
  }

  /** A material of a model, in its paint. */
  async material(vmat, paint, size, casts) {
    const plain = {
      name: vmat.Name, shader: vmat.ShaderName.replace(".vfx", ""),
      params: { ...vmat.IntParams, ...vmat.FloatParams, ...vmat.VectorParams }, textures: vmat.TextureParams ?? {},
    };
    const source = paint ? await this.finishes.paint(plain, paint, size) : plain;
    const material = this.game.modelMaterial(source, { textures: this.textures });
    material.userData.finish = source.key;
    if (!casts) material.uniforms.uCastOn = { value: 0 };
    await material.userData.ready;
    return material;
  }

  /** Lets go of materials nothing shows any more. */
  free(materials) {
    for (const material of materials) {
      material.dispose();
      if (material.userData.finish) this.finishes.release(material.userData.finish);
    }
  }

  /**
   * A copy of a model whose materials are lit from where `point` is. `keep`
   * picks its parts by name, `swap` replaces a material's description.
   */
  async dress(gltf, point, { casts = false, paint = null, size = FAR, keep = () => true, swap = (vmat) => vmat }) {
    const root = SkeletonUtils.clone(gltf.scene);
    const made = new Map();
    const meshes = [];
    root.traverse((node) => node.isMesh && meshes.push(node));
    await Promise.all(meshes.map(async (node) => {
      const vmat = vmatOf(node) && keep(partOf(node)) && swap(vmatOf(node));
      if (!vmat) return node.removeFromParent();
      if (!made.has(vmat.Name)) made.set(vmat.Name, this.material(vmat, paint, size, casts));
      node.material = await made.get(vmat.Name);
      node.frustumCulled = false;
      if (casts) node.layers.enable(CASTERS);
      node.onBeforeRender = () => this.game.follow(node.material, point);
    }));
    return { root, materials: await Promise.all(made.values()) };
  }

  /** Someone's body, or only their arms when seen from `inside`. */
  async person(side, look, point, { inside, size }) {
    const gloves = this.gloves(look);
    const [agent, glove] = await Promise.all([load(this.agent(side, look)), gloves && load(gloves.model)]);
    const body = await this.dress(agent, point, {
      casts: !inside, size, keep: (part) => /firstperson/.test(part) === inside && !/defusekit/.test(part) && !(glove && /default_gloves/.test(part)),
    });
    if (!glove) return body;
    let skin;
    agent.scene.traverse((node) => /bare_arm/.test(vmatOf(node)?.Name) && (skin = vmatOf(node)));
    const hands = await this.dress(glove, point, {
      casts: !inside, size, paint: gloves.paint, keep: (part) => /viewmodel/.test(part) === inside, swap: (vmat) => (/bare_arm/.test(vmat.Name) ? (skin ?? vmat) : vmat),
    });
    // Gloves move with the bones of whoever wears them.
    const worn = [];
    hands.root.traverse((node) => node.isSkinnedMesh && worn.push(node));
    const bone = (own) => {
      const same = body.root.getObjectByName(own.name);
      // Some gloves have bones that bodies lack.
      if (!same) bone(own.parent).add(own);
      return same ?? own;
    };
    for (const mesh of worn) {
      mesh.bind(new THREE.Skeleton(mesh.skeleton.bones.map(bone), mesh.skeleton.boneInverses), mesh.bindMatrix);
      body.root.add(mesh);
    }
    return { root: body.root, materials: [...body.materials, ...hands.materials] };
  }

  /** A gun by itself, standing in its model's own place. */
  async weapon(gun, point, { casts, size }) {
    const gltf = await load(`weapon-${gun.model}`);
    // Finishes from before CS2 only fit the old shape of a gun. Knives have just one.
    const shape = gun.paint?.legacy ? "body_legacy" : "body_hd";
    let both = false;
    gltf.scene.traverse(({ name }) => (both ||= name.includes("body_hd")));
    return this.dress(gltf, point, { casts, size, paint: gun.paint, keep: (part) => !both || part.includes(shape) });
  }

  dispose() {
    this.finishes?.dispose();
    this.textures.dispose();
  }
}
