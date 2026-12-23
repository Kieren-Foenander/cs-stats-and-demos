// Gathers what the browser needs to run the game's own particle effects: the
// definitions of the systems it uses with everything they do not say left out,
// the point sets some start from, where the frames lie in their pictures, the
// marks they leave on walls, and which effect belongs to which gun.
import { existsSync, readFileSync } from "node:fs";
import { open, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseKv3 } from "./kv3.mjs";

const PARTICLES = "particles/";
/** Whatever these start from is exported with them. */
const EFFECTS = [
  ...["molotov_groundfire", "incendiary_groundfire", "molotov_explosion", "incendiary_explosion", "explosion_molotov_air", "explosion_incend_air", "extinguish_fire"].map((name) => `inferno_fx/${name}`),
  ...["explosion_hegrenade_brief", "explosion_flashbang", "explosion_c4_500", "c4_timer_light"].map((name) => `explosions_fx/${name}`),
  ...["impact_concrete", "impact_helmet_headshot"].map((name) => `impact_fx/${name}`),
  ...["blood_impact_low", "blood_impact_med", "blood_impact_high"].map((name) => `blood_impact/${name}`),
];

/**
 * The muzzle flash each gun's shooting animations ask for (their particle
 * event tagged "muzzleflash") and the set of control points they start it
 * with; in first person the one ending in _fps, with a set of its own.
 * Guns are called what their models are, with their name in weapons.vdata after.
 */
const FLASHES = [
  ["uweapon_muzflsh_ak47", "game", "game", "ak47"],
  ["uweapon_muzflsh_aug", "game", "fps_view", "aug"],
  ["uweapon_muzflsh_riffle", "game", "fps_view", "m4a4:m4a1", "famas", "ump45"],
  ["uweapon_muzflsh_riffle_lrg", "game", "game", "sg556", "galilar"],
  ["uweapon_muzsilenced_rif", "thirdperson", "fps_view", "m4a1_silencer"],
  ["weapon_muzzleflash_snip", "thirdperson", "fps_view", "awp"],
  ["weapon_muzzleflash_snip", "thirdperson", "ssg08", "ssg08"],
  ["weapon_muzzleflash_snip_ar", "scar", "scar_fps", "g3sg1", "scar20"],
  ["uweapon_muzflsh_mach", "thirdperson", "fps_fire", "m249", "negev"],
  ["uweapon_muzzleflash_subm", "thirdperson", "fps_view", "bizon", "mac10", "mp7", "mp9", "p90"],
  ["uweapon_muzsilenced_subm", "thirdperson", "fps_view", "mp5sd", "usp_silencer"],
  ["uweapon_muzflsh_shot", "thirdperson", "fps_fire", "mag7", "nova", "sawedoff", "xm1014"],
  ["uweapon_muzzleflash_pist", "thirdperson", "fps_view", "cz75a", "fiveseven", "glock18:glock", "hkp2000", "p250"],
  ["uweapon_muzzleflash_pist", "thirdperson", "primary_fps", "tec9"],
  ["uweapon_muzzleflash_pist", "primary", "primary_fps", "elite"],
  ["uweapon_muzflsh_deagle", "preview", "fps_view", "deagle"],
  ["uweapon_muzzleflash_pist_revolver", "thirdperson", "fps_view", "revolver"],
];
/** The marks bullets leave: decal group Impact.Concrete. */
const HOLES = [1, 2, 3, 4, 5].map((which) => `materials/decals/concrete/concrete${which}.vmat`);

