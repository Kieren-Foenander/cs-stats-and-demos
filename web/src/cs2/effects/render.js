// Draws running particle systems. Every renderer of a definition gets one material, and one batch of cards for each
// time it is on screen. After ValveResourceFormat's ParticleSpritecardRenderer (MIT).
import * as THREE from "three";
import { surroundings } from "../volumes.js";
import { Bloom } from "./bloom.js";
import { FRAGMENT, MOST_LAYERS, ROPE, SPRITE, TRAIL, VERTEX } from "./cards.js";
import { number, unit, vector } from "./inputs.js";
import { Lights, isLight } from "./lights.js";
import { KINDS, Look, STRIDE } from "./look.js";
import { Marks, materialOf } from "./marks.js";
import { Sheets, gradient } from "./sheets.js";

const PICTURES = { [SPRITE]: "materials/particle/base_sprite.vtex", [TRAIL]: "materials/particle/base_trail.vtex", [ROPE]: "materials/particle/base_trail.vtex" };
const SLOTS = {
  [SPRITE]: { aCenter: 3, aAxisU: 3, aAxisV: 3, aColor: 4, aSheet: 4, aSequences: 2, aTurned: 4, aFacing: 3 },
  [TRAIL]: { aCenter: 4, aColor: 4, aCrop: 2, aAxisU: 4, aAxisV: 4, aSheet: 4, aSequences: 2, aFacing: 3 },
  [ROPE]: { aCenter: 3, aColor: 4, aSheet: 4, aCorner: 3, aAxisU: 3, aTurned: 4, aFacing: 3, aSegment: 2 },
};
const QUAD = [0, 1, 2, 2, 1, 3];
const TYPES = ["DIFFUSE", "ZOOM", "1D_COLOR_LOOKUP", "UVDISTORTION", "UVDISTORTION_ZOOM"];
const CHANNELS = ["RGB", "RGBA", "A", "RGB_A", "RGB_ALPHAMASK", "RGB_RGBMASK", "RGBA_RGBALPHA", "A_RGBALPHA", "RGB_A_RGBALPHA", "R", "G", "B", "RALPHA", "GALPHA", "BALPHA"];
const JOINS = ["MULTIPLY", "MOD2X", "REPLACE", "ADD", "SUBTRACT", "AVERAGE", "LUMINANCE"];
const PER_PARTICLE = [
  "NONE", "PARTICLE_AGE", "ANIMATION_FRAME", "SHADER_EXTRA_DATA1", "SHADER_EXTRA_DATA2", "PARTICLE_ALPHA", "SHADER_RADIUS", "ROLL", "YAW", "PITCH", "RANDOM", "NEG_RANDOM", "RANDOM_TIME", "NEG_RANDOM_TIME",
];
/** How the light behind a card is kept, by the way it is put over the picture. */
const FACTORS = { ALPHA: 1, ADD: 0, BLEND_ADD: -1, HALF_BLEND_ADD: 0.5, NEG_HALF_BLEND_ADD: -0.5, MOD2X: 1, LIGHTEN: 1 };

/** An enumeration's place in the game's own list. */
const place = (list, value, prefix, fallback) => {
  if (value === undefined) return fallback;
  const at = typeof value === "number" ? value : list.indexOf(value.replace(prefix, ""));
  if (at < 0) console.warn(`particles: ${value} is not known`);
  return Math.max(0, at);
};
const perParticle = (value) => place(PER_PARTICLE, value, "SPRITECARD_TEXTURE_PP_SCALE_", 0);

