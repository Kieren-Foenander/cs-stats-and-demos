// A CS2 map as the game lights it, plus the picture finishing that follows:
// exposure, the map's tone curve and its colour grading.
import * as THREE from "three";
import { FullScreenQuad } from "three/addons/postprocessing/Pass.js";
import { clock } from "../clock.js";
import { Detail } from "./detail.js";
import { INCH, surfaceMaterial, toLinear } from "./surface.js";
import { Smokes } from "./smoke.js";
import { loadCards } from "./effects/render.js";
import { Textures } from "./textures.js";
import { surroundings } from "./volumes.js";

/** What each vertex carries, in the order tools/world.mjs writes it. */
const ATTRIBUTES = [
  ["position", Float32Array, 3], ["uv", Float32Array, 2], ["uv2", Float32Array, 2], ["normal", Int16Array, 3], ["frame", Int16Array, 4],
  ["light", Uint16Array, 2], ["paint", Uint8Array, 4], ["shade", Uint8Array, 4], ["tint", Uint8Array, 4],
];
/** Layer of everything that casts a shadow, seen or not. */
export const CASTERS = 1;
/** How far from the fight things still cast a shadow, in metres. */
export const SHADE = 12;
/** Width of textures nobody is close to, on the map and in the scenery around it. */
const NEARBY = 1024;
const DISTANT = 512;
/** The upright field of view of players, and below which one looks through a scope. */
const EYES = 73.74;
const SCOPED = 50;
/** About how many milliseconds the first picture of a mesh takes. */
const REHEARSING = 0.5;
const DEFAULT_CURVE = [0, 0.15, 0.5, 0.1, 0.2, 0.02, 0.3, 4];

/** Scene metres to the game's inches. */
export const toGame = ({ x, y, z }, into = new THREE.Vector3()) => into.set(z / INCH, x / INCH, y / INCH);

/** One number for the reflections and light probes a piece is lit by. */
const around = (cubemap, probe) => cubemap * 4096 + probe;

/** Pieces that can share settings follow each other, the nearest first. */
function inOrder(a, b) {
  return a.groupOrder - b.groupOrder || a.renderOrder - b.renderOrder || a.material.id - b.material.id
    || (a.object.userData.around ?? 0) - (b.object.userData.around ?? 0) || a.z - b.z || a.id - b.id;
}

/** Fog is one thing: what a map and its distant scenery have in common. */
const FOG = ["uGradientColor", "uGradientRange", "uGradientHeight", "tFogSky", "uCubeFog", "uCubeFogHeight", "uSkyTurn", "tCast", "uCastMatrix", "uTime"];

/** One exported map: `name` is its file here, `map` the game's own name for it. */
class Place {
  constructor(renderer, name, map, size) {
    this.renderer = renderer;
    this.name = name;
    this.map = map;
    this.textures = new Textures(renderer, map.replaceAll("/", "~"));
    this.detail = new Detail(this.textures, size);
    this.group = new THREE.Group();
    // Nothing on a map moves, so its thousands of positions need no upkeep.
    this.group.updateMatrixWorld = () => {};
    const flat = (...rgba) => {
      const texture = new THREE.DataTexture(new Uint8Array(rgba), 1, 1);
      texture.needsUpdate = true;
      return texture;
    };
    const cube = new THREE.CubeTexture(Array.from({ length: 6 }, () => new ImageData(1, 1)));
    cube.needsUpdate = true;
    this.empty = { cube, volume: new THREE.Data3DTexture(new Uint8Array(4), 1, 1, 1) };
    this.empty.volume.needsUpdate = true;
    this.shared = {
      white: flat(255, 255, 255, 255), black: flat(0, 0, 0, 255), flat: flat(128, 128, 200, 255),
    };
    const uniform = (value) => ({ value });
    this.uniforms = {
      uEye: uniform(new THREE.Vector3()), uSunDirection: uniform(new THREE.Vector3(0, 0, 1)), uSunColor: uniform(new THREE.Vector3()),
      uSunChannel: uniform(new THREE.Vector4(1, 0, 0, 0)), uGradientColor: uniform(new THREE.Vector4()), uGradientRange: uniform(new THREE.Vector4(0, 0, 1, 0)),
      uGradientHeight: uniform(new THREE.Vector2()), tFogSky: uniform(cube), uCubeFog: uniform(new THREE.Vector4()), uCubeFogHeight: uniform(new THREE.Vector4()),
      uSkyTurn: uniform(new THREE.Vector4(1, 0, 1, 0)), tCast: uniform(null), uCastMatrix: uniform(new THREE.Matrix4()), uCastOn: uniform(0),
      tIrradiance: uniform(this.shared.black), tDirection: uniform(this.shared.flat), tShadow: uniform(this.shared.black),
      tProbes: uniform(this.empty.volume), tProbeShadow: uniform(this.empty.volume), uProbeDims: uniform(new THREE.Vector3(1, 1, 1)),
      uTime: uniform(0), uPlace: uniform(new THREE.Vector4(0, 0, 0, 1)),
      white: this.shared.white, black: this.shared.black, flat: this.shared.flat,
    };
    this.reflections = [];
  }

