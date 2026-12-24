// Every sound a round makes and when, from the Demo alone. What the server had
// everyone play is in there: steps, bounces, hits, explosions. Shots, reloads and
// the bomb each game works out for itself, so that is done here too.
import { ITEMS } from "../../items.js";
import { SECOND, valueAt } from "../../round.js";
import { OPEN, crowdOf, curveAt, heardFrom } from "./curves.js";
import { ONLOOKER, SHOTS, WORKED_OUT, ZOOM_OUT, nameOf } from "./names.js";

const HEAD = 64;
/** Animations are called after models, which some guns do not share a name with. */
const MODELS = {
  m4a1: "m4a4", glock: "glock18", incgrenade: "incendiary", knife: "knife_ct", bayonet: "knife_bayonet", knife_m9_bayonet: "knife_m9", knife_survival_bowie: "knife_bowie",
  knife_gypsy_jackknife: "knife_navaja", knife_widowmaker: "knife_talon",
};
/** Loaded one shell at a time. */
const SHELLS = new Set(["xm1014", "nova", "sawedoff"]);
const SUBSONIC = new Set(["m4a1_silencer", "usp_silencer", "mp5sd", "ump45"]);
/** The damage a stab does at least, by how it went in. */
const STABS = [[100, "heavy_backstab"], [76, "light_backstab"], [50, "heavy_hit1"], [0, "light_hit1"]];
/** The share of a magazine from which on shots sound hollow. */
const HOLLOW = 0.2;
/** Seconds of blindness from which on ears ring, for as long as the names say. */
const RINGS = [3, 1.6, 0.5];
/** Steps where a Demo has none: seconds between them, and the slowest speed that is heard. */
const STRIDE = 0.41, SLOWEST = 136;

const isKnife = (name) => /knife|bayonet/.test(name);
const near = (a, b, reach) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < reach;

/**
 * Every sound of a round, sorted by tick: `{ tick, event, at, seat }` and, where
 * it matters, `by` (the seat that did the damage), `until` (the tick it stops),
 * `path` (what it flies along), `line` (a bullet, heard where it passes an ear),
 * `own` (only `seat` hears it) and `ui` (it comes from nowhere). `at` may be null
 * for what a player makes: those are heard from where they are.
 * `book` has what the game's files say about animations and surfaces.
 */
export function listSounds(round, { clips = {}, surfaces = {} } = {}) {
  const seat = (steamId) => round.seats.get(steamId) ?? null;
  const from = (who, tick) => (who === null ? null : (round.ticks.row(who, Math.floor(tick))?.origin ?? null));
  const sounds = [], add = (tick, event, who, more = {}) => sounds.push({ tick, event, at: from(who, tick), seat: who, ...more });
  const played = playedSounds(round, seat);
  sounds.push(...(played.length ? played : steps(round)));
  shots(round, { seat, add, surfaces });
  const act = (who, name, move, tick, until = Infinity, skip = null) => {
    for (const [after, event] of clips[MODELS[name] ?? name]?.[move] ?? []) {
      const when = tick + after * SECOND;
      if (when < until && !skip?.test(event)) add(when, event, who, /loop$/i.test(event) ? { until } : {});
    }
  };
  for (let who = 0; who < round.match.players.length; who++) if (round.sides[who]) handle(round, who, act, add);
  reload(round, { seat, act, add, clips });
  bomb(round, sounds);
  for (const { tick, victim, seconds } of round.detail.blinds) {
    const loud = RINGS.findIndex((least) => seconds >= least);
    if (loud >= 0) add(tick, WORKED_OUT.ring[loud], seat(victim), { own: true });
  }
  return sounds.sort((a, b) => a.tick - b.tick);
}

/** What the Demo says was played, with what else is known about it. */
function playedSounds({ detail, seats }, seat) {
  const seen = new Set();
  return (detail.sounds ?? []).flatMap(([tick, hash, steamId, at]) => {
    const event = nameOf(hash), key = `${tick} ${hash} ${steamId} ${at}`;
    // Some are sent twice, to one team and the other.
    if (!event || seen.has(key)) return [];
    seen.add(key);
    const sound = { tick, event, at, seat: seats.get(steamId) ?? null };
    if (event.endsWith(ONLOOKER)) {
      const hurt = detail.damages.find((damage) => damage.victim === steamId && Math.abs(damage.tick - tick) < 2);
      if (hurt) Object.assign(sound, { by: seat(hurt.attacker), weapon: hurt.weapon });
    } else if (event === "Inferno.Loop") {
      sound.until = detail.fires.find(({ from }) => Math.abs(from - tick) < 4)?.to ?? tick + 7 * SECOND;
    } else if (event.endsWith("Throw.Loop") && at) {
      const thrown = detail.grenades.filter((grenade) => Math.abs(grenade.thrown - tick) < 4 && near(grenade.origin, at, 200))[0];
      Object.assign(sound, { until: thrown?.popped ?? tick + 2 * SECOND, path: thrown?.path });
    }
    return [sound];
  });
}

