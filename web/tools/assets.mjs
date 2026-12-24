// Exports maps, players and what they hold from the local CS2 install for the browser.
//   bun run assets de_mirage de_cache     (no names: every map in your history)
// Nothing here starts CS2. Output stays in ~/.local/share/omarcs/web.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, open, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { dedup, meshopt, prune, resample, weld } from "@gltf-transform/functions";
import { MeshoptDecoder, MeshoptEncoder } from "meshoptimizer";
import { exportEffects } from "./effects.mjs";
import { readFinishes, readItems, readMarks, readStickers, resourceId } from "./items.mjs";
import { data as read } from "./kv3.mjs";
import { exportSounds } from "./sounds.mjs";
import { addSight, readVisibility } from "./sight.mjs";
import { backdropName, backdropView, exportWorld, readEntities, readGrade, readLighting, readSky } from "./world.mjs";

const run = promisify(execFile);
const home = homedir();
const data = join(process.env.XDG_DATA_HOME ?? join(home, ".local/share"), "omarcs");
const output = process.env.OMARCS_ASSETS ?? join(data, "web/v2");
const game = [
  join(home, ".local/share/Steam/steamapps/common/Counter-Strike Global Offensive/game/csgo"),
  join(home, ".steam/steam/steamapps/common/Counter-Strike Global Offensive/game/csgo"),
].find(existsSync);
const exporter = process.env.OMARCS_VRF ?? join(data, "vrf-21.2/Source2Viewer-CLI");

const PLAYERS = { ct: "ctm_sas", t: "tm_phoenix" };
const THROWN = ["grenade/_default_grenade", "grenade"];
/**
 * What a gun's model is called, then the folder and ending of its first-person
 * clips, and of its third-person ones where those are named differently.
 */