  /** Geometry first, so there is something to look at while textures arrive. */
  async load(progress) {
    const fetched = async (name) => {
      const reply = await fetch(`/assets/${name}`);
      if (!reply.ok) throw new Error(`could not read ${name}`);
      return reply;
    };
    const [description, buffer] = await Promise.all([
      fetched(`${this.name}.json`).then((reply) => reply.json()), fetched(`${this.name}.bin`).then((reply) => reply.arrayBuffer()),
    ]);
    this.lighting = description.lighting;
    const extra = this.prepare(description);
    const baked = this.light(description.lighting);
    const ready = this.build(description, buffer);
    let done = 0;
    for (const one of ready) one.then(() => progress?.(++done / ready.length));
    await Promise.all([extra, baked, ...ready]);
  }

  prepare() {}

  light({ sun, gradientFog, cubemapFog }) {
    const { uniforms, textures, map } = this;
    if (sun) {
      const [pitch, yaw] = sun.angles.map(THREE.MathUtils.degToRad);
      uniforms.uSunDirection.value.set(-Math.cos(pitch) * Math.cos(yaw), -Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch));
      uniforms.uSunColor.value.fromArray(sun.color.map((value) => toLinear(value) * sun.brightness));
      uniforms.uSunChannel.value.fromArray([0, 1, 2, 3].map((channel) => Number(channel === sun.channel)));
    }
    if (gradientFog) {
      const { color, strength, opacity, start, end, falloff, height } = gradientFog;
      uniforms.uGradientColor.value.set(...color.map((value) => toLinear(value) * strength), opacity);
      uniforms.uGradientRange.value.set(-start / (end - start), 1 / (end - start), falloff, height?.[2] ?? 0);
      if (height) uniforms.uGradientHeight.value.set(1 - height[0] / (height[0] - height[1]), 1 / (height[0] - height[1]));
    }
    const path = `maps/${map}/lightmaps`;
    const jobs = [];
    const fill = (loading, use) => jobs.push(loading.then(use, (problem) => console.warn(problem.message)));
    const options = { clamp: true, largest: 8192 };
    fill(textures.get(`${path}/irradiance.vtex`, options), (texture) => (uniforms.tIrradiance.value = texture));
    fill(textures.get(`${path}/directional_irradiance.vtex`, options), (texture) => (uniforms.tDirection.value = texture));
    fill(textures.get(`${path}/direct_light_shadows.vtex`, options), (texture) => (uniforms.tShadow.value = texture));
    fill(textures.get(`${path}/env_light_probe_volume_atlas.vtex`, options), (texture) => {
      const [width, height, depth] = texture.userData.size;
      uniforms.uProbeDims.value.set(width, height, depth / 6);
      uniforms.tProbes.value = texture;
    });
    fill(textures.get(`${path}/env_light_probe_volume_atlas_dlshd.vtex`, options), (texture) => (uniforms.tProbeShadow.value = texture));
    fill(textures.cubes(`maps/${map}/cubemaps/env_cubemap_array.vtex`), (cubes) => (this.reflections = cubes));
    if (cubemapFog?.sky) {
      const { sky, start, end, falloff, lodBias, height } = cubemapFog;
      fill(textures.get(sky.texture), (texture) => {
        uniforms.tFogSky.value = texture;
        uniforms.uSkyTurn.value.copy(skyTurn(sky));
        uniforms.uCubeFog.value.set(-start / (end - start), 1 / (end - start), lodBias, falloff);
        const [low, high, exponent] = height ?? [0, 0, 0];
        uniforms.uCubeFogHeight.value.set(height ? 1 - low / (low - high) : 1, height ? 1 / (low - high) : 0, exponent, Math.log2(texture.userData.size[0]) - 3);
      });
    }
    return Promise.all(jobs);
  }

  build({ vertices, materials, groups, sight }, buffer) {
    const attributes = {};
    let at = 0;
    for (const [name, Type, width] of ATTRIBUTES) {
      const list = new Type(buffer, at, vertices * width);
      attributes[name] = new THREE.BufferAttribute(list, width, Type !== Float32Array);
      at += Math.ceil(list.byteLength / 4) * 4;
    }
    const corners = groups.reduce((sum, { count }) => sum + count, 0);
    const index = new THREE.BufferAttribute(new Uint32Array(buffer, at, corners), 1);
    if (sight) this.sight = new Sight(sight, groups.length, buffer, at + corners * 4);
    const made = new Map();
    const ready = [];
    for (const { material: number, lightmap, cubemap, probe, start, count, low, high } of groups) {
      const key = `${number},${lightmap}`;
      if (!made.has(key)) {
        const material = surfaceMaterial(materials[number], { shared: this.uniforms, lighting: this.places(), textures: this.detail, world: true, lightmap });
        made.set(key, material);
        ready.push(material.userData.ready);
      }
      const geometry = new THREE.BufferGeometry();
      Object.assign(geometry.attributes, attributes);
      geometry.setIndex(index);
      geometry.setDrawRange(start, count);
      geometry.boundingBox = new THREE.Box3(new THREE.Vector3(...low), new THREE.Vector3(...high));
      geometry.boundingSphere = geometry.boundingBox.getBoundingSphere(new THREE.Sphere());
      const mesh = new THREE.Mesh(geometry, made.get(key));
      mesh.matrixAutoUpdate = false;
      if (mesh.material.userData.decal) mesh.renderOrder = 1;
      mesh.userData.around = around(cubemap, probe);
      mesh.onBeforeRender = () => this.surround(mesh.material, cubemap, probe);
      this.group.add(mesh);
      mesh.material.userData.ready.then(() => this.detail.wear(mesh, mesh.material.userData));
    }
    return ready;
  }

  /** Leaves out what walls hide from `eye`, in the game's coordinates. */
  hide(eye) {
    const seen = this.sight?.from(eye);
    if (seen === undefined) return;
    this.group.children.forEach((mesh, number) => (mesh.visible = !seen || (seen[number >> 3] >> (number & 7) & 1) === 1));
  }

  /** Settings that change from one object to the next. */
  places() {
    const uniform = (value) => ({ value });
    return {
      tReflection: uniform(this.empty.cube), uCubeOrigin: uniform(new THREE.Vector4()), uCubeLow: uniform(new THREE.Vector3(-1, -1, -1)), uCubeHigh: uniform(new THREE.Vector3(1, 1, 1)),
      uProbeOrigin: uniform(new THREE.Vector4()), uProbeLow: uniform(new THREE.Vector3()), uProbeSize: uniform(new THREE.Vector3(1, 1, 1)),
      uProbeCount: uniform(new THREE.Vector3(1, 1, 1)), uProbeAtlas: uniform(new THREE.Vector3()),
    };
  }

  surround(material, cubemap, probe) {
    const { uniforms, userData } = material;
    // Sending a material's settings again costs more than drawing with them.
    if (userData.around === around(cubemap, probe)) return;
    // Reflections may still be on their way.
    if (this.reflections.length) userData.around = around(cubemap, probe);
    const box = this.lighting.cubemaps[cubemap];
    if (box) {
      uniforms.tReflection.value = this.reflections[box.layer] ?? this.empty.cube;
      uniforms.uCubeOrigin.value.set(...box.origin, box.yaw);
      uniforms.uCubeLow.value.fromArray(box.low);
      uniforms.uCubeHigh.value.fromArray(box.high);
    }
    const volume = this.lighting.probes[probe];
    if (volume) {
      uniforms.uProbeOrigin.value.set(...volume.origin, volume.yaw);
      uniforms.uProbeLow.value.fromArray(volume.low);
      uniforms.uProbeSize.value.fromArray(volume.high.map((value, axis) => value - volume.low[axis]));
      uniforms.uProbeCount.value.fromArray(volume.count);
      uniforms.uProbeAtlas.value.fromArray(volume.atlas);
    }
    material.uniformsNeedUpdate = true;
  }

  dispose() {
    this.detail.dispose();
    this.textures.dispose();
  }
}