/** Steps worked out from how people move, for Demos without their sounds. */
function steps({ ticks, sides, detail }) {
  return sides.flatMap((side, seat) => {
    const found = [];
    let next = detail.from, last = null;
    for (let tick = detail.from; side && tick <= detail.to; tick++) {
      const state = ticks.row(seat, tick);
      const speed = last && state?.health > 0 ? Math.hypot(state.origin[0] - last[0], state.origin[1] - last[1]) * SECOND : 0;
      const climbs = last && state && Math.abs(state.origin[2] - last[2]) > 3;
      last = state?.origin;
      if (tick < next || speed < SLOWEST || speed > 400 || climbs || state.duck > 0.5) continue;
      found.push({ tick, event: `${side === 2 ? "T" : "CT"}_Concrete.StepLeft`, at: state.origin, seat });
      next = tick + STRIDE * SECOND * Math.max(1, 220 / speed);
    }
    return found;
  });
}

/** Shots, where they hit a wall, and past whom they flew. */
function shots(round, { seat, add, surfaces }) {
  const { detail, items } = round, quiet = new Map();
  for (const [tick, steamId, weapon] of detail.fired) {
    const name = weapon.replace("weapon_", ""), who = seat(steamId);
    if (!SHOTS[name]) continue;
    const item = items.get(round.track(who, "held", tick)), left = valueAt(item?.clip, tick);
    const silenced = SHOTS[name].length > 1 && valueAt(item?.silenced, tick) !== false;
    quiet.set(`${tick} ${steamId}`, silenced || SUBSONIC.has(name));
    add(tick, SHOTS[name][silenced ? 1 : 0], who);
    const full = item && Math.max(...item.clip.map(([, count]) => count));
    if (full >= 10 && left <= full * HOLLOW) add(tick, WORKED_OUT.nearlyEmpty, who);
    if (left === 0 && round.shots.get(who)?.some(([before]) => before < tick && before > tick - 12)) add(tick + 7, WORKED_OUT.empty, who);
  }
  for (const [tick, steamId, eye, way, distance, normal, surface] of detail.shots) {
    const at = (length) => eye.map((value, axis) => value + way[axis] * length);
    if (normal) add(tick, surfaces[surface?.toLowerCase()] ?? surfaces.default ?? "Concrete.BulletImpact", null, { at: at(distance) });
    const slow = quiet.get(`${tick} ${steamId}`);
    if (slow !== undefined) add(tick, slow ? WORKED_OUT.subsonic : WORKED_OUT.supersonic, seat(steamId), { at: null, line: { eye, way, length: distance ?? 8192 } });
  }
}

/** What a player does with what they hold, other than shooting and reloading it. */
function handle(round, who, act, add) {
  const { detail } = round, tracks = detail.players[round.steamId(who)], death = round.deaths.get(who)?.tick ?? Infinity;
  const nameAt = (tick) => ITEMS[round.items.get(valueAt(tracks?.held, tick))?.definition];
  tracks?.held.forEach(([tick, index], turn) => {
    const item = round.items.get(index);
    if (turn && item && tick < death) act(who, ITEMS[item.definition], "draw", tick, Math.min(death, tracks.held[turn + 1]?.[0] ?? Infinity));
  });
  tracks?.zoom.forEach(([tick, zoom], turn) => {
    const before = tracks.zoom[turn - 1]?.[1], event = ZOOM_OUT[nameAt(tick)];
    if (event && before && before < 90 && (!zoom || zoom >= 90) && tick < death) add(tick, event, who);
  });
  for (const [tick, over, kind] of round.busy?.[who] ?? (round.busy = round.chores())[who]) {
    const until = Math.min(over, death), held = nameAt(tick);
    // The first touch of the bomb is in the Demo.
    if (kind === "plant") act(who, "c4", "plant", tick, until, /initiate/);
    else if (kind === "pullpin") act(who, held, "pullpin", tick, until);
    else if (kind !== "defuse") act(who, held, kind === "toss" ? "throw_underhand" : "throw_overhand", tick, death);
  }
  for (const [tick, weapon] of round.shots.get(who) ?? []) {
    const name = weapon.replace("weapon_", "");
    if (!isKnife(name)) continue;
    const hit = detail.damages.find((damage) => damage.attacker === round.steamId(who) && isKnife(damage.weapon) && damage.tick >= tick && damage.tick < tick + 4);
    act(who, name, hit ? STABS.find(([least]) => hit.damage >= least)[1] : "light_miss1", tick, death);
  }
}