/** Writes the file and says how large it became. */
export async function exportEffects(target, folder, archive, models, vrf) {
  const extract = (filter, kinds) => vrf(folder, ["-i", archive, "-o", folder, "-d", "-f", filter, "-e", kinds, "--threads", "8"]);
  await Promise.all([extract(PARTICLES, "vpcf_c,vsnap_c"), extract("scripts/weapons", "vdata_c")]);
  const read = (name) => (existsSync(join(folder, name)) ? parseKv3(readFileSync(join(folder, name), "utf8")) : null);
  const block = async (names, kind) => {
    const { stdout } = await vrf(folder, ["-i", archive, "-f", names.map((name) => `${name}_c`).join(","), "-b", kind]);
    // With one name there is no line saying which file it is.
    if (names.length === 1) return new Map([[names[0], stdout]]);
    const parts = stdout.split(/^\[\d+\/\d+\] (.*)_c\s*$/m).slice(1);
    return new Map(Array.from({ length: parts.length / 2 }, (_, at) => [parts[2 * at], parts[2 * at + 1]]));
  };

  const weapons = read("scripts/weapons.vdata");
  const guns = {};
  const described = await block(FLASHES.flatMap(([, , , ...names]) => names).map((gun) => models[gun.split(":")[0]]), "MDAT");
  for (const [flash, outside, held, ...names] of FLASHES) {
    const [world, view] = [`${PARTICLES}unified_weapon_fx/${flash}.vpcf`, `${PARTICLES}unified_weapon_fx/${flash}_fps.vpcf`];
    for (const [gun, script = gun] of names.map((name) => name.split(":"))) {
      const weapon = inherited(weapons, `weapon_${script}`), every = [weapon.m_nTracerFrequency ?? 0].flat();
      guns[gun] = {
        flash: { name: world, points: startingPoints(read(world), outside) },
        view: { name: view, points: startingPoints(read(view), held) },
        muzzles: muzzles(described.get(models[gun])),
        // Silenced guns do without tracers.
        every: /silencer/.test(gun) ? (every[1] ?? every[0]) : every[0],
        tracer: weapon.m_szTracerParticle || null,
        pellets: weapon.m_nNumBullets ?? 1,
      };
    }
  }

  const systems = {}, snapshots = {}, pictures = new Set(), materials = new Set(HOLES);
  const gather = (name) => {
    if (!name || systems[name]) return;
    const system = read(name);
    if (!system) return console.warn(`effects: the game has no ${name}`);
    systems[name] = trim(system);
    if (system.m_hSnapshot) snapshots[system.m_hSnapshot] ??= points(read(system.m_hSnapshot));
    for (const renderer of system.m_Renderers ?? []) {
      for (const { m_hTexture } of renderer.m_vecTexturesInput ?? []) if (m_hTexture) pictures.add(m_hTexture);
      for (const { m_hMaterial } of renderer.m_vecProjectedMaterials ?? []) materials.add(m_hMaterial);
      if (renderer.m_hProjectedMaterial) materials.add(renderer.m_hProjectedMaterial);
    }
    for (const child of system.m_Children ?? []) gather(child.m_ChildRef);
  };
  for (const effect of EFFECTS) gather(`${PARTICLES}${effect}.vpcf`);
  for (const { flash, view, tracer } of Object.values(guns)) [flash.name, view.name, tracer].forEach(gather);

  const decals = {};
  for (const [name, text] of await block([...materials], "DATA")) decals[name] = decal(parseKv3(text.slice(text.indexOf("<!-- kv3"))));
  const effects = { systems, snapshots, guns, holes: HOLES, decals, sheets: await readSheets(archive, pictures) };
  const text = JSON.stringify(effects);
  await writeFile(`${target}.part`, text);
  await rename(`${target}.part`, target);
  return text.length;
}

/** A weapon with what it takes over from those it is based on. */
function inherited(weapons, name) {
  const own = weapons[name] ?? {};
  return own._base ? { ...inherited(weapons, own._base), ...own } : own;
}

/** Where one of a system's sets of control points puts them, by number; 0 is off the muzzle. */
function startingPoints(system, name) {
  const sets = system?.m_controlPointConfigurations ?? [], set = sets.find(({ m_name }) => m_name === name);
  if (!set) console.warn(`effects: no control points called ${name}`);
  return Object.fromEntries((set?.m_drivers ?? []).filter(({ m_vecOffset }) => m_vecOffset?.some(Boolean)).map(({ m_iControlPoint = 0, m_vecOffset }) => [m_iControlPoint, m_vecOffset]));
}