/** What can be seen from where, as tools/sight.mjs prepared it. */
class Sight {
  constructor({ low, size, nodes, regions, masks, clusters }, groups, buffer, at) {
    Object.assign(this, { low, size, last: "" });
    const list = (count) => new Uint32Array(buffer, (at += count * 4) - count * 4, count);
    [this.nodes, this.regions, this.masks] = [nodes, regions, masks].map(list);
    this.width = Math.ceil(groups / 8);
    this.rows = new Uint8Array(buffer, at, clusters * this.width);
  }

  /** One bit per piece, null for all of them, or undefined if nothing changed. */
  from(eye) {
    const clusters = this.clusters(eye);
    const key = clusters.join();
    if (key === this.last) return undefined;
    this.last = key;
    if (!clusters.length) return null;
    const seen = new Uint8Array(this.width);
    for (const cluster of clusters) for (let at = 0; at < this.width; at++) seen[at] |= this.rows[cluster * this.width + at];
    return seen;
  }

  /** The clusters of air around a point; none inside walls and off the map. */
  clusters(eye) {
    const { nodes, regions, masks } = this;
    let size = this.size;
    const at = eye.map((value, axis) => value - this.low[axis]);
    if (at.some((value) => value < 0 || value > size)) return [];
    /** Steps into the eighth of the box the point is in. */
    const step = () => {
      size /= 2;
      return at.reduce((part, value, axis) => {
        if (value <= size) return part;
        at[axis] -= size;
        return part | (1 << axis);
      }, 0);
    };
    let node = 0;
    while (!(nodes[node * 2] & 1)) node = (nodes[node * 2] >>> 1) + step();
    // A leaf is 4×4×4 cells, numbered along x, then y, then z.
    const [far, near] = [step(), step()];
    const bit = [0, 1, 2].reduce((sum, axis) => sum + ((((far >> axis) & 1) * 2 + ((near >> axis) & 1)) << (axis * 2)), 0);
    const found = [];
    const first = nodes[node * 2] >>> 1;
    for (let region = first; region < first + (nodes[node * 2 + 1] & 255); region++) {
      const mask = (regions[region * 2 + 1] >>> 8) * 2 + (bit >> 5);
      if ((masks[mask] >>> (bit & 31)) & 1) found.push(regions[region * 2] & 0x7fff);
    }
    return found;
  }
}