const GUNS = {
  ak47: ["rif", "rifle/rifle_ak", "ak"], aug: ["rif", "rifle/rifle_aug"], famas: ["rif", "rifle/rifle_famas"], galilar: ["rif", "rifle/rifle_galilar"],
  m4a1_silencer: ["rif", "rifle/_default_rifle", "rifle", "rifle/rifle_m4a1_silencer", "m4a1s"], m4a4: ["rif", "rifle/rifle_m4a4"], sg556: ["rif", "rifle/rifle_sg556"],
  awp: ["snip", "rifle/rifle_awp"], g3sg1: ["snip", "rifle/rifle_g3sg1"], scar20: ["snip", "rifle/rifle_scar20", "scar20", "rifle/rifle_scar"], ssg08: ["snip", "rifle/rifle_ssg08"],
  bizon: ["smg", "rifle/rifle_bizon"], mac10: ["smg", "rifle/rifle_mac10"], mp5sd: ["smg", "rifle/rifle_mp5sd"], mp7: ["smg", "rifle/rifle_mp7"],
  mp9: ["smg", "rifle/rifle_mp9"], p90: ["smg", "rifle/rifle_p90"], ump45: ["smg", "rifle/rifle_ump45"],
  mag7: ["shot", "rifle/rifle_mag7"], nova: ["shot", "rifle/rifle_nova"], sawedoff: ["shot", "rifle/rifle_sawedoff"], xm1014: ["shot", "rifle/rifle_xm1014"],
  m249: ["mach", "rifle/rifle_m249"], negev: ["mach", "rifle/rifle_negev"],
  cz75a: ["pist", "pistol/pistol_cz75a"], deagle: ["pist", "pistol/pistol_deagle"], elite: ["pist", "pistol/pistol_elite"], fiveseven: ["pist", "pistol/pistol_fiveseven"],
  glock18: ["pist", "pistol/pistol_glock18", "glock", "pistol/pistol_glock"], hkp2000: ["pist", "pistol/pistol_hkp2000", "hkp"], p250: ["pist", "pistol/pistol_p250"],
  revolver: ["pist", "pistol/pistol_revolver"], taser: ["pist", "pistol/pistol_taser"], tec9: ["pist", "pistol/pistol_tec9"],
  usp_silencer: ["pist", "pistol/_default_pistol", "pistol", "pistol/pistol_usp", "usp"],
  knife_ct: ["knife/knife_default_ct/weapon_knife_default_ct", "knife/_default_knife", "knife", "knife/default_ct", "default_ct"],
  knife_t: ["knife/knife_default_t/weapon_knife_default_t", "knife/knife_default_t", "default_t", "knife/default_t"],
  hegrenade: ["grenade/hegrenade/weapon_hegrenade", "grenade/grenade_hegrenade", "hegrenade", ...THROWN], flashbang: ["grenade/flashbang/weapon_flashbang", "grenade/grenade_flashbang", "flashbang", ...THROWN],
  smokegrenade: ["grenade/smokegrenade/weapon_smokegrenade", "grenade/grenade_smokegrenade", "smoke", ...THROWN], decoy: ["grenade/decoy/weapon_decoy", "grenade/_default_grenade", "grenade"],
  molotov: ["grenade/molotov/weapon_molotov", "grenade/grenade_molotov"], incendiary: ["grenade/incendiary/weapon_incendiarygrenade", "grenade/grenade_incendiary", "incendiary", ...THROWN],
  c4: ["c4/weapon_c4", "equipment/c4", "c4"],
};
const KNIVES = ["bayonet", "bowie", "butterfly", "canis", "cord", "css", "falchion", "flip", "gut", "karambit", "kukri", "m9", "navaja", "outdoor", "push", "skeleton", "stiletto", "tactical", "talon", "ursus"];
for (const name of KNIVES) GUNS[`knife_${name}`] = [`knife/knife_${name}/weapon_knife_${name}`, `knife/knife_${name}`];
/** Small parts that go on a gun. */
const PARTS = {
  stattrak: "weapons/models/shared/stattrak/stattrak_module", "stattrak-knife": "weapons/models/shared/stattrak/stattrak_module_knife",
  nametag: "weapons/models/shared/nametag/nametag_module",
};
/** Whose third-person shot is not named like the rest. */
const KICKS = { cz75a: "cz75", elite: "right1_elite" };
/** What people do with a gun other than hold and shoot it, in first and in third person. */
function moves(kind, folder, ending, outside, outsideEnding) {
  const [view, world] = ["anims/viewmodel", "anims/world"];
  if (kind.startsWith("c4")) return [`${view}/${folder}/plant_${ending}`, `${world}/${outside}/planting`, `${world}/${outside}/planting_crouch`];
  if (kind.startsWith("grenade")) {
    const throws = ["throw_overhand", "throw_underhand"];
    return [...["pullpin", ...throws].map((step) => `${view}/${folder}/${step}_${ending}`), ...throws.map((step) => `${world}/${THROWN.join(`/${step}_`)}`)];
  }
  // One of them is spelled with two underscores in the game.
  return [`${view}/${folder}/reload_${ending}`, ...["reload", "reload_crouch", "reload__crouch"].map((step) => `${world}/${outside}/${step}_${outsideEnding}`)];
}
const gunModel = (name, kind) => `weapons/models/${kind.includes("/") ? kind : `${name}/weapon_${kind}_${name}`}.vmdl`;
/** Only the T side's animations include the bomb. */
const holder = (name) => (name === "c4" ? PLAYERS.t : PLAYERS.ct);
const STANCES = ["idle", "idle_crouch"];
const STEPS = ["run_n", "run_s", "run_e", "run_w", "walk_n", "walk_s", "walk_e", "walk_w", "crouch_n", "crouch_s", "crouch_e", "crouch_w", "jump_stand"];

const MATERIALS = ["--gltf_export_materials", "--gltf_textures_adapt", "--gltf_export_extras"];

if (!game) fail("Could not find a local CS2 install.");
if (!existsSync(exporter)) fail(`Missing ${exporter}. Run \`omarcs serve\` once to install it.`);
await MeshoptEncoder.ready;
await MeshoptDecoder.ready;
await mkdir(output, { recursive: true });
const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ "meshopt.encoder": MeshoptEncoder, "meshopt.decoder": MeshoptDecoder });

const pak = join(game, "pak01_dir.vpk");
const people = Object.entries(PLAYERS).map(([side, model]) => () =>
  build(`player-${side}.glb`, pak, `agents/models/${model}/${model}.vmdl_c`, {
    meshes: /thirdperson|firstperson/,
    clips: ["rifle", "pistol", "knife"].flatMap((kind) => [...STANCES, ...STEPS].map((step) => `anims/world/${kind}/_default_${kind}/${step}_${kind}`)),
  }));