function layersOf(def, kind) {
  let motion = null;
  const layers = [];
  for (const input of def.m_vecTexturesInput ?? []) {
    if (input.m_bEnabled === false) continue;
    const type = (input.m_nTextureType ?? "DIFFUSE").replace("SPRITECARD_TEXTURE_", ""), effect = TYPES.indexOf(type);
    if (type === "ANIMMOTIONVEC") motion ??= input.m_hTexture;
    if (effect < 0 || layers.length === MOST_LAYERS || (!input.m_hTexture && !input.m_bReplaceTextureWithGradient)) continue;
    const controls = input.m_TextureControls ?? {}, zooms = effect === 1 || effect === 4, distorts = effect >= 3;
    const modes = [
      controls.m_nPerParticleScale, controls.m_nPerParticleOffsetU, controls.m_nPerParticleOffsetV, controls.m_nPerParticleRotation,
      zooms ? controls.m_nPerParticleZoom : undefined, distorts ? controls.m_nPerParticleDistortion : undefined, controls.m_nPerParticleBlend,
    ];
    layers.push({
      name: input.m_bReplaceTextureWithGradient ? null : input.m_hTexture, stops: input.m_Gradient?.m_Stops, clamp: Boolean(controls.m_bClampUVs), effect,
      channels: place(CHANNELS, input.m_nTextureChannels, "SPRITECARD_TEXTURE_CHANNEL_MIX_", 1), join: place(JOINS, input.m_nTextureBlendMode, "SPRITECARD_TEXTURE_BLEND_", 0),
      modes: modes.reduce((sum, mode, at) => sum + perParticle(mode) * 2 ** (4 * at), controls.m_bRandomizeOffsets ? 2 ** 28 : 0),
      amount: number(input.m_flTextureBlend, 1), turn: number(controls.m_flFinalTextureUVRotation, 0), distortion: number(controls.m_flDistortion, 0), zoom: number(controls.m_flZoomScale, 0),
      placing: [number(controls.m_flFinalTextureScaleU, 1), number(controls.m_flFinalTextureScaleV, 1), number(controls.m_flFinalTextureOffsetU, 0), number(controls.m_flFinalTextureOffsetV, 0)],
    });
  }
  if (!layers.length) return layersOf({ m_vecTexturesInput: [{ m_hTexture: PICTURES[kind] }] }, kind);
  return { layers, motion: layers.length > 3 ? null : motion };
}

