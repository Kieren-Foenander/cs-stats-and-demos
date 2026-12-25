// What players wear and hold. Turns the numbers Demos use into models and
// materials; painted ones are made once and shared by everyone who shows them.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import * as SkeletonUtils from "three/addons/utils/SkeletonUtils.js";
import { download } from "./download.js";
import { Finishes } from "./finish.js";
import { addName, addStickers, attach, setCount } from "./marks.js";
import { CASTERS } from "./scene.js";
import { INCH } from "./surface.js";
import { Textures } from "./textures.js";
import { Turns } from "./turns.js";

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
/** About how many milliseconds it takes to dress a model; a round brings about a hundred. */
const DRESSING = 2;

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
    const loading = download(`/assets/${name}.glb`).then((bytes) => loader.parseAsync(bytes, "")).then((gltf) => {
      gltf.scene.traverse(({ geometry }) => geometry?.attributes.tangent && geometry.setAttribute("frame", geometry.attributes.tangent));
      return gltf;
    });
    // A failed download should be tried again, not remembered.
    loading.catch(() => loaded.delete(name));
    loaded.set(name, loading);
  }
  return loaded.get(name);
}

/** What the exporter noted about a mesh's material. */
const vmatOf = (node) => node.material?.userData.vmat;
/** The place for a sticker that covers all of a part. */
const WHOLE = [0, 0, 1, 0];
/** Not drawn, but stickers run on over it where a gun has a gap. */
const bridges = (node) => /sticker_gaps/.test(vmatOf(node)?.Name);
/** The exporter's name of the part a mesh belongs to. */
const nameOf = (node) => `${node.parent?.name} ${node.name}`;

/** Skeletons keep their pose on the graphics card, until the materials go. */
function letGo(meshes, [material]) {
  const skeletons = new Set(meshes.map(({ skeleton }) => skeleton).filter(Boolean));
  material?.addEventListener("dispose", () => skeletons.forEach((skeleton) => skeleton.dispose()));
}

export class Looks {
  constructor(game) {
    this.game = game;
    /** `turns.watching` keeps new things from holding up the picture. */
    this.turns = new Turns();
    this.textures = new Textures(game.renderer, game.map, this.turns);
    this.guns = new Map();
    this.items = new WeakMap();
  }

  /** Reads the numbers. Without them everyone has the default looks. */
  async open() {
    const [reply, body] = await Promise.all([fetch("/assets/looks.json"), fetch("/assets/ragdoll.json")]);
    /** What bodies are made of, for when they fall. */
    this.body = body.ok ? await body.json() : null;
    this.book = reply.ok ? await reply.json() : null;
    if (this.book) this.finishes = new Finishes(this.game.renderer, this.game.map, this.book, this.turns);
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
    const before = this.items.get(item)?.[side];
    if (before) return before;
    const name = this.book?.guns[item?.definition] ?? model;
    if (!name) return null;
    const own = name === "knife_ct" && side === 2 ? "knife_t" : name;
    const { stickers = [], statTrak = null, nameTag = "", charm = null } = item ?? {};
    const gun = { model: own, paint: this.paint(item?.paint), stickers, statTrak, nameTag, charm };
    const id = JSON.stringify(gun);
    if (!this.guns.has(id)) this.guns.set(id, { id, ...gun });
    if (item) this.items.set(item, { ...this.items.get(item), [side]: this.guns.get(id) });
    return this.guns.get(id);
  }

  /** A material of a model, in its paint. */
  async material(vmat, paint, size, casts) {
    const plain = {
      name: vmat.Name, shader: vmat.ShaderName.replace(".vfx", ""),
      params: { ...vmat.IntParams, ...vmat.FloatParams, ...vmat.VectorParams }, textures: vmat.TextureParams ?? {},
    };
    const source = paint ? await this.finishes.paint(plain, paint, size) : plain;
    const material = this.furnish(source, { largest: size }, paint ? undefined : plain.params.g_vColorTint);
    material.userData.finish = source.key;
    if (!casts) material.uniforms.uCastOn = { value: 0 };
    await material.userData.ready;
    return material;
  }