people.push(() => build("fall.glb", pak, "animation/anims/world/shared/death_chest_a.vnmclip_c", { meshes: null, clips: ["anims/world/shared/death_chest_a"] }));
people.push(() => make("effects.json", pak, (target, folder) => exportEffects(target, folder, pak, Object.fromEntries(Object.entries(GUNS).map(([name, [kind]]) => [name, gunModel(name, kind)])), vrf)));
people.push(() => make("sounds.json", pak, (target, folder) => exportSounds(target, folder, pak, Object.fromEntries(Object.entries(GUNS).map(([name, [, folder, ending = folder.split("_").pop()]]) => [name, [folder, ending]])), vrf)));
people.push(() => make("ragdoll.json", pak, exportBody));
const guns = Object.entries(GUNS).flatMap(([name, [kind, folder, ending = folder.split("_").pop(), outside = folder, outsideEnding = ending]]) => [
  () => build(`weapon-${name}.glb`, pak, `${gunModel(name, kind)}_c`, { meshes: /body/ }),
  // How the arms hold it in first person, and how that differs from its kind in third.
  () => build(`hold-${name}.glb`, pak, `agents/models/${holder(name)}/${holder(name)}.vmdl_c`, {
    meshes: null,
    clips: ["idle", "idle1", "shoot1", "shoot_right1", "light_miss1", "draw"].map((step) => `anims/viewmodel/${folder}/${step}_${ending}`),
    beside: STANCES.map((step) => `animation/anims/world/${outside}/${step}_${outsideEnding}`),
  }),
  ...(kind.startsWith("knife") ? [] : [() => build(`move-${name}.glb`, pak, `agents/models/${holder(name)}/${holder(name)}.vmdl_c`, {
    meshes: null, clips: moves(kind, folder, ending, outside, outsideEnding),
    // The kick of a shot is a difference too.
    beside: /grenade|c4/.test(kind) ? [] : [`animation/anims/world/${outside}/shoot_${KICKS[name] ?? outsideEnding}`],
  })]),
]);
people.push(() => build("defuse.glb", pak, `agents/models/${PLAYERS.ct}/${PLAYERS.ct}.vmdl_c`, { meshes: null, clips: ["defuse_loop_rifle", "defuse_crouch_loop_rifle"].map((name) => `anims/world/shared/defuse/${name}`) }));
const archives = { pak, shaders: join(game, "shaders_vulkan_dir.vpk") };
const looks = [() => make("looks.json", pak, exportLooks), async () => {
  const names = await list(pak, "agents/models/", "vmdl_c");
  await inTurn(names.filter((path) => path.includes("/arms/glove_") || !path.includes("/shared/")).map((path) => () => {
    const name = path.split("/").pop().replace(".vmdl_c", "");
    return build(`${name.startsWith("glove_") ? "" : "agent-"}${name}.glb`, pak, path, { meshes: /person|defusekit|model/ });
  }), 4);
}, async () => {
  const names = await list(pak, "weapons/keychains/", "vmdl_c");
  await inTurn(names.map((path) => () => build(`charm-${path.split("/").pop().replace(".vmdl_c", "")}.glb`, pak, path, { meshes: /./ })), 4);
}, ...Object.entries(PARTS).map(([name, path]) => () => build(`part-${name}.glb`, pak, `${path}.vmdl_c`, { meshes: /./ }))];
const wanted = process.argv.slice(2).length ? process.argv.slice(2) : await historyMaps();
const maps = wanted.map((map) => () => {
  if (!/^(de|cs|ar)_[a-z0-9_]+$/.test(map)) fail(`Not a map name: ${map}`);
  return buildMap(map);
});
// Maps need gigabytes of memory each, so they go one at a time.
await Promise.all([inTurn(maps, 1), inTurn([...people, ...guns, ...looks], 4)]);

async function inTurn(jobs, lanes) {
  await Promise.all(Array.from({ length: lanes }, async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) await job();
  }));
}

/** Maps with collision geometry are the ones that have been analysed. */
async function historyMaps() {
  const files = await readdir(join(data, "geometry")).catch(() => []);
  return files.filter((name) => name.endsWith("-physics.glb")).map((name) => name.replace("-physics.glb", ""));
}

