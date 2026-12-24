// What every item looks like, from CS2's item list: which model a weapon number
// or glove means, and the recipe and materials behind each finish. Only text;
// the browser reads the pictures from CS2 itself.
import { files, parse, prints } from "./kv3.mjs";
import { compose, variantOf } from "../src/cs2/composite.js";
import { Shader } from "./shader.mjs";

const FINISHES = ["gloves/", "workshop/", "items/assets/", "materials/models/weapons/", "weapons/paints/"];
const kind = (text = "") => text.replace(/^.*(?:SOURCE_TYPE|VARIABLE_TYPE|PROPERTY_MUTATOR|CONDITION)_/, "");

/** Numbers in Demos to what they stand for. */
export function readItems(text) {
  const { items, prefabs, paint_kits: paints, sticker_kits: stickers, keychain_definitions: keychains } = readKeyValues(text).items_game;
  const inherited = (item, field) => item?.[field] ?? item?.prefab?.split(" ").map((name) => inherited(prefabs[name], field)).find(Boolean);
  const each = (list, make) => Object.fromEntries(Object.entries(list).map(([number, entry]) => [number, make(entry)]).filter(([, made]) => made));
  return {
    models: each(items, (item) => /^(weapons\/|agents\/models\/shared\/arms)/.exec(inherited(item, "model_player") ?? "") && inherited(item, "model_player").replace(/\.vmdl$/, "")),
    paints: each(paints, ({ name, composite_material_path: path, use_legacy_model }) => name !== "default" && {
      recipes: [path, `weapons/paints/legacy/${name}.vcompmat`, `gloves/paints/${name}.vcompmat`].map((option) => option?.toLowerCase()), legacy: use_legacy_model === "1" || undefined,
    }),
    stickers: each(stickers, ({ sticker_material: name }) => name && `stickers/${name}.vmat`),
    keychains: each(keychains, ({ pedestal_display_model: path }) => /(\w+)\.vmdl$/.exec(path)?.[1]),
  };
}

/** The number the game knows a file by. */
export function resourceId(path) {
  const MIX = 0x5bd1e995;
  const bytes = Buffer.from(path.toLowerCase());
  let [first, second] = [(0xedabcdef ^ bytes.length) >>> 0, 0];
  const mixed = (at) => {
    const part = Math.imul(bytes.readInt32LE(at), MIX);
    return Math.imul(part ^ (part >>> 24), MIX);
  };
  let at = 0;
  for (; at + 8 <= bytes.length; at += 8) {
    first = Math.imul(first, MIX) ^ mixed(at);
    second = Math.imul(second, MIX) ^ mixed(at + 4);
  }
  if (at + 4 <= bytes.length) {
    first = Math.imul(first, MIX) ^ mixed(at);
    at += 4;
  }
  if (at < bytes.length) second = Math.imul(second ^ bytes.subarray(at).reduceRight((sum, byte) => (sum << 8) | byte, 0), MIX);
  first = Math.imul(first ^ (second >>> 18), MIX);
  second = Math.imul(second ^ (first >>> 22), MIX);
  first = Math.imul(first ^ (second >>> 17), MIX);
  second = Math.imul(second ^ (first >>> 19), MIX);
  return String((BigInt(first >>> 0) << 32n) | BigInt(second >>> 0));
}

/** Valve's older text format. The same list can come in several pieces. */
export function readKeyValues(text) {
  const root = {};
  const open = [root];
  let name;
  for (const [, key, value, mark] of text.matchAll(/^\s*(?:"([^"]*)"(?:\s+"((?:[^"\\]|\\.)*)")?|([{}]))/gm)) {
    if (mark === "{") open.push((open.at(-1)[name] ??= {}));
    else if (mark) open.pop();
    else if (value === undefined) name = key;
    else open.at(-1)[key] = value;
  }
  return root;
}