/** Where shots leave a gun, from its bone: two places for a pair of guns. */
function muzzles(text = "") {
  const found = [...text.matchAll(/key = "(muzzle_flash2?)"[\s\S]*?m_influenceNames =\s*\[\s*"([^"]*)"[\s\S]*?m_vInfluenceRotations =\s*\[\s*\[([^\]]*)\][\s\S]*?m_vInfluenceOffsets =\s*\[\s*\[([^\]]*)\]/g)];
  const places = new Map(found.map(([, name, bone, turned, at]) => [name, { bone, at: at.split(",").map(Number), turned: turned.split(",").map(Number) }]));
  return [...places.values()];
}

// ---- Definitions ----

/** What the browser has no use for. */
const UNUSED = /^(m_controlPointConfigurations|m_Notes|m_BoundingBox.*|m_flCullRadius|m_nCullControlPoint|m_nFirstMultipleOverride_BackwardCompat|m_flNoDrawTimeToGoToSleep|m_hFallback|m_nFallbackMaxCount|m_hLowViolenceDef|m_hReferenceReplacement|m_nSkipRenderControlPoint|m_flPreSimulationTime|m_bShouldHitboxes.*|m_NamedValue|m_strVariable|m_MaterialVars)$/;
/** What an input keeps beside its type: the rest is what its editor remembered of other types. */
const ALWAYS = ["m_nType", "m_nMapType"];
const BY_MAP = {
  PF_MAP_TYPE_MULT: ["m_flMultFactor"],
  PF_MAP_TYPE_REMAP: ["m_flInput0", "m_flInput1", "m_flOutput0", "m_flOutput1", "m_nInputMode"],
  PF_MAP_TYPE_REMAP_BIASED: ["m_flInput0", "m_flInput1", "m_flOutput0", "m_flOutput1", "m_nInputMode", "m_nBiasType", "m_flBiasParameter"],
  PF_MAP_TYPE_CURVE: ["m_Curve", "m_nInputMode", "m_flInput0", "m_flInput1"],
  PF_MAP_TYPE_NOTCHED: ["m_flNotchedRangeMin", "m_flNotchedRangeMax", "m_flNotchedOutputOutside", "m_flNotchedOutputInside"],
};

function trim(value) {
  if (Array.isArray(value)) return value.map(trim);
  if (!value || typeof value !== "object") return value;
  const type = value.m_nType;
  if (type === "PF_TYPE_LITERAL") return value.m_flLiteralValue ?? 0;
  if (type === "PVEC_TYPE_LITERAL") return value.m_vLiteralValue ?? [0, 0, 0];
  const out = {};
  for (const [key, inside] of Object.entries(value)) {
    if (UNUSED.test(key) || inside === null || (Array.isArray(inside) && !inside.length)) continue;
    if (/^PF_TYPE_/.test(type) && !ALWAYS.includes(key) && !kept(value, key)) continue;
    if (/^PVEC_TYPE_/.test(type) && !keptOfVector(type, key)) continue;
    out[key] = trim(inside);
  }
  return out;
}

function kept({ m_nType: type, m_nMapType: map = "PF_MAP_TYPE_DIRECT" }, key) {
  if (BY_MAP[map]?.includes(key)) return true;
  if (/Bias/.test(key)) return type === "PF_TYPE_RANDOM_BIASED";
  if (/^m_flLOD/.test(key)) return /DETAIL_LEVEL/.test(type);
  if (/[nN]oise/.test(key)) return /NOISE/.test(type);
  if (/^m_flRandom|^m_nRandom|^m_bHasRandom/.test(key)) return /RANDOM/.test(type);
  if (/ControlPoint$/.test(key)) return /CONTROL_POINT/.test(type);
  if (/^m_n(Scalar|Vector)Attribute|^m_nVectorComponent/.test(key)) return /PARTICLE|COMPONENT|NOISE/.test(type);
  return !Object.values(BY_MAP).some((keys) => keys.includes(key)) && key !== "m_flLiteralValue" && key !== "m_Curve";
}

function keptOfVector(type, key) {
  if (/^m_FloatComponent/.test(key)) return type === "PVEC_TYPE_FLOAT_COMPONENTS";
  if (/^m_FloatInterp|^m_flInterp|^m_vInterp/.test(key)) return /FLOAT_INTERP/.test(type);
  if (/^m_Gradient/.test(key)) return /GRADIENT/.test(type);
  if (/^m_vRandom/.test(key)) return /RANDOM/.test(type);
  if (key === "m_LiteralColor") return type === "PVEC_TYPE_LITERAL_COLOR";
  return key !== "m_vLiteralValue";
}

/** The numbers particles know what a snapshot's columns hold by. */
const COLUMNS = {
  position: 0, lifespan: 1, radius: 3, rotation: 4, rotation_speed: 5, color: 6, opacity: 7, creation_time: 8, sequence_number: 9,
  trail_length: 10, scratch_vec: 17, scratch_float: 18, normal: 21,
};

function points(snapshot) {
  const { num_values: count, streams } = snapshot.stream_data, columns = {};
  for (const { name, values } of streams) if (name in COLUMNS) columns[COLUMNS[name]] = values.flat();
  return { count, columns };
}

/** The parts of a decal's material that matter for a mark on a wall. */
function decal(material) {
  const named = (list, key) => Object.fromEntries((list ?? []).map((each) => [each.m_name, each[key]]));
  const textures = named(material.m_textureParams, "m_pValue"), numbers = named(material.m_floatAttributes, "m_flValue"), settings = named(material.m_floatParams, "m_flValue");
  return {
    color: textures.g_tColor,
    mask: textures.g_tMask ?? textures.g_tTranslucency,
    width: numbers.DecalWorldWidth, height: numbers.DecalWorldHeight, varies: numbers.DecalSizeVariance ?? 0, depth: numbers.DecalDepth, offset: numbers.DecalDepthOffset,
    // How far from square to its box a surface may be, in degrees, and over how many it fades.
    ...(settings.g_flCutoffAngle && { steepest: settings.g_flCutoffAngle, softness: settings.g_flCutoffAngleSoftness }),
  };
}

// ---- Pictures ----

/** Where every frame of every sequence lies, with the size of the picture. */
async function readSheets(archive, names) {
  // The engine brings a few plain ones along.
  const places = [archive, join(archive, "../../core/pak01_dir.vpk")].filter(existsSync).map((from) => [from, directory(from)]);
  const sheets = {};
  for (const name of names) {
    const [from, files] = places.find(([, files]) => files.has(`${name}_c`)) ?? [];
    if (from) sheets[name] = sheet(await head(from, files.get(`${name}_c`)));
    else console.warn(`effects: the game has no ${name}`);
  }
  return sheets;
}

/** Everything in a VPK: which part it is in, and where. */
function directory(archive) {
  const bytes = readFileSync(archive), files = new Map();
  let at = bytes.readUInt32LE(4) === 2 ? 28 : 12;
  const text = () => {
    const end = bytes.indexOf(0, at), read = bytes.toString("utf8", at, end);
    at = end + 1;
    return read;
  };
  for (let kind = text(); kind; kind = text()) {
    for (let folder = text(); folder; folder = text()) {
      for (let name = text(); name; name = text()) {
        const early = bytes.readUInt16LE(at + 4);
        const path = `${folder === " " ? "" : `${folder}/`}${name}.${kind}`;
        if (kind === "vtex_c") {
          files.set(path, { early: Buffer.from(bytes.subarray(at + 18, at + 18 + early)), part: bytes.readUInt16LE(at + 6), offset: bytes.readUInt32LE(at + 8), length: bytes.readUInt32LE(at + 12) });
        }
        at += 18 + early;
      }
    }
  }
  return files;
}

/** The start of a texture file, which describes it. */
async function head(archive, { early, part, offset, length }) {
  const file = await open(archive.replace(/_dir\.vpk$/, `_${String(part).padStart(3, "0")}.vpk`));
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(Math.min(length, 1 << 20)), 0, Math.min(length, 1 << 20), offset);
    return Buffer.concat([early, buffer.subarray(0, bytesRead)]);
  } finally {
    await file.close();
  }
}