/** One renderer in the definitions: its material and the batches it draws with. */
class Painter {
  constructor(effects, def) {
    const { game, sheets } = effects;
    Object.assign(this, { effects, def });
    this.kind = KINDS[def._class];
    this.glows = Boolean(def.m_bOnlyRenderInEffectsBloomPass);
    const { layers, motion } = layersOf(def, this.kind);
    this.layers = layers;
    this.rows = layers.map(({ name }) => sheets.of(name));
    this.pools = new Map();
    const n = (key, fallback) => number(def[key], fallback), trail = this.kind === TRAIL, sprite = this.kind === SPRITE;
    const inputs = (this.inputs = {
      uOverbright: n("m_flOverbrightFactor", 1), uAddSelf: n("m_flAddSelfAmount", 0), uDiffuse: n("m_flDiffuseAmount", 1), uSelfIllum: n("m_flSelfIllumAmount", 0), uDesaturation: n("m_flDesaturation", 0),
      uFeatherFilter: n("m_flFeatheringFilter", 0), depth: n("m_flDepthBias", 0), zero: n("m_flSourceAlphaValueToMapToZero", 0), one: n("m_flSourceAlphaValueToMapToOne", 1),
      least: n("m_flMinSize", 0), most: n("m_flMaxSize", sprite ? 5000 : 2000), fades: n("m_flStartFadeSize", sprite ? 1e8 : 1000), faded: n("m_flEndFadeSize", sprite ? 2e8 : 2000),
      near: n("m_flFeatheringMinDist", 0), far: n("m_flFeatheringMaxDist", 15), soft: n("m_flAlphaReferenceSoftness", 0), wideU: n("m_flMotionVectorScaleU", 1), wideV: n("m_flMotionVectorScaleV", 1),
    });
    const alone = typeof (def.m_flAddSelfAmount ?? 0) === "number" && (def.m_flAddSelfAmount ?? 0) <= 0;
    if (alone) inputs.uAddSelf = () => 0;
    const { m_flStartFadeDot: start = 1, m_flEndFadeDot: end = 2 } = def, aligned = /NORMAL$/.test(def.m_nOrientationType ?? "");
    const mode = (def.m_nOutputBlendMode ?? "ALPHA").replace("PARTICLE_OUTPUT_BLEND_MODE_", "");
    const reference = perParticle(def.m_nPerParticleAlphaReference), window_ = perParticle(def.m_nPerParticleAlphaRefWindow), opaque = (def.m_nAlphaReferenceType ?? "").replace("PARTICLE_ALPHA_REFERENCE_", "");
    this.windowed = window_ > 0;
    const crop = (def.m_nCropTextureOverride ?? "").replace("PARTICLE_SEQUENCE_CROP_OVERRIDE_", "");
    this.reach = motion ? sheets.sheets[motion] : null;
    this.base = sheets.sheets[layers[0].name];
    const color = (key) => vector(def[key], [1, 1, 1])({ random: { next: () => 0 }, age: 0 }, -1, []);
    const fixed = {
      tSheets: sheets.texture, tDepth: null, tMotion: null, tLayers: layers.map(() => null),
      uBlendFrames: def.m_bBlendFramesSeq0 ?? true, uCropFrames: crop === "FORCE_ON" || (crop !== "FORCE_OFF" && layers.every(({ effect }, at) => !at || effect === 2)),
      uAnimationRate: def.m_nAnimationType === "ANIMATION_TYPE_MANUAL_FRAMES" ? 1 : (def.m_flAnimationRate ?? 0.1), uAnimateInFps: Boolean(def.m_bAnimateInFPS), uGammaColors: def.m_bGammaCorrectVertexColors ?? true,
      uAnyLayerHasSheet: this.rows.some(({ count }) => count > 0), uSheet: this.rows.flatMap(({ first, count }) => [first, count]), uModes: layers.map(({ modes }) => modes),
      uEffect: layers.map(({ effect }) => effect), uChannels: layers.map(({ channels }) => channels), uBlend: layers.map(({ join }) => join),
      uSizeClampAndFade: sprite || Boolean(def.m_bEnableFadingAndClamping), uViewAngleFade: start < 1 && end > start && (!sprite || aligned), uViewAngleFadeDots: [start, end],
      uBlendFactor: FACTORS[mode] ?? 1, uFeather: /_ON_/.test(def.m_nFeatheringMode ?? ""), uFog: def.m_nFogType !== "PARTICLE_FOG_DISABLED", uHidden: this.glows && !def.m_bDisableZBuffering,
      uAlphaReference: reference > 0, uReferenceModes: [reference, window_], uReferenceOpaque: [Number(/^OPAQUE_/.test(opaque)), Number(/_OPAQUE$/.test(opaque))], uReferenceSoftness: [0, 0],
      uEdge: def.m_bDistanceAlpha && def.m_bSoftEdges ? [def.m_flEdgeSoftnessEnd ?? 0.5, def.m_flEdgeSoftnessStart ?? 0.6] : [1000, -1000], uDepthScale: this.glows ? [2, 2] : [1, 1],
      uMotionSheet: [0, 0], uMotionScale: [0, 0], uFrameZoom: [1, 1], uSizeBounds: [0, 0, 0, 0], uFeatherRange: [0, 0], uAlphaRemap: [1, 0], uDepthBias: 0, uRope: [0, 1], uClampV: Boolean(def.m_bClampV), uLit: false,
      uPlacing: layers.flatMap(() => [1, 1, 0, 0]), uTurning: layers.map(() => 0), uAmount: layers.map(() => 1), uDistortion: layers.map(() => 0), uZoom: layers.map(() => 0), uCenterOffset: [0, 0],
      uHeadColor: trail ? color("m_vecHeadColorScale") : [1, 1, 1], uTailColor: trail ? color("m_vecTailColorScale") : [1, 1, 1],
    };
    if (this.reach) {
      const { first, count } = sheets.of(motion);
      fixed.uMotionSheet = [first, count];
    }
    for (const key of ["uOverbright", "uAddSelf", "uDiffuse", "uSelfIllum", "uDesaturation", "uFeatherFilter"]) fixed[key] = 0;
    if (sprite) this.offsets = [n("m_flCenterXOffset", 0), n("m_flCenterYOffset", 0)];
    this.fixed = fixed;
    this.settings = {
      defines: { KIND: this.kind, LAYERS: layers.length, MOTION: Number(Boolean(motion)) }, vertexShader: VERTEX, fragmentShader: FRAGMENT, side: THREE.DoubleSide, forceSinglePass: true,
      transparent: true, depthWrite: false, depthTest: !this.glows && !def.m_bDisableZBuffering, toneMapped: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor,
      blendDst: mode === "LIGHTEN" ? THREE.OneFactor : THREE.OneMinusSrcAlphaFactor, blendEquation: mode === "LIGHTEN" ? THREE.MaxEquation : THREE.AddEquation,
    };
    const pictures = layers.map(({ name, stops, clamp }) => (name ? game.textures.get(name, { color: true, clamp }) : Promise.resolve(gradient(stops, clamp))));
    if (motion) pictures.push(game.textures.get(motion, { clamp: layers[0].clamp }));
    this.ready = Promise.all(pictures).then((textures) => {
      fixed.tLayers = textures.slice(0, layers.length);
      fixed.tMotion = textures[layers.length] ?? null;
      this.loaded = true;
    });
  }