/** Runs one export into its own folder, unless the game file is no newer. */
async function make(name, archive, work) {
  const target = join(output, name);
  if (!existsSync(archive)) return console.log(`${name}: skipped, ${archive} is missing`);
  if (existsSync(target) && (await stat(target)).mtimeMs > (await stat(archive)).mtimeMs) {
    return console.log(`${name}: up to date`);
  }
  const started = Date.now();
  // Not the system's temporary folder: maps need gigabytes, and that is memory.
  const folder = await mkdtemp(join(output, ".work-"));
  try {
    const size = await work(target, folder);
    console.log(`${name}: ${(size / 1e6).toFixed(1)} MB in ${((Date.now() - started) / 1000).toFixed(0)}s`);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** What a body is made of when it falls: its parts, their weights, and the joints between them. */
async function exportBody(target, folder) {
  const { stdout } = await vrf(folder, ["-i", pak, "--vpk_filepath", `agents/models/${PLAYERS.t}/${PLAYERS.t}.vmdl_c`, "-b", "PHYS"]);
  const body = read(stdout, "PHYS");
  const parts = body.m_parts.map(({ m_rnShape: shape, ...part }, index) => {
    const { m_Capsule: capsule, m_Sphere: sphere } = shape.m_capsules[0] ?? shape.m_spheres[0];
    return {
      // Skeletons write their sides in capitals, bodies do not.
      bone: body.m_boneNames[index].replace(/_[lr]$/, (side) => side.toUpperCase()), mass: part.m_flMass, inertia: part.m_flInertiaScale, damping: part.m_flAngularDamping,
      radius: (capsule ?? sphere).m_flRadius, ends: capsule?.m_vCenter ?? [sphere.m_vCenter, sphere.m_vCenter],
    };
  });
  const joints = body.m_joints.map((joint) => ({
    a: joint.m_nBody1, b: joint.m_nBody2, frameA: joint.m_Frame1, frameB: joint.m_Frame2, friction: joint.m_flFriction,
    // Knees are hinges, which only turn around themselves.
    swing: joint.m_bEnableSwingLimit ? joint.m_SwingLimit.m_flMax : 0, twist: [joint.m_TwistLimit.m_flMin, joint.m_TwistLimit.m_flMax],
  }));
  const text = JSON.stringify({ parts, joints });
  await writeFile(target, text);
  return text.length;
}

/** The exporter leaves a log where it runs, so it runs in the work folder. */
function vrf(folder, args) {
  return run(exporter, args, { cwd: folder, maxBuffer: 1 << 28 });
}

async function decompile(folder, archive, entry, options = []) {
  await vrf(folder, ["-i", archive, "-o", folder, "-d", "-f", entry, "--threads", "8", "--gltf_export_format", "glb", ...options]);
  const exported = join(folder, entry.replace(/\.v\w+_c$/, ".glb"));
  // The exporter reports success even when it could not read the format.
  if (!existsSync(exported)) fail(`${entry}: the exporter wrote nothing. CS2 may have changed its file format.`);
  return exported;
}

/**
 * A map without its pictures. The exporter writes the shapes first and then
 * spends minutes on pictures, so it is stopped in between.
 */
async function shapes(folder, archive, name) {
  const entry = `maps/${name}/world.vwrld_c`;
  const exported = join(folder, entry.replace(/\.v\w+_c$/, ".glb"));
  const stop = new AbortController();
  let done = false;
  const work = run(exporter, ["-i", archive, "-o", folder, "-d", "-f", entry, "--gltf_export_format", "glb", ...MATERIALS], { cwd: folder, maxBuffer: 1 << 28, signal: stop.signal })
    .catch((problem) => {
      if (!stop.signal.aborted) throw problem;
    })
    .finally(() => (done = true));
  while (!done && !(await complete(exported))) await Promise.race([work, new Promise((next) => setTimeout(next, 250))]);
  stop.abort();
  await work;
  if (!(await complete(exported))) fail(`${entry}: the exporter wrote nothing. CS2 may have changed its file format.`);
  return exported;
}

/** The start of the file says how long it will be. */
async function complete(path) {
  const file = await open(path).catch(() => null);
  if (!file) return false;
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(12), 0, 12, 0);
    return bytesRead === 12 && buffer.readUInt32LE(8) === (await file.stat()).size;
  } finally {
    await file.close();
  }
}

/** The names of all files in an archive that start and end like this. */
async function list(archive, start, ending) {
  const { stdout } = await vrf(output, ["-i", archive, "-l", "-f", start, "-e", ending]);
  return [...stdout.matchAll(/^\S+(?= CRC)/gm)].map(([path]) => path);
}