function reload(round, { seat, act, add, clips }) {
  for (const item of round.items.values()) {
    const name = ITEMS[item.definition], moves = clips[MODELS[name] ?? name];
    if (!moves?.reload) continue;
    item.reloading.forEach(([tick, busy], turn) => {
      const who = seat(valueAt(item.holder, tick));
      if (!busy || who === null) return;
      const away = round.detail.players[round.steamId(who)].held.find(([at]) => at > tick)?.[0] ?? Infinity;
      const until = Math.min(away, round.deaths.get(who)?.tick ?? Infinity);
      if (!SHELLS.has(name)) return act(who, name, valueAt(item.clip, tick) === 0 && moves.reload_empty ? "reload_empty" : "reload", tick, until);
      // The Demo has when each shell was in, which is a moment after it went in.
      const over = Math.min(until, item.reloading[turn + 1]?.[0] ?? Infinity), find = (word) => moves.reload.find(([, event]) => word.test(event));
      const [insert, ready, pump] = [find(/insertshell/i), find(/addammo/i), find(/pump/i)];
      const lead = insert && ready ? (ready[0] - insert[0]) * SECOND : 0;
      item.clip.forEach(([at, count], index) => {
        if (at > tick && at <= over && count > item.clip[index - 1]?.[1] && insert) add(at - lead, insert[1], who);
      });
      if (pump && over < until) add(over, pump[1], who);
    });
  }
}

/** The bomb's beeps, faster the less time is left, what it ends with, and what is announced. */
function bomb({ detail, about, seats, ticks }, sounds) {
  const announce = (tick, event) => tick && sounds.push({ tick, event, at: null, seat: null, ui: true });
  const moment = (name) => about.bomb.find((event) => event.moment === name)?.tick;
  const bomb = detail.bombs.at(-1), exploded = moment("exploded"), defused = moment("defused");
  if (bomb) {
    const { at, from } = bomb, all = bomb.seconds * SECOND, blow = from + all;
    const add = (tick, event) => sounds.push({ tick, event, at, seat: null });
    // Has to agree with its lamp in effects.js.
    for (let tick = from + SECOND; tick < Math.min(exploded ?? defused ?? Infinity, bomb.to ?? Infinity, blow - SECOND); tick += SECOND * Math.max(0.15, 0.1 + 0.9 * (1 - (tick - from) / all))) {
      add(tick, blow - tick < 10 * SECOND ? WORKED_OUT.hurry : WORKED_OUT.beep);
    }
    if (exploded) {
      add(exploded - SECOND, WORKED_OUT.warning);
      add(exploded - SECOND, WORKED_OUT.trip);
      add(exploded, WORKED_OUT.explode);
      add(exploded, WORKED_OUT.near);
    }
  }
  // Not every Demo has the sound of it changing hands.
  for (const { moment: what, player, tick } of about.bomb) {
    if (what !== "pickedUp" || tick <= about.live || sounds.some(({ event, tick: when }) => event === WORKED_OUT.taken && Math.abs(when - tick) < 8)) continue;
    const who = seats.get(player) ?? null;
    if (who !== null) sounds.push({ tick, event: WORKED_OUT.taken, at: ticks.row(who, tick)?.origin ?? null, seat: who });
  }
  announce(about.plant?.tick, WORKED_OUT.planted);
  if (defused) announce(defused, WORKED_OUT.defused);
  if (about.end && about.winner) announce(about.end + (defused ? 2 * SECOND : 0), WORKED_OUT[about.winner]);
}

/** Where a sound is at a tick, for an ear. */
export function whereIs(sound, { ticks }, { stays, offset = [0, 0, 0] }, tick, ear) {
  if (sound.line) {
    const { eye, way, length } = sound.line;
    const along = Math.max(0, Math.min(length, way.reduce((sum, value, axis) => sum + value * (ear[axis] - eye[axis]), 0)));
    return eye.map((value, axis) => value + way[axis] * along);
  }
  let at = sound.at;
  if (sound.path?.length) {
    const next = sound.path.findIndex(([when]) => when > tick);
    at = (sound.path[next < 0 ? sound.path.length - 1 : Math.max(0, next - 1)] ?? [0, ...at]).slice(1);
  } else if (sound.seat !== null && !stays) {
    const state = ticks.at(sound.seat, tick);
    if (state?.health > 0) at = state.origin;
  }
  return at ? at.map((value, axis) => value + offset[axis]) : [ear[0], ear[1], ear[2] - (HEAD - offset[2])];
}

/**
 * How a sound that is playing gets to an ear: `sound` is from `listSounds`,
 * `event` and `volume` are one of its parts, `age` how many seconds of it have
 * passed, `blocked` what walls keep from it, 0 to 1, and `speed` how fast time goes.
 */
export function hearing({ sound, event, volume }, { round, tick, ear, speed, age, blocked = 0 }) {
  const level = volume * crowdOf(speed) * (event.time ? curveAt(event.time, age) : 1);
  if (sound.ui) return { gain: level, wide: 1, cutoff: OPEN, from: [0, 0, -1], distance: 0 };
  const at = whereIs(sound, round, event, tick, ear.at), heard = heardFrom(event, at, ear, blocked);
  return { ...heard, gain: heard.gain * level, at };
}