/** The map people play on, with the scenery around it and everything after. */
export class GameScene extends Place {
  constructor(renderer, map) {
    super(renderer, map, map, NEARBY);
    this.shadow = new PlayerShadow(renderer, this.uniforms);
    this.finish = new Finish(renderer);
    this.behind = new THREE.Scene();
    this.behindCamera = new THREE.PerspectiveCamera();
    this.stood = new THREE.Vector3(Infinity);
    this.near = new WeakMap();
    this.known = new WeakSet();
    renderer.setOpaqueSort(inOrder);
  }

  async prepare({ backdrop, lighting: { sky, grade, exposure } }) {
    this.finish.grade(grade, exposure);
    const jobs = [];
    if (sky) jobs.push(this.textures.get(sky.texture).then((texture) => this.behind.add(skyDome(texture, sky)), (problem) => console.warn(problem.message)));
    if (backdrop) {
      const distance = new Place(this.renderer, `${this.map}-sky`, backdrop.map, DISTANT);
      for (const name of FOG) distance.uniforms[name] = this.uniforms[name];
      distance.uniforms.uPlace.value.set(...backdrop.origin, backdrop.scale);
      this.distance = distance;
      this.behind.add(distance.group);
      jobs.push(distance.load().catch((problem) => console.warn(`no distant scenery: ${problem.message}`)));
    }
    await Promise.all(jobs);
  }

  async load(progress) {
    this.reading = loadCards(this).catch((problem) => void console.warn(problem.message));
    await super.load(progress);
    this.smokes = new Smokes(this);
    this.cards = await this.reading;
    await this.smokes.ready.catch((problem) => console.warn(problem.message));
  }