/** `print` gives the data of every file with one of these beginnings and ending. */
export async function readFinishes({ print, shader }) {
  const [recipeText, materialText] = await Promise.all([print(["weapons/paints/", "gloves/paints/"], "vcompmat_c"), print([...FINISHES, "weapons/models/", "agents/models/shared/", "characters/models/shared/"], "vmat_c")]);
  const recipes = Object.fromEntries([...files(recipeText)].map(([path, data]) => [path, readRecipe(data)]));
  const all = Object.fromEntries([...files(materialText)].map(([path, data]) => [path, readMaterial(data)]));
  const targets = Object.values(all).filter(({ attributes }) => attributes.composite_inputs || attributes.composite_target);

  const materials = {};
  const shaders = {};
  const readers = {};
  const need = (path) => all[path] && (materials[path] = { shader: all[path].shader, params: all[path].params });
  for (const { attributes } of targets) need(attributes.composite_inputs);
  for (const { inputs } of Object.values(recipes)) for (const { material } of Object.values(inputs)) need(material);
  // Old and new weapon models store their masks differently, which picks another variant.
  const separate = ({ attributes }) => materials[attributes.composite_inputs]?.params.F_SEPARATE_CHANNEL_INPUTS;
  const examples = [targets.find(separate), targets.find((target) => !separate(target))];
  for (const [path, target] of Object.keys(recipes).flatMap((path) => examples.map((target) => [path, target]))) {
    for (const { shader: name, params } of compose({ recipes, materials }, path, target, {}).textures) {
      const reader = (readers[name] ??= await Shader.read(name, shader));
      const stages = (shaders[name] ??= Object.fromEntries(["vs", "ps"].map((stage) => [stage, { ...reader.switches(stage), programs: {} }])));
      for (const [stage, { programs, ...known }] of Object.entries(stages)) {
        const variant = variantOf(known, params);
        programs[variant.id] ??= await reader.convert(stage, variant);
      }
    }
  }
  return { recipes, materials, shaders, targets: Object.fromEntries(Object.entries(all).filter(([, material]) => targets.includes(material)).map(([path, { attributes }]) => [path, attributes])) };
}

export function readMaterial(data) {
  const params = {};
  for (const [list, field] of [["m_intParams", "m_nValue"], ["m_floatParams", "m_flValue"], ["m_vectorParams", "m_value"], ["m_textureParams", "m_pValue"]]) {
    for (const entry of data[list] ?? []) params[entry.m_name] = entry[field];
  }
  const attributes = {};
  for (const list of ["m_intAttributes", "m_floatAttributes", "m_stringAttributes"]) for (const { m_name, m_value, m_nValue, m_flValue } of data[list] ?? []) attributes[m_name] ??= m_value ?? m_nValue ?? m_flValue;
  return { shader: data.m_shaderName.replace(".vfx", ""), params, attributes };
}

/**
 * Where a gun's stickers and small parts go, by its path. Stickers lie on the
 * second texture coordinates: across, down, how many fit in one, turns.
 */
export function readMarks(models, meshes) {
  const marks = {};
  for (const [path, print] of prints(models)) {
    const [, notes] = print.split('m_keyValueText = """');
    const { StickerMarkup: places = [] } = notes?.trim() ? parse(notes) : {};
    const mark = (marks[path.replace(/\.vmdl$/, "")] = { places: {}, points: {} });
    for (const { Index, Mesh, Offset, Scale, Rotation } of places) (mark.places[Mesh] ??= {})[Index] = [...Offset, Scale, Rotation];
  }
  for (const [path, print] of prints(meshes)) {
    const { points } = marks[path.replace(/\.vmdl$/, "")];
    for (const block of print.split('--- Data for block "MDAT" ---').slice(1)) {
      for (const { value } of parse(block).m_attachments ?? []) {
        if (/^(stattrak|nametag)/.test(value.m_name)) points[value.m_name] = { bone: value.m_influenceNames[0], at: value.m_vInfluenceOffsets[0], turn: value.m_vInfluenceRotations[0] };
      }
    }
  }
  return marks;
}

/** Every sticker's material, and what most of them have in common. */
export function readStickers(text, kits) {
  const all = Object.fromEntries([...files(text)].map(([path, data]) => [path, readMaterial(data).params]));
  const wanted = Object.entries(kits).filter(([, path]) => all[path]).map(([kit, path]) => [kit, Object.entries(all[path]).filter(([name]) => /Sticker0|Scratches/.test(name)).map(([name, value]) => [name, JSON.stringify(value)])]);
  const counts = {};
  for (const [name, value] of wanted.flatMap(([, params]) => params)) (counts[name] ??= new Map()).set(value, (counts[name].get(value) ?? 0) + 1);
  const usual = Object.fromEntries(Object.entries(counts).map(([name, values]) => [name, [...values].sort(([, a], [, b]) => b - a)[0][0]]));
  const read = (params) => Object.fromEntries(params.map(([name, value]) => [name, JSON.parse(value)]));
  return { usual: read(Object.entries(usual)), kits: Object.fromEntries(wanted.map(([kit, params]) => [kit, read(params.filter(([name, value]) => usual[name] !== value))])) };
}