/** Follows ValveResourceFormat's Texture reader (MIT). */
function sheet(bytes) {
  let start = 0;
  const blocks = 8 + bytes.readUInt32LE(8);
  for (let index = 0; index < bytes.readUInt32LE(12); index++) {
    const at = blocks + 12 * index;
    if (bytes.toString("latin1", at, at + 4) === "DATA") start = at + 4 + bytes.readUInt32LE(at + 4);
  }
  const out = { width: bytes.readUInt16LE(start + 20), height: bytes.readUInt16LE(start + 22) };
  const extras = start + 32 + bytes.readUInt32LE(start + 32);
  for (let index = 0; index < bytes.readUInt32LE(start + 36); index++) {
    const at = extras + 12 * index, inside = at + 4 + bytes.readUInt32LE(at + 4), type = bytes.readUInt32LE(at);
    if (type === 2) out.sequences = sequences(bytes, inside);
    // How far, in pixels, a picture of movements can push.
    if (type === 3) out.reach = bytes.readInt16LE(inside + 6) || undefined;
  }
  return out;
}

function sequences(bytes, start) {
  const first = start + bytes.readUInt32LE(start);
  return Array.from({ length: bytes.readUInt32LE(start + 4) }, (_, index) => {
    // 32 bytes each: number, four flags, frames, their count, length, name, parameters.
    const at = first + 32 * index, frames = at + 8 + bytes.readInt32LE(at + 8);
    return {
      id: bytes.readUInt32LE(at),
      clamp: bytes[at + 4] !== 0 || undefined,
      time: bytes.readFloatLE(at + 16),
      // How long each shows, then its place: what is not empty of it, and all of it.
      frames: Array.from({ length: bytes.readUInt32LE(at + 12) }, (_, frame) => {
        const from = frames + 12 * frame, image = from + 4 + bytes.readInt32LE(from + 4);
        const place = bytes.readUInt32LE(from + 8) ? Array.from({ length: 8 }, (_, part) => bytes.readFloatLE(image + 4 * part)) : Array(8).fill(0);
        return [bytes.readFloatLE(from), ...place].map((number) => Math.round(number * 1e5) / 1e5);
      }),
    };
  });
}