/** What the numbers in Demos look like, and how the game paints them. */
async function exportLooks(target, folder) {
  const print = async (archive, starts, ending, block = "DATA") => (await vrf(folder, ["-i", archive, "-f", starts.join(","), ...(ending ? ["-e", ending] : []), "-b", block])).stdout;
  const program = (name, stage) => `shaders/vfx/${name}_vulkan_50_${stage}.vcs`;
  await vrf(folder, ["-i", pak, "-o", folder, "-f", "scripts/items/items_game.txt"]);
  const { stickers, ...items } = readItems(await readFile(join(folder, "scripts/items/items_game.txt"), "utf8"));
  const finishes = await readFinishes({
    print: (starts, ending) => print(pak, starts, ending),
    shader: {
      print: (name, stage) => print(archives.shaders, [program(name, stage)]),
      decompile: async (name, stage, switches) => (await vrf(folder, ["-i", archives.shaders, "-f", program(name, stage), "--shader_combo", switches, "-q"])).stdout,
    },
  });
  for (const paint of Object.values(items.paints)) {
    paint.recipe = paint.recipes.find((path) => finishes.recipes[path]);
    delete paint.recipes;
  }
  const guns = Object.fromEntries(Object.entries(GUNS).map(([name, [kind]]) => [gunModel(name, kind).replace(".vmdl", ""), name]));
  const { models, ...rest } = items;
  const marks = readMarks(...await Promise.all(["DATA", "MDAT"].map((block) => print(pak, ["weapons/models/"], "vmdl_c", block))));
  const named = (pick) => Object.fromEntries(Object.entries(models).map(([number, path]) => [number, pick(path)]).filter(([, name]) => name));
  const agents = Object.fromEntries((await list(pak, "agents/models/", "vmdl_c")).filter((path) => !path.includes("/shared/")).map((path) => [resourceId(path.replace(/_c$/, "")), path.split("/").pop().replace(".vmdl_c", "")]));
  await writeFile(`${target}.part`, JSON.stringify({ agents, guns: named((path) => guns[path]), gloves: named((path) => /glove_\w+$/.exec(path)?.[0]), marks: Object.fromEntries(Object.entries(guns).map(([path, name]) => [name, marks[path]])), ...rest, ...finishes }));
  await writeFile(join(output, "stickers.json"), JSON.stringify(readStickers(await print(pak, ["stickers/"], "vmat_c"), stickers)));
  await rename(`${target}.part`, target);
  return (await stat(target)).size;
}

function build(name, archive, entry, { meshes, clips, beside = [] }) {
  return make(name, archive, async (target, folder) => {
    const exported = await decompile(folder, archive, entry, [
      ...(meshes ? MATERIALS : []),
      ...(clips ? ["--gltf_export_animations", "--gltf_animation_list", clips.map((clip) => clip.split("/").pop()).join(",")] : []),
    ]);
    const document = await io.read(exported);
    document.setLogger({ debug() {}, info() {}, warn() {}, error: console.error });
    strip(document.getRoot(), meshes, clips);
    // Clips that only hold a difference lose it when exported on a player.
    if (beside.length) await vrf(folder, ["-i", archive, "-o", folder, "-d", "-f", beside.map((clip) => `${clip}.vnmclip_c`).join(","), "--gltf_export_format", "glb"]);
    for (const clip of beside) if (existsSync(join(folder, `${clip}.glb`))) copyClip(document, await io.read(join(folder, `${clip}.glb`)), clip);
    await document.transform(resample(), prune({ keepAttributes: true, keepLeaves: true }), dedup(), weld(), meshopt({ encoder: MeshoptEncoder, level: "medium" }));
    await io.write(`${target}.part.glb`, document);
    await rename(`${target}.part.glb`, target);
    return (await stat(target)).size;
  });
}