  /** A material by its description, which has its textures for as long as it lasts. */
  furnish(source, usual, tint) {
    const { get, back } = this.textures.lend();
    const material = this.game.modelMaterial(source, { tint, textures: { get: (name, options) => get(name, { ...usual, ...options }) } });
    material.addEventListener("dispose", back);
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
   * picks its parts by name, `swap` replaces a material's description. Also
   * gives the `meshes` that stickers can go on.
   */
  async dress(gltf, point, { casts = false, paint = null, size = FAR, keep = () => true, swap = (vmat) => vmat }) {
    await this.turns.next(DRESSING);
    const root = SkeletonUtils.clone(gltf.scene);
    const made = new Map();
    const all = [];
    root.traverse((node) => node.isMesh && all.push(node));
    const meshes = all.filter((node) => vmatOf(node) && keep(nameOf(node)));
    await Promise.all(all.map(async (node) => {
      if (!meshes.includes(node) || bridges(node)) return node.removeFromParent();
      const vmat = swap(vmatOf(node));
      if (!made.has(vmat.Name)) made.set(vmat.Name, this.material(vmat, paint, size, casts));
      node.material = await made.get(vmat.Name);
      node.frustumCulled = false;
      // three.js would measure the posed body when it is first drawn, which takes too long.
      if (node.isSkinnedMesh) node.boundingSphere = node.geometry.boundingSphere;
      if (casts) node.layers.enable(CASTERS);
      node.onBeforeRender = () => this.game.follow(node.material, point);
    }));
    const materials = await Promise.all(made.values());
    letGo(meshes, materials);
    return { root, meshes, materials };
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
    const parts = new Map();
    body.root.traverse((node) => parts.has(node.name) || parts.set(node.name, node));
    const bone = (own) => {
      // Some gloves have bones that bodies lack.
      if (!parts.has(own.name)) {
        bone(own.parent).add(own);
        parts.set(own.name, own);
      }
      return parts.get(own.name);
    };
    for (const mesh of worn) {
      mesh.bind(new THREE.Skeleton(mesh.skeleton.bones.map(bone), mesh.skeleton.boneInverses), mesh.bindMatrix);
      body.root.add(mesh);
    }
    letGo(worn, hands.materials);
    return { root: body.root, materials: [...body.materials, ...hands.materials] };
  }

  /** A gun by itself, standing in its model's own place, with all that is on it. */
  async weapon(gun, point, { casts, size }) {
    const gltf = await load(`weapon-${gun.model}`);
    // Finishes from before CS2 only fit the old shape of a gun. Knives have just one.
    let both = false;
    gltf.scene.traverse(({ name }) => (both ||= name.includes("body_hd")));
    const older = Boolean(gun.paint?.legacy);
    const shape = older || !both ? "body_legacy" : "body_hd";
    const { root, meshes, materials } = await this.dress(gltf, point, { casts, size, paint: gun.paint, keep: (part) => !both || part.includes(shape) });
    const { places, points } = this.book?.marks[gun.model] ?? { places: {}, points: {} };
    const pointOf = (kind) => (older && points[`${kind}_legacy`]) || points[kind];
    const small = async (name) => {
      const part = await this.dress(await load(name), point, {});
      materials.push(...part.materials);
      return part;
    };
    const { stickers, statTrak, nameTag, charm } = gun;
    // Something missing only leaves a gun plainer.
    await Promise.allSettled([
      stickers.length && addStickers(this, root, meshes, places[shape], stickers).then((made) => materials.push(...made)),
      statTrak !== null && pointOf("stattrak") && small(gun.model.startsWith("knife") ? "part-stattrak-knife" : "part-stattrak").then(({ root: counter }) => {
        setCount(counter, statTrak);
        attach(root, counter, pointOf("stattrak"));
      }),
      nameTag && pointOf("nametag") && small("part-nametag").then(({ root: plate }) => {
        materials.push(addName(this, plate, nameTag));
        attach(root, plate, pointOf("nametag"));
      }),
      charm && small(`charm-${this.book.keychains[charm.kit]}`).then(async ({ root: figure, meshes }) => {
        if (charm.sticker) materials.push(...await addStickers(this, figure, meshes, [WHOLE], [{ place: 0, kit: charm.sticker, wear: 0, offset: [0, 0], rotation: 0 }]));
        const [x, y, z] = charm.offset;
        figure.position.set(y, z, x).multiplyScalar(INCH);
        root.updateMatrixWorld(true);
        root.getObjectByName("weapon_offset")?.attach(figure);
      }),
    ]);
    root.traverse((node) => {
      if (!node.isMesh || node.onBeforeRender !== THREE.Object3D.prototype.onBeforeRender) return;
      node.frustumCulled = false;
      node.onBeforeRender = () => this.game.follow(node.material, point);
    });
    return { root, materials };
  }

  dispose() {
    this.finishes?.dispose();
    this.textures.dispose();
  }
}