  /** The place among the distant scenery that matches one on the map. */
  far(point) {
    const { x, y, z, w: scale } = this.distance?.uniforms.uPlace.value ?? new THREE.Vector4(0, 0, 0, 1);
    return point.clone().divideScalar(scale).add(new THREE.Vector3(y, z, x).multiplyScalar(INCH));
  }

  /** The camera among the distant scenery that matches the one on the map. */
  lookBehind(camera) {
    const { behindCamera, distance } = this;
    behindCamera.copy(camera, false);
    behindCamera.position.copy(this.far(camera.position));
    Object.assign(behindCamera, { near: 0.05, far: 20_000 });
    behindCamera.updateProjectionMatrix();
    behindCamera.updateMatrixWorld();
    if (distance) toGame(behindCamera.position, distance.uniforms.uEye.value);
    return behindCamera;
  }

  /** Has textures as sharp as the picture can show, also where `onlookers` stand, who may be looked through next. */
  sharpen(camera) {
    if (camera && !this.detail.due()) return null;
    const pixels = (fov) => this.finish.target.height / 2 / Math.tan(THREE.MathUtils.degToRad(fov) / 2);
    let people = (this.onlookers?.() ?? []).map((at) => ({ at, pixels: pixels(EYES) }));
    // While playing they take turns, looking for everyone at once takes milliseconds.
    if (camera) people = people.slice((this.turn = ((this.turn ?? 0) + 1) % (people.length || 1)), this.turn + 1);
    // A scope reaches far, but only where it points.
    const own = (camera) => ({ at: camera.position, pixels: pixels(camera.fov), view: camera.fov < SCOPED ? new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)) : null });
    return Promise.all([
      this.detail.look([...(camera ? [own(camera)] : []), ...people]),
      this.distance?.detail.look(camera ? [own(this.behindCamera)] : people.map(({ at, pixels }) => ({ at: this.far(at), pixels }))),
    ]);
  }

  /**
   * Draws everything there is once, out of sight. The graphics card otherwise
   * readies each surface when it first comes into view, and the picture stutters.
   */
  async compile(...views) {
    const { renderer, finish } = this;
    await this.sharpen();
    const all = [{ scene: this.behind, camera: this.lookBehind(views[0].camera) }, ...views];
    const preparing = all.map(({ scene, camera }) => {
      // What a shader has to put out depends on where it draws to.
      renderer.setRenderTarget(finish.target);
      return renderer.compileAsync(scene, camera);
    });
    renderer.setRenderTarget(null);
    await Promise.all(preparing);
    const undo = [];
    for (const { scene } of all) {
      scene.traverse((node) => {
        const { visible, frustumCulled } = node;
        undo.push(() => Object.assign(node, { visible, frustumCulled }));
        Object.assign(node, { visible: true, frustumCulled: false });
      });
    }
    this.shadow.render(renderer, views[0].scene, views[0].camera.position);
    finish.draw(all);
    for (const restore of undo) restore();
  }

  /** The same for models that came later, a few a picture while people are watching. */
  async rehearse(models, turns) {
    const { renderer, finish } = this, camera = new THREE.PerspectiveCamera(), scene = new THREE.Scene(), parts = new Map();
    camera.layers.enableAll();
    for (const model of models) {
      const fresh = [];
      model.traverse((node) => node.isMesh && !this.known.has(node.material) && fresh.push(node));
      if (fresh.length) parts.set(model, new Set(fresh));
    }
    renderer.setRenderTarget(finish.target);
    const preparing = [...parts].flatMap(([, meshes]) => [...meshes].map((mesh) => {
      if (this.known.has(mesh.material)) return null;
      this.known.add(mesh.material);
      return renderer.compileAsync(mesh, camera, scene);
    }));
    renderer.setRenderTarget(null);
    await Promise.all(preparing);
    for (const [model, meshes] of parts) {
      await turns.next(meshes.size * REHEARSING);
      const before = [];
      model.traverse((node) => {
        before.push([node, node.visible]);
        node.visible = !node.isMesh || meshes.has(node);
      });
      finish.draw([{ scene: model, camera }]);
      renderer.setRenderTarget(null);
      for (const [node, visible] of before) node.visible = visible;
    }
  }

  /** Relights a moving model from the probes around it. */
  follow(material, point) {
    if (!this.lighting) return;
    // A person is many pieces around one point.
    let near = this.near.get(point);
    if (!near || point.some((value, axis) => value !== near.at[axis])) this.near.set(point, (near = { at: [...point], ...surroundings(point, this.lighting) }));
    this.surround(material, near.cubemap, near.probe);
  }

  /** A material for a model the game places at run time: a player or a gun. */
  modelMaterial(source, { textures = this.textures, tint = [1, 1, 1, 1] } = {}) {
    const material = surfaceMaterial(source, { shared: this.uniforms, lighting: this.places(), textures });
    material.uniforms.uTint = { value: new THREE.Vector4(...tint) };
    return material;
  }

  /** With `repeats` set it is one more picture of a moment, and keeps the shadows and exposure of the last. `centre` is where the people are; shadows only cover the area around it. */
  render(scene, camera, overlay, centre) {
    // Once, instead of for each of the pictures it is drawn into.
    scene.matrixWorldAutoUpdate = false;
    scene.updateMatrixWorld();
    // The map's own shadows are baked.
    if (!this.repeats) {
      this.group.visible = false;
      this.shadow.render(this.renderer, scene, centre ?? camera.position);
      this.group.visible = true;
    }
    this.finish.repeats = this.repeats;
    toGame(camera.position, this.uniforms.uEye.value);
    this.hide(this.uniforms.uEye.value.toArray());
    this.uniforms.uTime.value = clock.now() / 1000;
    // Eyes adjust while walking, not when jumping to another place or player.
    this.finish.settled = this.stood.distanceTo(camera.position) < 1.5;
    this.stood.copy(camera.position);
    this.finish.render([{ scene: this.behind, camera: this.lookBehind(camera) }, { scene, camera }], this.smokes, overlay, this.cards);
    this.sharpening = this.sharpen(camera);
  }

  dispose() {
    super.dispose();
    this.distance?.dispose();
    this.shadow.dispose();
    this.smokes?.dispose();
    this.cards?.dispose();
    this.finish.dispose();
  }
}