  /** The next free batch in a scene. */
  batch(scene) {
    let pool = this.pools.get(scene);
    if (!pool) this.pools.set(scene, (pool = { used: 0, batches: [] }));
    const batch = (pool.batches[pool.used] ??= new Batch(this, scene));
    pool.used++;
    return batch;
  }

  /** What the shader needs to know that follows the running system. */
  tell(uniforms, system, look) {
    const { inputs, layers, rows, fixed } = this, { asked, offset } = system.random;
    system.random.offset = 0;
    const value = (input) => input(system, -1);
    for (const key of ["uOverbright", "uDiffuse", "uSelfIllum", "uFeatherFilter"]) uniforms[key].value = value(inputs[key]);
    uniforms.uAddSelf.value = 1 + value(inputs.uAddSelf);
    uniforms.uDesaturation.value = unit(value(inputs.uDesaturation));
    uniforms.uDepthBias.value = -value(inputs.depth);
    const zero = value(inputs.zero), one = value(inputs.one);
    uniforms.uAlphaRemap.value = zero === one ? [1, 0] : [1 / (one - zero), -zero / (one - zero)];
    uniforms.uSizeBounds.value = [inputs.least, inputs.fades, inputs.faded, inputs.most].map(value);
    uniforms.uFeatherRange.value = [value(inputs.near), value(inputs.far)];
    if (fixed.uAlphaReference) {
      const soft = value(inputs.soft);
      uniforms.uReferenceSoftness.value = this.windowed ? [soft / 2, soft / 2] : [0, soft];
    }
    layers.forEach((layer, at) => {
      layer.placing.forEach((input, k) => (uniforms.uPlacing.value[4 * at + k] = value(input)));
      uniforms.uTurning.value[at] = value(layer.turn) * (rows[at].count ? 1 : Math.PI / 180);
      uniforms.uAmount.value[at] = value(layer.amount);
      uniforms.uDistortion.value[at] = value(layer.distortion);
      const zoom = value(layer.zoom);
      uniforms.uZoom.value[at] = ((zoom % 10) + 10) % 10;
      if (at < 2 && this.kind === SPRITE) uniforms.uFrameZoom.value[at] = unit(1 / zoom);
    });
    if (this.reach) uniforms.uMotionScale.value = [(this.reach.reach * value(inputs.wideU)) / this.base.width, (this.reach.reach * value(inputs.wideV)) / this.base.height];
    if (this.offsets) uniforms.uCenterOffset.value = this.offsets.map(value);
    if (look.rope) uniforms.uRope.value = look.rope;
    uniforms.uLit.value = uniforms.uDiffuse.value > 0;
    Object.assign(system.random, { asked, offset });
  }

  dispose() {
    for (const { batches } of this.pools.values()) for (const batch of batches) batch.dispose();
  }
}

/** Cards drawn in one go. */
class Batch {
  constructor(painter, scene) {
    this.painter = painter;
    const { effects, fixed, settings } = painter, { game } = effects;
    const own = Object.fromEntries(Object.entries(fixed).map(([key, value]) => [key, { value: Array.isArray(value) ? [...value] : value }]));
    this.material = new THREE.ShaderMaterial({ ...settings, uniforms: { ...game.uniforms, ...game.places(), ...own, tDepth: effects.depth, uClip: effects.clip, uAhead: effects.ahead } });
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), this.material);
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.visible = false;
    this.room = 0;
    scene.add(this.mesh);
  }

  /** Numbers for so many cards. */
  numbers(cards) {
    if (cards > this.room) this.widen(Math.max(16, 2 ** Math.ceil(Math.log2(cards))));
    return this.buffer.array;
  }

  widen(room) {
    const { kind } = this.painter, rope = kind === ROPE, stride = STRIDE[kind];
    this.room = room;
    this.mesh.geometry.dispose();
    const geometry = (this.mesh.geometry = rope ? new THREE.BufferGeometry() : new THREE.InstancedBufferGeometry());
    this.buffer = rope ? new THREE.InterleavedBuffer(new Float32Array(room * 4 * stride), stride) : new THREE.InstancedInterleavedBuffer(new Float32Array(room * stride), stride);
    this.buffer.setUsage(THREE.DynamicDrawUsage);
    let at = 0;
    for (const [name, size] of Object.entries(SLOTS[kind])) {
      geometry.setAttribute(name, new THREE.InterleavedBufferAttribute(this.buffer, size, at));
      at += size;
    }
    geometry.setIndex(rope ? Array.from({ length: room }, (_, quad) => QUAD.map((corner) => quad * 4 + corner)).flat() : QUAD);
    // Asked for when things are sorted, though these have an order of their own.
    geometry.boundingSphere = new THREE.Sphere();
  }

  show(cards, order) {
    const { mesh, buffer, painter } = this, rope = painter.kind === ROPE;
    buffer.clearUpdateRanges();
    buffer.addUpdateRange(0, cards * buffer.stride * (rope ? 4 : 1));
    buffer.needsUpdate = true;
    if (rope) mesh.geometry.setDrawRange(0, cards * 6);
    else mesh.geometry.instanceCount = cards;
    mesh.renderOrder = order;
    mesh.visible = true;
    this.material.uniformsNeedUpdate = true;
  }

  dispose() {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}

