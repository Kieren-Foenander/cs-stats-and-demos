// Things that belong to nobody: grenades on their way, dropped guns, the bomb.
import * as THREE from "three";
import { FAR } from "./looks.js";
import { CASTERS } from "./scene.js";
import { GETTING } from "./turns.js";

const TICKS = 64;
/** Metres around the middle of the longest gun that hold all of it. */
const REACH = 0.8;
/** How long the path of a grenade stays in the air behind it, in seconds. */
const TRAIL = 1.4;
/** How fast a grenade turns head over heels when thrown, in degrees a second. */
const SPIN = 560;
const TRAILS = { smoke: [0.75, 0.8, 0.86], flash: [1, 0.95, 0.55], he: [1, 0.3, 0.2], molotov: [1, 0.45, 0.08], incendiary: [1, 0.45, 0.08], decoy: [0.4, 0.75, 0.35] };
const MODELS = { smoke: "smokegrenade", flash: "flashbang", he: "hegrenade", molotov: "molotov", incendiary: "incendiary", decoy: "decoy" };

/** One model somewhere in the world. */
class Prop {
  constructor(looks, scene, gun) {
    Object.assign(this, { looks, scene, gun, point: [0, 0, 0], materials: [] });
    this.body = new THREE.Group();
    this.sphere = new THREE.Sphere(new THREE.Vector3(), REACH);
    /** Settles once it can be shown. */
    this.ready = Promise.resolve(looks.turns.next(GETTING)).then(() => looks.weapon(gun, this.point, { casts: true, size: FAR })).then(({ root, materials }) => {
      if (this.gone) return looks.free(materials);
      this.materials = materials;
      this.meshes = [];
      root.traverse((node) => node.isMesh && this.meshes.push(node));
      this.body.add(root);
    }).catch((problem) => console.warn(problem.message));
  }

  /** `at` in the game's coordinates, `turn` as a quaternion of the scene. */
  show(at, turn, view, shaded, place) {
    this.body.position.copy(place(at));
    this.body.quaternion.copy(turn);
    this.sphere.center.copy(this.body.position);
    const seen = view.intersectsSphere(this.sphere);
    const casts = shaded(this.body.position);
    if (!seen && !casts) return this.hide();
    this.point.splice(0, 3, at[0], at[1], at[2] + 6);
    for (const mesh of this.meshes ?? []) {
      mesh.layers[seen ? "enable" : "disable"](0);
      mesh.layers[casts ? "enable" : "disable"](CASTERS);
    }
    if (!this.body.parent) this.scene.add(this.body);
  }

  hide() {
    if (this.body.parent) this.body.removeFromParent();
  }

  dispose() {
    this.gone = true;
    this.hide();
    this.looks.free(this.materials);
  }
}

/** The game's pitch, yaw and roll as a turn in the scene. */
const turned = ([pitch, yaw, roll]) => new THREE.Quaternion().setFromEuler(new THREE.Euler(...[pitch, yaw, roll].map(THREE.MathUtils.degToRad), "YXZ"));

/** Everything lying or flying about in one round. */
export class Props {
  constructor(looks, scene, place) {
    Object.assign(this, { looks, scene, place, things: [] });
    this.trails = true;
  }

  /**
   * `grenades` as the round lists them, `items` as `{gun, from, to, at(tick)}`
   * where `gun` comes from Looks and `at` gives `[x, y, z, pitch, yaw, roll]` or null while held.
   * Resolves once all of it can be shown.
   */
  set({ grenades, items }) {
    this.clear();
    for (const grenade of grenades) {
      const { kind, path, popped, ended } = grenade;
      if (!MODELS[kind] || path.length < 2) continue;
      const flight = tumble(grenade);
      const last = path.at(-1)[0];
      // Smokes and decoys stay where they went off, the rest is gone.
      const until = kind === "smoke" || kind === "decoy" ? (ended ?? popped ?? last) : (popped ?? last);
      const line = trail(path, TRAILS[kind], this.looks.game.finish, this.place);
      this.things.push({ prop: new Prop(this.looks, this.scene, this.looks.gun(MODELS[kind])), from: path[0][0], to: until, at: (tick) => flight(tick), line, last });
    }
    for (const { gun, from, to, at } of items) {
      this.things.push({
        prop: new Prop(this.looks, this.scene, gun), from, to,
        at: (tick) => {
          const lies = at(tick);
          return lies && { at: lies, turn: turned(lies.slice(3)) };
        },
      });
    }
    return Promise.all(this.things.map(({ prop }) => prop.ready));
  }

  update(tick, camera, shaded) {
    const view = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    for (const { prop, from, to, at, line, last } of this.things) {
      const now = tick >= from && tick < to ? at(tick) : null;
      if (now) prop.show(now.at, now.turn, view, shaded, this.place);
      else prop.hide();
      if (!line) continue;
      const shown = this.trails && tick >= from && tick < last + TRAIL * TICKS;
      if (shown) line.material.uniforms.uTick.value = tick;
      if (shown !== Boolean(line.parent)) shown ? this.scene.add(line) : line.removeFromParent();
    }
  }

