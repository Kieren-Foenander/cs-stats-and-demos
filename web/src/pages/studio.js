// Where movies are filmed. Only opened by `omarcs movie`, in a browser without
// a window: draws every frame of a movie and sends it back.
import * as THREE from "three";
import { clock } from "../clock.js";
import { FilmStage, knock } from "../movie/film.js";
import { Lens } from "../movie/lens.js";
import { montageSound, soundtrack, wav } from "../movie/sound.js";
import { sideColor, Titles } from "../movie/titles.js";
import { loadMatch, loadRound } from "../round.js";
import { api, h, prepare } from "../ui.js";

/** Pictures that make up a frame: seen with someone's eyes, and through a lens that also blurs what is far away. */
const LAYERS = { video: [12, 32], draft: [6, 10], stills: [8, 28] };
/** Pictures of a frame that share the shadows of people. */
const SHADOWS = 6;
/** How long a flash or a fade takes, in seconds. */
const FLASH = 0.22;
const FADE = 0.7;
/** The colour of a shape behind a wall once it is dead, and how strong it is. */
const DEAD = [1, 0.16, 0.1, 1.9];
/** From here on it fades, in metres. */
const CLOSE = 7;

const send = async (what, body) => {
  const reply = await fetch(`/api/studio/${what}`, { method: "POST", body });
  if (!reply.ok) throw new Error((await reply.json().catch(() => null))?.error ?? "the studio stopped listening");
};

/** One of `count` points spread evenly over a round lens. */
const onLens = (index, count) => {
  const [far, round] = [Math.sqrt((index + 0.5) / count), index * 2.39996];
  return [Math.cos(round) * far, Math.sin(round) * far];
};

export async function studioPage() {
  const page = h("div", { class: "studio" });
  page.mounted = () => {
    film(page).then(() => send("done"), (problem) => send("failed", `${problem.message}`)).catch(() => {});
  };
  addEventListener("unhandledrejection", ({ reason }) => send("failed", `${reason?.message ?? reason}`).catch(() => {}));
  return page;
}

async function film(page) {
  const { reel, job, only, each, clip = null, ...montage } = await api("studio/reel");
  if (job === "mix") return send("sound", wav(await montageSound(montage)));
  const match = await loadMatch(reel.matchId);
  const numbers = [...new Set(reel.shots.map(({ round }) => round))];
  const rounds = new Map();
  for (const number of numbers) rounds.set(number, await loadRound(reel.matchId, match, number));
  await send("step", "Loading the map");
  await prepare(reel.map, page, () => false);
  clock.patient = true;
  const element = h("div", { class: "stage", style: { position: "absolute", left: "0", top: "0" } });
  page.append(element);
  const settings = await api("settings");
  const setting = (name) => (Number.isFinite(parseFloat(settings[`viewmodel_${name}`])) ? parseFloat(settings[`viewmodel_${name}`]) : undefined);
  const [fov, x, y, z] = match.players[reel.hero].look?.viewmodel ?? [];
  const viewmodel = match.players[reel.hero].steamId === match.player
    ? { fov: setting("fov") ?? fov, x: setting("offset_x") ?? x, y: setting("offset_y") ?? y, z: setting("offset_z") ?? z }
    : { fov, x, y, z };
  const first = rounds.get(reel.shots[0].round);
  const stage = new FilmStage(element, { map: reel.map, reel, round: first, weapons: match.weapons, viewmodel });
  const problems = await stage.ready;
  if (problems.length) throw new Error(problems.join(" "));
  stage.resize();
  const titles = new Titles(reel, match, rounds);
  await titles.ready();
  const camera = new Camera(stage, new Lens(stage.renderer, reel.size, reel.look), titles, reel, LAYERS[job], clip);
  if (job === "stills") return sheet(camera, rounds, only, each);
  await send("step", "Mixing the sound");
  await send("sound", wav(await soundtrack(stage, reel, rounds, clip), clip !== null));
  await video(camera, rounds);
}

/** The colour and strength of someone's shape. Up close their body says enough. */
function shape(stage, seat) {
  if (!stage.round.dead(seat, stage.tick)) return [...sideColor(stage.round.sides[seat]), 1];
  const away = stage.body(seat)?.getWorldPosition(new THREE.Vector3()).distanceTo(stage.camera.position) ?? 0;
  return [...DEAD.slice(0, 3), DEAD[3] * THREE.MathUtils.smoothstep(away, CLOSE, 2 * CLOSE)];
}

/** Takes single frames of a movie. */
class Camera {
  constructor(stage, lens, titles, reel, layers, clip) {
    Object.assign(this, { stage, lens, titles, reel, layers, ends: clip?.last ?? true });
  }

  /** Gets ready for a shot, so that nothing appears late in it. */
  async load(shot, round) {
    await this.stage.enter(round);
    await this.stage.scout(shot);
    // Someone with a camera opens it further in a dark corner, up to a point.
    const index = this.reel.shots.indexOf(shot);
    const layers = this.layers;
    Object.assign(this, { gain: 1, layers: [2, 2] });
    let light = 0;
    for (const share of [0.3, 0.6]) {
      await this.take(index, shot.seconds * share, 0, false);
      light += (await this.lens.light()) / 2;
    }
    Object.assign(this, { layers, gain: Math.max(1, Math.min(shot.seat === null ? 1.7 : 1.3, 0.34 / light)) });
  }