/** The renderers of a definition that draw cards; what only shows on water is left out. */
const drawn = (def) => (def?.m_Renderers ?? []).filter((each) => KINDS[each._class] !== undefined && !each.m_bOnlyRenderInEffectsWaterPass);

/** Those that leave marks on what is around. */
const projected = (def) => (def?.m_Renderers ?? []).filter(({ _class }) => _class === "C_OP_RenderProjected");

/** Reads the game's particle systems. What they are drawn with stays with the map. */
export async function loadCards(game) {
  const reply = await fetch("/assets/effects.json");
  if (!reply.ok) throw new Error("the particle effects have not been exported");
  return new Cards(game, await reply.json());
}

/** Draws the systems it is given into the game's picture. */
export class Cards {
  /** `book` is effects.json, as tools/effects.mjs writes it. */
  constructor(game, book) {
    this.game = game;
    this.book = book;
    this.library = { systems: book.systems, snapshot: (name) => book.snapshots[name] };
    this.sheets = new Sheets(book.sheets);
    this.painters = new Map();
    this.depth = { value: null };
    this.clip = { value: new THREE.Vector2() };
    this.ahead = { value: new THREE.Vector3() };
    // What stands in the world and what is held in front of the eye, each with what only its glow shows.
    this.passes = Object.fromEntries(["world", "held"].map((name) => [name, { scene: new THREE.Scene(), glow: new THREE.Scene(), cards: 0, glows: 0 }]));
    for (const { scene, glow } of Object.values(this.passes)) scene.matrixWorldAutoUpdate = glow.matrixWorldAutoUpdate = false;
    this.bloom = new Bloom();
    this.eye = { value: new THREE.Vector3() };
    const shared = { tDepth: this.depth, uClip: this.clip, uAhead: this.ahead, uEye: this.eye };
    this.marks = new Marks(game.textures, book.decals, shared);
    this.picture = { value: null };
    this.lights = new Lights(game, { ...shared, tPicture: this.picture });
  }

  /**
   * Has everything there is ready before any of it is needed: fetches the pictures, has the graphics card make the
   * shaders, and draws each thing once, too small to see. What is left for later would hold up the picture it first shows
   * in. The pictures need not wait for `map`.
   */
  prepare(target, map) {
    return (this.prepared ??= this.rehearse(target, map));
  }

  async rehearse(target, map) {
    const { renderer } = this.game, { scene, glow } = this.passes.world, camera = new THREE.PerspectiveCamera(), names = Object.keys(this.book.decals);
    const painters = Object.values(this.library.systems).flatMap(drawn).map((def) => this.painter(def));
    await Promise.allSettled([...painters.map((painter) => painter.ready), ...names.map((name) => this.marks.prepare(name))]);
    await map;
    this.lay([], { world: camera });
    const pass = this.passes.world;
    for (const painter of painters.filter(({ loaded }) => loaded)) {
      const batch = painter.batch(painter.glows ? glow : scene);
      batch.numbers(1);
      batch.show(1, 0);
      pass[painter.glows ? "glows" : "cards"]++;
    }
    for (const name of names) this.marks.add(name, { at: [0, 0, 0], normal: [0, 0, 1], up: [1, 0, 0], size: [0, 0, 0] });
    this.lights.lamp().uniforms.uReach.value = 0;
    // What a shader has to put out depends on where it draws to.
    const shaders = [[scene, target], [this.marks.scene, target], [this.lights.scene, target], [glow, this.bloom.source]].map(([each, to]) => {
      renderer.setRenderTarget(to);
      return renderer.compileAsync(each, camera);
    });
    renderer.setRenderTarget(null);
    await Promise.all(shaders);
    this.render(renderer, "world", camera, target);
    this.bloom.render(renderer);
    renderer.setRenderTarget(null);
    this.lay([], { world: camera });
  }