/** Leaves the meshes and clips the site uses, without pictures: it reads those from CS2. */
function strip(root, meshes, clips) {
  const chosen = new Set(root.listNodes().filter((node) => node.getMesh() && meshes?.test(node.getName())));
  const body = new Set([...chosen].flatMap((node) => node.getSkin()?.listJoints() ?? []));
  for (const node of root.listNodes()) if (!chosen.has(node)) node.setMesh(null).setSkin(null);
  for (const material of root.listMaterials()) {
    material.setBaseColorTexture(null).setNormalTexture(null).setOcclusionTexture(null).setMetallicRoughnessTexture(null).setEmissiveTexture(null);
  }
  for (const texture of root.listTextures()) texture.dispose();
  for (const mesh of root.listMeshes()) {
    for (const primitive of mesh.listPrimitives()) {
      for (const semantic of primitive.listSemantics()) {
        if (/^(TEXCOORD_[2-9]|_)/.test(semantic)) primitive.setAttribute(semantic, null);
      }
    }
  }
  for (const animation of root.listAnimations()) {
    const name = animation.getName();
    const clip = clips?.find((wanted) => name.endsWith(wanted));
    if (!clip) {
      animation.dispose();
      continue;
    }
    // Position comes from the Demo, so clips must animate in place.
    for (const channel of animation.listChannels()) {
      if (channel.getTargetPath() === "translation" && channel.getTargetNode()?.getName() === "root_motion") channel.dispose();
    }
    // Clips also move the parts of the gun they were made for, which has its own file.
    if (meshes) {
      for (const channel of animation.listChannels()) if (!body.has(channel.getTargetNode())) channel.dispose();
    }
    animation.setName(`${clip.split("/")[1] === "viewmodel" ? "view" : "world"}-${clip.split("/").pop()}`);
  }
  // Those parts are left behind as empty skeletons beside the player.
  for (const scene of meshes ? root.listScenes() : []) {
    for (const top of scene.listChildren()) {
      const branch = [];
      top.traverse((node) => branch.push(node));
      if (!branch.some((node) => chosen.has(node) || body.has(node))) for (const node of branch) node.dispose();
    }
  }
}

/** Moves the one clip of another export over, onto the bones of the same name. */
function copyClip(document, other, path) {
  const bones = new Map(document.getRoot().listNodes().map((node) => [node.getName(), node]).reverse());
  const [buffer] = document.getRoot().listBuffers();
  const [source] = other.getRoot().listAnimations();
  if (!source) return;
  const animation = document.createAnimation(`world-${path.split("/").pop()}`);
  const copy = (accessor) => document.createAccessor().setType(accessor.getType()).setArray(accessor.getArray().slice()).setNormalized(accessor.getNormalized()).setBuffer(buffer);
  for (const channel of source.listChannels()) {
    const bone = bones.get(channel.getTargetNode()?.getName());
    if (!bone || bone.getName() === "root_motion") continue;
    const sampler = document.createAnimationSampler().setInput(copy(channel.getSampler().getInput())).setOutput(copy(channel.getSampler().getOutput()));
    animation.addSampler(sampler).addChannel(document.createAnimationChannel().setTargetNode(bone).setTargetPath(channel.getTargetPath()).setSampler(sampler));
  }
}

async function buildMap(map) {
  const archive = join(game, "maps", `${map}.vpk`);
  // The description is written last: it is what says the map is ready.
  await make(`${map}.json`, archive, async (target, folder) => {
    const block = async (from, entry) => (await vrf(folder, ["-i", from, "-f", entry, "-b", "DATA"])).stdout;
    const describe = {
      material: async (name) => readSky(await block(pak, `${name}_c`)),
      grade: async (name) => readGrade(await block(pak, `${name}_c`)),
    };
    const entities = async (from, name) => readEntities(await block(from, `maps/${name}/entities/default_ents.vents_c`));
    const world = shapes(folder, archive, map);
    const placed = await entities(archive, map);
    const name = backdropName(placed);
    const distance = name && join(game, "maps", `${name}.vpk`);
    const backdrop = distance && existsSync(distance) ? { map: name, archive: distance, entities: await entities(distance, name) } : null;
    let size = 0;
    if (backdrop) {
      const scenery = await shapes(folder, distance, name);
      size += await save(target.replace(/\.json$/, "-sky.json"), exportWorld(scenery, await readLighting(backdrop.entities, describe)));
    }
    const made = exportWorld(await world, await readLighting(placed, describe, backdrop?.entities));
    const entry = `maps/${map}/world_visibility.vvis_c`;
    const walls = await block(archive, entry).catch(() => "");
    if (walls) {
      await vrf(folder, ["-i", archive, "-o", folder, "-f", entry]);
      const visibility = readVisibility(join(folder, entry), walls);
      if (visibility) addSight(made, visibility);
    }
    if (backdrop) made.description.backdrop = { map: name, ...backdropView(backdrop.entities) };
    return size + await save(target, made);
  });
}

async function save(target, { description, buffers }) {
  const model = target.replace(/json$/, "bin");
  const file = await open(`${model}.part`, "w");
  let size = 0;
  for (const buffer of buffers) {
    await file.write(buffer);
    size += buffer.byteLength;
  }
  await file.close();
  await rename(`${model}.part`, model);
  await writeFile(`${target}.part`, JSON.stringify(description));
  await rename(`${target}.part`, target);
  return size;
}

function fail(message) {
  console.error(message);
  process.exit(1);
}