/** A sky's turn as cosine and sine, and how bright it is. */
function skyTurn({ yaw, brightness }) {
  const angle = THREE.MathUtils.degToRad(yaw);
  return new THREE.Vector4(Math.cos(angle), Math.sin(angle), brightness, 0);
}

function skyDome(texture, sky) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, toneMapped: false, uniforms: { tSky: { value: texture }, uSkyTurn: { value: skyTurn(sky) }, uSkyTint: { value: new THREE.Vector3(...sky.tint) } },
    vertexShader: "varying vec3 vWay; void main() { vWay = position.zxy; vec4 at = projectionMatrix * mat4(mat3(viewMatrix)) * vec4(position, 1.0); gl_Position = at.xyww; }",
    fragmentShader: `uniform samplerCube tSky; uniform vec4 uSkyTurn; uniform vec3 uSkyTint; varying vec3 vWay;
      void main() { vec3 d = vec3(vWay.x * uSkyTurn.x + vWay.y * uSkyTurn.y, -vWay.x * uSkyTurn.y + vWay.y * uSkyTurn.x, vWay.z);
      gl_FragColor = vec4(textureLod(tSky, normalize(d), 0.0).rgb * uSkyTint * uSkyTurn.z, 1.0); }`,
  }));
  mesh.frustumCulled = false;
  mesh.renderOrder = 0.5;
  return mesh;
}

/** The sun's shadow of everything that moves; the map's own are baked. */
class PlayerShadow {
  constructor(renderer, uniforms) {
    this.uniforms = uniforms;
    const size = Math.min(4096, renderer.capabilities.maxTextureSize);
    const depth = new THREE.DepthTexture(size, size, THREE.UnsignedIntType);
    depth.compareFunction = THREE.LessEqualCompare;
    depth.minFilter = depth.magFilter = THREE.LinearFilter;
    // Only its depth is ever looked at, so its color is as small as can be.
    this.target = new THREE.WebGLRenderTarget(size, size, { depthTexture: depth, format: THREE.RedFormat });
    this.camera = new THREE.OrthographicCamera(-SHADE, SHADE, SHADE, -SHADE, 1, 81);
    this.camera.layers.set(CASTERS);
    this.material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  }