function readRecipe(data) {
  const [procedure] = data.m_Points[0].m_vecCompositeMaterialAssemblyProcedures;
  const inputs = Object.fromEntries((procedure.m_vecCompositeInputContainers ?? []).map((input) => {
    const source = kind(input.m_nCompositeMaterialInputContainerSourceType);
    const variables = (input.m_vecLooseVariables ?? []).map(readVariable);
    const pick = (what) => Object.fromEntries(variables.filter((variable) => variable[what]?.toString()).map((variable) => [variable.name, variable[what]]));
    return [input.m_strAlias, {
      material: source === "SPECIFIC_MATERIAL" ? input.m_strSpecificContainerMaterial : variables.find(({ material }) => material)?.material,
      materialOf: source === "MATERIAL_FROM_TARGET_ATTR" ? input.m_strAttrName : undefined,
      attribute: source === "VARIABLE_FROM_TARGET_ATTR" ? input.m_strAttrNameForVar : undefined,
      target: source === "TARGET_MATERIAL" || undefined,
      values: pick("value"), bounds: pick("bounds"),
    }];
  }));
  return { base: procedure.m_vecCompMatIncludes?.[0]?.replace(/_c$/, ""), inputs, steps: (procedure.m_vecPropertyMutators ?? []).filter(({ m_bEnabled }) => m_bEnabled !== false).map(readStep) };
}

function readVariable(variable) {
  const { m_strName: name, m_nVariableType } = variable;
  const [, type, size] = /^([A-Z_]+?)(\d?)$/.exec(kind(m_nVariableType));
  const axes = [..."XYZW"].slice(0, Number(size) || 1);
  if (type === "FLOAT") {
    const bounds = variable.m_bHasFloatBounds ? axes.map((axis) => [variable[`m_flValueFloat${axis}_Min`] ?? 0, variable[`m_flValueFloat${axis}_Max`] ?? 0]) : undefined;
    return { name, value: axes.map((axis) => variable[`m_flValueFloat${axis}`] ?? 0), bounds };
  }
  if (type === "INTEGER") return { name, value: axes.map((axis) => variable[`m_nValueInt${axis}`] ?? 0) };
  if (type === "BOOLEAN") return { name, value: Number(variable.m_bValueBoolean ?? false) };
  if (type === "COLOR") return { name, value: (variable.m_cValueColor4 ?? [255, 255, 255]).map((value) => value / 255) };
  if (type === "RESOURCE_TEXTURE") return { name, value: variable.m_strTextureRuntimeResourcePath };
  if (type === "RESOURCE_MATERIAL") return { name, material: variable.m_strResourceMaterial };
  return { name, value: variable.m_strString };
}

const place = (text) => text.split(".");
/** The recipe steps by their name in the game. */
const STEPS = {
  CONDITIONAL_MUTATORS: ({ m_vecConditionalMutators }) => ({ steps: m_vecConditionalMutators.map(readStep) }),
  RANDOM_ROLL_INPUT_VARIABLES: (step) => ({ roll: place(step.m_strRandomRollInputVars_SeedInputVar), values: step.m_vecRandomRollInputVars_InputVarsToRoll.map(place) }),
  GENERATE_TEXTURE: (step) => ({ paint: step.m_strGenerateTexture_TargetParam, from: step.m_strGenerateTexture_InitialContainer, steps: step.m_vecTexGenInstructions.map(readStep) }),
  COPY_MATCHING_KEYS: (step) => ({ all: step.m_strCopyMatchingKeys_InputContainerSrc }),
  COPY_PROPERTY: (step) => ({ copy: [step.m_strCopyProperty_InputContainerSrc, step.m_strCopyProperty_InputContainerProperty], to: step.m_strCopyProperty_TargetProperty }),
  SET_VALUE: ({ m_nSetValue_Value }) => ({ set: m_nSetValue_Value.m_strName, value: readVariable(m_nSetValue_Value).value }),
};

function readStep(step) {
  const when = (step.m_vecConditions ?? []).map((test) => [
    test.m_strMutatorConditionContainerName, test.m_strMutatorConditionContainerVarName,
    test.m_nMutatorCondition.endsWith("EXISTS") ? null : test.m_strMutatorConditionContainerVarValue, test.m_bPassWhenTrue !== false,
  ]);
  return { ...STEPS[kind(step.m_nMutatorCommandType)]?.(step), when: when.length ? when : undefined };
}