  painter(def) {
    let painter = this.painters.get(def);
    if (!painter) this.painters.set(def, (painter = new Painter(this, def)));
    return painter;
  }

  /**
   * Lays out the cards of `shows` = [{system, share, at, held, veil, bare}] for this picture; smokes cannot cover the
   * glow, so `veil` says how much of it gets through them. Of a `bare` one only the marks are there. `cameras` are the ones the world
   * and what is held are seen through, `marks` = [[material, mark]] what else is on the walls.
   */
  lay(shows, cameras, marks = []) {
    this.marks.clear();
    this.lights.clear();
    for (const [name, mark] of marks) this.marks.add(name, mark);
    for (const { pools } of this.painters.values()) {
      for (const pool of pools.values()) {
        for (let at = 0; at < pool.used; at++) pool.batches[at].mesh.visible = false;
        pool.used = 0;
      }
    }
    for (const pass of Object.values(this.passes)) pass.cards = pass.glows = 0;
    const views = { world: view(cameras.world), held: cameras.held && view(cameras.held) };
    const far = ({ at }) => Math.hypot(...at.map((value, k) => value - views.world.eye[k]));
    let order = 0;
    for (const show of shows.map((each) => ({ ...each, far: far(each) })).sort((a, b) => b.far - a.far)) {
      const name = show.held ? "held" : "world";
      if (views[name]) for (const system of show.system.all()) order = this.layOne(system, show, this.passes[name], views[name], order);
    }
  }

  layOne(system, { share, at, veil, bare }, pass, seen, order) {
    if (!system.count) return order;
    system.looks ??= drawn(system.def).map((def) => {
      const painter = this.painter(def);
      return { painter, look: new Look(def, system, painter.rows[0]) };
    });
    for (const def of projected(system.def)) this.marks.project(system, def);
    for (const def of (system.def.m_Renderers ?? []).filter(isLight)) this.lights.shine(system, def);
    if (bare) return order;
    for (const { painter, look } of system.looks) {
      if (!painter.loaded) continue;
      let batch = null;
      const cards = look.cards(seen, share, (room) => {
        batch = painter.batch(painter.glows ? pass.glow : pass.scene);
        return batch.numbers(room);
      });
      if (!cards) continue;
      painter.tell(batch.material.uniforms, system, look);
      if (painter.glows) batch.material.uniforms.uOverbright.value *= veil;
      if (batch.material.uniforms.uLit.value) {
        system.lit ??= surroundings(system.def.m_nLightingControlPoint >= 0 ? system.point(system.def.m_nLightingControlPoint).position : at, this.game.lighting);
        this.game.surround(batch.material, system.lit.cubemap, system.lit.probe);
      }
      batch.show(cards, order++);
      pass[painter.glows ? "glows" : "cards"] += cards;
    }
    return order;
  }

  /** Draws one pass over `target`; its glow goes into a picture of its own. */
  render(renderer, name, camera, target) {
    const { scene, glow, cards, glows } = this.passes[name];
    const marked = name === "world" && (this.marks.any || this.lights.count > 0);
    if (!cards && !glows && !marked) return;
    this.depth.value = target.depthTexture;
    this.picture.value = target.texture;
    this.clip.value.set(camera.near, camera.far);
    const way = camera.getWorldDirection(new THREE.Vector3());
    this.ahead.value.set(way.z, way.x, way.y);
    if (marked) {
      const { x, y, z } = camera.position;
      this.eye.value.set(z, x, y).divideScalar(INCH);
      renderer.setRenderTarget(target);
      this.marks.render(renderer, camera);
      this.lights.render(renderer, camera);
    }
    if (glows) this.bloom.add(renderer, glow, camera, target);
    renderer.setRenderTarget(target);
    if (cards) renderer.render(scene, camera);
  }

  dispose() {
    for (const painter of this.painters.values()) painter.dispose();
    this.sheets.dispose();
    this.bloom.dispose();
    this.marks.dispose();
    this.lights.dispose();
  }
}

const INCH = 0.0254;
function view(camera) {
  const [right, up, back] = [0, 1, 2].map((column) => new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, column)).map(({ x, y, z }) => [z, x, y]);
  const { x, y, z } = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
  return { eye: [z / INCH, x / INCH, y / INCH], ahead: back.map((part) => -part), right, up, zoom: camera.projectionMatrix.elements[5] };
}