  render(renderer, scene, centre) {
    const { camera, uniforms, target } = this;
    const { x, y, z } = uniforms.uSunDirection.value;
    // The game's axes, turned into the scene's.
    camera.position.copy(centre).add(new THREE.Vector3(y, z, x).multiplyScalar(40));
    camera.lookAt(centre);
    camera.updateMatrixWorld();
    uniforms.uCastMatrix.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    scene.overrideMaterial = this.material;
    renderer.setRenderTarget(target);
    renderer.clear();
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);
    scene.overrideMaterial = null;
    uniforms.tCast.value = target.depthTexture;
    uniforms.uCastOn.value = 1;
  }

  dispose() {
    this.target.dispose();
    this.material.dispose();
  }
}

const COVER = "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }";
/** Side of the small picture brightness is measured on. */
const METER = 64;
/** The brightness the game aims to show everything at. */
const MIDDLE_GREY = 0.18;

/**
 * Brightens dark places and dims bright ones over about a second, between the
 * limits set by the map. Stays on the graphics card, reading back would stall.
 */
class Exposure {
  constructor(renderer) {
    this.renderer = renderer;
    this.meter = new THREE.WebGLRenderTarget(METER, METER, { type: THREE.HalfFloatType, depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
    const one = () => new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    this.states = [one(), one()];
    const quad = (uniforms, fragmentShader) => new FullScreenQuad(new THREE.ShaderMaterial({ depthTest: false, depthWrite: false, toneMapped: false, uniforms, vertexShader: COVER, fragmentShader }));
    this.measure = quad({ tScene: { value: null } }, `uniform sampler2D tScene; varying vec2 vUv;
      void main() {
        float sum = 0.0;
        for (int x = 0; x < 4; x++) for (int y = 0; y < 4; y++) {
          vec3 c = textureLod(tScene, vUv + (vec2(x, y) - 1.5) / ${4 * METER}.0, 0.0).rgb;
          sum += log2(clamp(dot(c, vec3(0.2125, 0.7154, 0.0721)), 0.005, 32.0));
        }
        gl_FragColor = vec4(sum / 16.0);
      }`);
    this.adapt = quad({ tMeter: { value: this.meter.texture }, tLast: { value: null }, uLimits: { value: new THREE.Vector2(1, 1) }, uStep: { value: 0 } }, `
      uniform sampler2D tMeter, tLast; uniform vec2 uLimits; uniform float uStep;
      void main() {
        float wanted = ${MIDDLE_GREY} / exp2(textureLod(tMeter, vec2(0.5), ${Math.log2(METER)}.0).r);
        float target = log2(wanted < uLimits.x ? uLimits.x : min(uLimits.y, wanted));
        float last = log2(max(texelFetch(tLast, ivec2(0), 0).r, 1e-3));
        float away = target - last;
        gl_FragColor = vec4(exp2(uStep < 0.0 ? target : last + sign(away) * min(min(abs(away) * 0.5, 1.0) * uStep, abs(away))));
      }`);
    this.at = 0;
  }

  /** The exposure for this picture, as a single pixel. */
  update(scene, settled) {
    const { renderer, states, measure, adapt } = this;
    const now = clock.now() / 1000;
    measure.material.uniforms.tScene.value = scene;
    renderer.setRenderTarget(this.meter);
    measure.render(renderer);
    adapt.material.uniforms.tLast.value = states[0].texture;
    adapt.material.uniforms.uStep.value = settled ? Math.min(now - this.at, 0.1) : -1;
    renderer.setRenderTarget(states[1]);
    adapt.render(renderer);
    renderer.setRenderTarget(null);
    states.reverse();
    this.at = now;
    return states[0].texture;
  }

  dispose() {
    for (const target of [this.meter, ...this.states]) target.dispose();
    for (const quad of [this.measure, this.adapt]) {
      quad.material.dispose();
      quad.dispose();
    }
  }
}

/** Draws the scene in full range, then develops it like the game does. */
class Finish {
  constructor(renderer) {
    this.renderer = renderer;
    this.exposure = new Exposure(renderer);
    this.settled = false;
    this.target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4, depthTexture: new THREE.DepthTexture(1, 1, THREE.UnsignedIntType) });
    const table = new THREE.Data3DTexture(new Uint8Array([0, 0, 0, 255, 255, 0, 0, 255, 0, 255, 0, 255, 255, 255, 0, 255, 0, 0, 255, 255, 255, 0, 255, 255, 0, 255, 255, 255, 255, 255, 255, 255]), 2, 2, 2);
    this.material = new THREE.ShaderMaterial({
      depthTest: false, depthWrite: false, toneMapped: false,
      uniforms: { tScene: { value: this.target.texture }, tTable: { value: smooth(table) }, uTable: { value: new THREE.Vector2(0.5, 0.25) }, uCurve: { value: DEFAULT_CURVE }, tExposure: { value: null }, tGlow: { value: null }, uGlow: { value: 0 } },
      vertexShader: COVER,
      fragmentShader: `uniform sampler2D tScene, tExposure, tGlow; uniform float uGlow; uniform highp sampler3D tTable; uniform vec2 uTable; uniform float uCurve[8]; varying vec2 vUv;
        vec3 curve(vec3 c) {
          float A = uCurve[1], B = uCurve[2], C = uCurve[3], D = uCurve[4], E = uCurve[5], F = uCurve[6];
          return (c * (A * c + C * B) + D * E) / (c * (A * c + B) + D * F) - E / F;
        }
        void main() {
          float white = exp2(uCurve[7]);
          vec3 c = max(texture2D(tScene, vUv).rgb, vec3(0.0)) * texelFetch(tExposure, ivec2(0), 0).r * exp2(uCurve[0]);
          c = (c + textureLod(tGlow, vUv, 0.0).rgb * uGlow) * 2.8;
          c = curve(min(c, vec3(white))) / curve(vec3(white));
          c = clamp(mix(c * 12.92, 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)), 0.0, 1.0);
          c = textureLod(tTable, c * uTable.x + uTable.y, 0.0).rgb;
          float noise = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
          gl_FragColor = vec4(c + (noise - 0.5) / 255.0, 1.0);
        }`,
    });
    this.quad = new FullScreenQuad(this.material);
  }