  /** The frame that starts at `second` of a shot. */
  async take(index, second, seed = 0, written = true) {
    const { stage, lens, titles, reel, layers } = this;
    const shot = reel.shots[index];
    const next = reel.shots[index + 1] ?? null;
    const count = shot.seat === null ? layers[1] : layers[0];
    const open = reel.look.blur / reel.fps;
    const ghost = shot.xray ?? null;
    // Big words stand behind whoever the shot is about.
    const behind = written && shot.seat === null && ghost === null && (shot.clock === "big" || ["title", "punch"].includes(shot.caption?.text && shot.caption.style));
    stage.paint(shot, written && shot.wall ? titles.board(shot, stage.tickAt(shot, second)) : null);
    lens.open();
    for (let layer = 0; layer < count; layer++) {
      const now = Math.min(shot.seconds - 1e-4, second + ((layer + 0.5) / count) * open);
      // Steps over the lens in another order than through time, or things in motion would smear one way.
      stage.set(shot, now, { lens: onLens((layer * 7) % count, count), next });
      stage.game.repeats = layer % SHADOWS > 0;
      stage.draw(0);
      lens.expose(1 / count, ghost !== null ? stage.body(ghost) : behind ? stage.body(shot.about ?? -1) : null, stage.camera);
      await stage.game.sharpening;
    }
    stage.game.repeats = false;
    const words = titles.paint(written ? shot : { ...shot, caption: null, clock: null }, second, { stage, hero: stage.across(shot), blind: shot.seat === null ? 0 : stage.round.blind(shot.seat, stage.tick) * 0.92 });
    const last = this.ends && index === reel.shots.length - 1;
    const flash = shot.enter === "flash" ? Math.max(0, 1 - second / FLASH) ** 2 * 0.8 : 0;
    const fade = Math.min(shot.enter === "fade" ? second / FADE : 1, last ? (shot.seconds - second) / FADE : 1);
    lens.finish(words, { knock: written ? knock(shot, second) : 0, flash: written ? flash : 0, fade: written ? Math.max(0, Math.min(1, fade)) : 1, seed, gain: this.gain, ghost: ghost === null ? null : shape(stage, ghost) });
  }
}

const shotAt = (reel, second) => {
  const index = reel.shots.findIndex((shot) => second < shot.start + shot.seconds - 1e-6);
  return index < 0 ? reel.shots.length - 1 : index;
};

async function video(camera, rounds) {
  const { reel } = camera;
  const total = Math.round(reel.seconds * reel.fps);
  const poster = Math.floor(posterSecond(reel) * reel.fps);
  let [loaded, sending] = [-1, Promise.resolve()];
  for (let frame = 0; frame < total; frame++) {
    const now = frame / reel.fps;
    const index = shotAt(reel, now);
    const shot = reel.shots[index];
    if (index !== loaded) {
      await camera.load(shot, rounds.get(shot.round));
      loaded = index;
    }
    await camera.take(index, Math.max(0, now - shot.start), frame % 97);
    const pixels = await camera.lens.read();
    await sending;
    sending = send(`frame/${frame}`, pixels);
    if (frame === poster) await send("poster", await jpeg([await camera.lens.picture()], 1, reel.size));
  }
  await sending;
}

/** The kill that says most about the movie: the last one from outside, or simply the last. */
function posterSecond(reel) {
  const shots = reel.shots.filter(({ kills }) => kills.length);
  const shot = shots.findLast(({ seat, views }) => seat === null && views.length) ?? shots.at(-1) ?? reel.shots[0];
  return shot.start + (shot.kills.at(-1)?.[0] ?? shot.seconds / 2) + 0.02;
}

/** Stills of every shot, or of the shots asked for, on one sheet for whoever is directing. */
async function sheet(camera, rounds, only, each) {
  const { reel } = camera;
  const pictures = [];
  for (const [index, shot] of reel.shots.entries()) {
    if (only.length && !only.includes(index + 1)) continue;
    await camera.load(shot, rounds.get(shot.round));
    const kill = shot.kills.at(-1)?.[0];
    const late = kill === undefined ? shot.seconds * 0.8 : Math.min(shot.seconds - 0.05, kill + 0.05);
    const seconds = each > 2 ? Array.from({ length: each }, (_, place) => (shot.seconds * (place + 0.5)) / each) : each === 2 ? [shot.seconds * 0.25, late] : [late];
    for (const second of seconds) {
      await camera.take(index, second);
      pictures.push([await camera.lens.picture(), `${index + 1}   ${(shot.start + second).toFixed(1)} s`]);
    }
  }
  if (!pictures.length) throw new Error("There are no such shots.");
  const across = pictures.length <= 1 ? 1 : pictures.length <= 6 ? 2 : pictures.length <= 12 ? 3 : 4;
  const wide = { 1: 1280, 2: 960, 3: 720, 4: 640 }[across];
  await send("sheet", await jpeg(pictures.map(([picture]) => picture), across, [wide, Math.round((wide * reel.size[1]) / reel.size[0])], pictures.map(([, label]) => label)));
}

async function jpeg(pictures, across, [width, height], labels = []) {
  const canvas = new OffscreenCanvas(width * Math.min(across, pictures.length), height * Math.ceil(pictures.length / across));
  const draw = canvas.getContext("2d");
  pictures.forEach((picture, index) => {
    const [x, y] = [(index % across) * width, Math.floor(index / across) * height];
    draw.drawImage(picture, x, y, width, height);
    if (!labels[index]) return;
    draw.fillStyle = "rgba(0,0,0,0.7)";
    draw.fillRect(x, y, 128, 26);
    draw.fillStyle = "#fff";
    draw.font = "600 16px sans-serif";
    draw.fillText(labels[index], x + 8, y + 19);
  });
  return canvas.convertToBlob({ type: "image/jpeg", quality: 0.9 });
}