  clear() {
    for (const { prop, line } of this.things) {
      prop.dispose();
      line?.removeFromParent();
      line?.geometry.dispose();
      line?.material.dispose();
    }
    this.things = [];
  }
}

/**
 * Demos have where a grenade is, not how it is turned. This tumbles along the
 * way it flies, slower after every bounce, and ends up lying on its side.
 */
function tumble({ path, bounces }) {
  const first = path[0][0];
  const turns = new Float32Array(path.length);
  const headings = [];
  let [angle, speed, heading, still] = [0, SPIN, 0, path.length];
  const hits = new Set(bounces);
  for (let index = 0; index < path.length; index++) {
    const [tick, ...here] = path[index];
    const next = path[Math.min(index + 1, path.length - 1)];
    const [x, y, z] = here.map((value, axis) => next[axis + 1] - value);
    const pace = Math.hypot(x, y, z) * TICKS;
    if (Math.hypot(x, y) > 0.05) heading = Math.atan2(y, x);
    if (hits.has(tick)) speed *= 0.62;
    // Rolling to a stop.
    if (pace < 120 && index > 8) {
      speed = Math.min(speed, pace * 4);
      still = Math.min(still, index);
    }
    angle += speed / TICKS;
    turns[index] = angle;
    headings.push(heading);
  }
  // On its side is a quarter turn, whichever way that is closer.
  const rest = Math.round((angle - 90) / 180) * 180 + 90;
  for (let index = still; index < path.length; index++) {
    const share = (index - still + 1) / (path.length - still);
    turns[index] += (rest - angle) * share;
  }
  const up = new THREE.Vector3(0, 1, 0);
  return (tick) => {
    const exact = Math.min(path.length - 1, Math.max(0, tick - first));
    const index = Math.floor(exact);
    const other = Math.min(path.length - 1, index + 1);
    const share = exact - index;
    const at = [1, 2, 3].map((axis) => path[index][axis] + (path[other][axis] - path[index][axis]) * share);
    const axis = new THREE.Vector3(Math.cos(headings[index]), 0, -Math.sin(headings[index]));
    const turn = new THREE.Quaternion().setFromAxisAngle(axis, THREE.MathUtils.degToRad(turns[index] + (turns[other] - turns[index]) * share));
    return { at, turn: turn.multiply(new THREE.Quaternion().setFromAxisAngle(up, headings[index])) };
  };
}

/** A ribbon along the path that always faces the camera and fades behind it. */
function trail(path, color, finish, place) {
  const count = path.length;
  const [here, ahead, side] = [new Float32Array(count * 6), new Float32Array(count * 6), new Float32Array(count * 4)];
  const index = [];
  for (let step = 0; step < count; step++) {
    const at = place(path[step].slice(1));
    const from = place(path[Math.max(0, step - 1)].slice(1));
    const way = place(path[Math.min(count - 1, step + 1)].slice(1)).sub(from).normalize();
    for (const end of [0, 1]) {
      at.toArray(here, (step * 2 + end) * 3);
      way.toArray(ahead, (step * 2 + end) * 3);
      side.set([end * 2 - 1, path[step][0]], (step * 2 + end) * 2);
    }
    if (step) index.push(step * 2 - 2, step * 2 - 1, step * 2, step * 2, step * 2 - 1, step * 2 + 1);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(here, 3));
  geometry.setAttribute("ahead", new THREE.BufferAttribute(ahead, 3));
  geometry.setAttribute("side", new THREE.BufferAttribute(side, 2));
  geometry.setIndex(index);
  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, toneMapped: false, side: THREE.DoubleSide,
    uniforms: { uTick: { value: 0 }, uColor: { value: new THREE.Vector3(...color) }, tExposure: { value: null } },
    vertexShader: `attribute vec3 ahead; attribute vec2 side; uniform float uTick; varying float vAge; varying float vSide;
      void main() {
        vec4 at = modelViewMatrix * vec4(position, 1.0);
        vec3 way = normalize((modelViewMatrix * vec4(ahead, 0.0)).xyz);
        // At least a pixel or two wide from far away.
        float width = max(0.011, -at.z * 0.0011);
        at.xyz += normalize(cross(way, at.xyz) + vec3(1e-6)) * side.x * width;
        vAge = (uTick - side.y) / ${TICKS}.0;
        vSide = side.x;
        gl_Position = projectionMatrix * at;
      }`,
    fragmentShader: `uniform vec3 uColor; uniform sampler2D tExposure; varying float vAge; varying float vSide;
      void main() {
        if (vAge < 0.0 || vAge > ${TRAIL}) discard;
        float left = 1.0 - vAge / ${TRAIL};
        // As bright on screen in a dark tunnel as in the sun.
        gl_FragColor = vec4(uColor * 0.5 / max(0.05, texelFetch(tExposure, ivec2(0), 0).r), left * left * 0.8 * (1.0 - vSide * vSide * 0.7));
      }`,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 5;
  mesh.onBeforeRender = () => {
    material.uniforms.tExposure.value = finish.exposure.states[0].texture;
    material.uniformsNeedUpdate = true;
  };
  return mesh;
}