  grade(grade, limits) {
    const { uniforms } = this.material;
    if (grade?.curve) uniforms.uCurve.value = grade.curve;
    this.exposure.adapt.material.uniforms.uLimits.value.fromArray(limits);
    if (!grade?.table) return;
    const { size, data } = grade.table;
    const bytes = Uint8Array.from(atob(data), (letter) => letter.charCodeAt(0));
    uniforms.tTable.value = smooth(new THREE.Data3DTexture(bytes, size, size, size));
    uniforms.uTable.value.set((size - 1) / size, 0.5 / size);
  }

  resize(width, height) {
    this.target.setSize(width, height);
  }

  /** Each of the views covers the ones before it. */
  draw(views, fresh = true) {
    this.renderer.setRenderTarget(this.target);
    if (fresh) this.renderer.clear();
    this.renderer.autoClear = false;
    for (const view of views) {
      if (!view) continue;
      this.renderer.clearDepth();
      this.renderer.render(view.scene, view.camera);
    }
    this.renderer.autoClear = true;
  }

  /** Smokes go over the views and the particles in them, and under whatever is held in front of the eye. */
  render(views, smokes, overlay, cards) {
    const { renderer, target } = this, over = (draw) => {
      renderer.autoClear = false;
      draw();
      renderer.autoClear = true;
    };
    this.draw(views);
    if (cards) over(() => cards.render(renderer, "world", views.at(-1).camera, target));
    if (smokes?.active) over(() => smokes.render(renderer, views.at(-1).camera, target));
    if (overlay) {
      this.draw([overlay], false);
      if (cards) over(() => cards.render(renderer, "held", overlay.camera, target));
    }
    const glow = cards?.bloom.render(renderer) ?? null;
    this.material.uniforms.tGlow.value = glow;
    this.material.uniforms.uGlow.value = Number(Boolean(glow));
    if (!this.repeats) this.material.uniforms.tExposure.value = this.exposure.update(this.target.texture, this.settled);
    this.quad.render(this.renderer);
  }

  dispose() {
    this.target.dispose();
    this.exposure.dispose();
    this.material.dispose();
    this.quad.dispose();
  }
}

function smooth(texture) {
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.wrapS = texture.wrapT = texture.wrapR = THREE.ClampToEdgeWrapping;
  texture.needsUpdate = true;
  return texture;
}
