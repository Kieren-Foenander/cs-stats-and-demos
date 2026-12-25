// One round of a match as it stood at any tick.
import { BOMB, isGrenade, isMain, isPistol } from "./items.js";
import { api } from "./ui.js";
import { LEAVES } from "./cs2/people.js";
import { unpack } from "./cs2/ragdoll.js";
import { Ticks } from "./stage.js";

export const SECOND = 64;
/** How long a smoke lasts from popping to being gone. */
const SMOKE = 22.1 * SECOND;
/** How long to stay with someone who died before moving on, in ticks. */
const LINGER = 2.5 * SECOND;
const ROUND_SECONDS = 115;
const BOMB_SECONDS = 40;
/** The server refuses to send more player states than this at once. */
const LONGEST = 64 * 240;
const T = 2;
/** A pin takes this many ticks to pull; slower throws than this, in units a second, go under the arm. */
const PIN = 0.6 * SECOND;
const UNDERHAND = 520;

/** The last value of a `[[tick, value], …]` list set by `tick`. */
export function valueAt(track, tick) {
  let [low, high] = [0, track?.length ?? 0];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (track[middle][0] <= tick) low = middle + 1;
    else high = middle;
  }
  return low ? track[low - 1][1] : undefined;
}

/** Demos say where something is while it moves; in between it glides. */
function between(track, tick) {
  const next = track.findIndex(([at]) => at > tick);
  const last = track.at(next < 0 ? -1 : next - 1);
  if (next === 0) return null;
  if (next < 0 || track[next][0] - last[0] > 2) return last[1];
  const share = (tick - last[0]) / (track[next][0] - last[0]);
  return last[1].map((value, axis) => {
    const apart = track[next][1][axis] - value;
    return value + (axis < 3 ? apart : ((apart + 540) % 360) - 180) * share;
  });
}

/** The game's own numbers for how a kick dies down, and how much of it the view shows. */
const KICK = { halving: 8, steady: 18, slowing: 4.5 };
const VIEW_KICK = 2 * 0.45;
/** The kick `[down, left]` at a tick, from the last one the Demo has. */
function settle(track, tick) {
  let [low, high] = [0, track?.length ?? 0];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (track[middle][0] <= tick) low = middle + 1;
    else high = middle;
  }
  if (!low) return [0, 0];
  const [since, [down, left, , downward, leftward]] = track[low - 1];
  const kick = [down, left];
  const speed = [downward, leftward];
  // One more step than ticks passed, which is what later kicks agree with.
  const steps = Math.min(tick - since + 1, 192);
  if (steps === 192) return [0, 0];
  for (let step = 0; step < steps; step++) {
    const faded = kick.map((value) => value * Math.exp(-KICK.halving / SECOND));
    const size = Math.hypot(...faded);
    const kept = Math.max(0, 1 - KICK.steady / SECOND / (size || 1));
    for (const axis of [0, 1]) {
      const slower = speed[axis] * Math.exp(-KICK.slowing / SECOND);
      kick[axis] = faded[axis] * kept + ((speed[axis] + slower) / 2) / SECOND;
      speed[axis] = slower;
    }
  }
  return kick;
}

export async function loadRound(id, match, number) {
  const about = match.rounds[number - 1];
  if (!about) throw new Error(`this match has no round ${number}`);
  const detail = await fetch(`/api/matches/${id}/replay/${number}`).then(async (reply) => {
    const body = await reply.json();
    if (!reply.ok) throw new Error(body.error);
    return body;
  });
  const pieces = [];
  for (let from = detail.from; from <= detail.to; from += LONGEST) pieces.push([from, Math.min(detail.to, from + LONGEST - 1)]);
  const parts = await Promise.all(pieces.map(async ([from, to]) => {
    const reply = await fetch(`/api/matches/${id}/ticks?from=${from}&to=${to}`);
    if (!reply.ok) throw new Error((await reply.json()).error);
    return reply.arrayBuffer();
  }));
  const buffer = parts.length === 1 ? parts[0] : await new Blob(parts).arrayBuffer();
  const round = new Round(match, about, detail, new Ticks(buffer, match.players.length, detail.from));
  // For what is asked of the server later on.
  round.id = id;
  return round;
}

export const loadMatch = (id) => api(`matches/${id}/replay`);

/** When what `valueAt` gives began. */
export function sinceWhen(track, tick) {
  return track?.findLast(([at]) => at <= tick)?.[0] ?? -Infinity;
}

/** What a Stage needs to show people as they looked in a round. */
export async function loadLooks(id, number) {
  const [{ players }, detail] = await Promise.all([loadMatch(id), api(`matches/${id}/replay/${number}`)]);
  const { items, players: tracks } = detail;
  return {
    looks: players.map(({ look }) => look), held: (player, tick) => items[valueAt(tracks[players[player].steamId]?.held, tick)],
    falls: (player) => fallOf(detail, players[player].steamId),
  };
}

/** What pushed someone who died in a round and where, and what they can land on. */
export function fallOf({ falls, hits }, steamId) {
  const [tick, , push, around, ground] = falls?.find(([, victim]) => victim === steamId) ?? [];
  if (tick === undefined) return null;
  const at = hits.findLast(([when, , victim]) => victim === steamId && when <= tick && when > tick - 3)?.[3];
  return { hit: push && { at, push }, ground: ground && unpack(ground, around) };
}

export class Round {
  constructor(match, about, detail, ticks) {
    Object.assign(this, { match, about, detail, ticks, number: about.number });
    // Now and then the end of a smoke is not in the Demo.
    for (const grenade of detail.grenades) if (grenade.kind === "smoke" && grenade.popped) grenade.ended = Math.min(grenade.ended, grenade.popped + SMOKE);
    this.seats = new Map(match.players.map(({ steamId }, seat) => [steamId, seat]));
    /** The buying is over before most people want to start watching. */
    this.from = Math.max(detail.from, about.live - 6 * SECOND);
    this.to = Math.min(detail.to, about.officialEnd);
    this.items = new Map(Object.entries(detail.items).map(([index, item]) => [Number(index), item]));
    this.deaths = new Map(about.kills.map((kill) => [this.seats.get(kill.victim), kill]));
    this.sides = match.players.map((_, seat) => {
      const told = about.players.find(({ steamId }) => steamId === match.players[seat].steamId)?.side;
      return told === "T" ? T : told === "CT" ? 3 : (ticks.row(seat, about.live)?.side ?? 0);
    });
    this.shots = new Map();
    for (const [tick, steamId, weapon] of detail.fired) {
      const seat = this.seats.get(steamId);
      if (!this.shots.has(seat)) this.shots.set(seat, []);
      this.shots.get(seat).push([tick, weapon]);
    }
  }

  /** The throws, plants and defuses of the round, by seat: `[from, to, kind]`. */
  chores() {
    const chores = this.match.players.map(() => []);
    for (const { thrower, thrown, velocity } of this.detail.grenades) {
      const start = thrown - LEAVES;
      const kind = Math.hypot(...velocity) < UNDERHAND ? "toss" : "throw";
      chores[this.seats.get(thrower)]?.push([start - PIN, start, "pullpin"], [start, start + 2 * SECOND, kind]);
    }
    const { bomb } = this.about;
    bomb.forEach(({ moment, player, tick }, index) => {
      const kind = { plantStarted: "plant", defuseStarted: "defuse" }[moment];
      const seat = this.seats.get(player);
      if (!kind || seat === undefined) return;
      const over = bomb.slice(index + 1).find((other) => other.player === player || other.moment === "exploded")?.tick ?? Infinity;
      // Letting go early is not in the Demo, but walking away is.
      const [x, y] = this.ticks.row(seat, tick)?.origin ?? [];
      let end = tick;
      for (const last = Math.min(over, tick + (kind === "plant" ? 3.3 : 10) * SECOND); end < last; end++) {
        const at = this.ticks.row(seat, end)?.origin;
        if (!at || Math.hypot(at[0] - x, at[1] - y) > 6) break;
      }
      chores[seat].push([tick, end, kind]);
    });
    return chores;
  }

  /** What someone is busy with at a tick, and for how long. */
  doing(seat, tick) {
    this.busy ??= this.chores();
    const since = this.kicked(seat, tick);
    const chore = this.busy[seat].findLast(([from, to]) => tick >= from && tick < to);
    if (chore) return { kind: chore[2], age: tick - chore[0], since };
    const reloads = this.items.get(this.track(seat, "held", tick))?.reloading;
    const start = reloads?.findLast(([at]) => at <= tick);
    return start?.[1] ? { kind: "reload", age: tick - start[0], since } : { kind: null, age: 0, since };
  }

  /** Smokes, and what blows holes in them. */
  smokes() {
    const { grenades, shots } = this.detail;
    const place = (at, way, distance) => at.map((value, axis) => value + way[axis] * (distance ?? 4000));
    return {
      smokes: grenades.filter(({ kind, popped, cloud }) => kind === "smoke" && popped && cloud).map(({ thrower, ...smoke }) => ({ ...smoke, side: this.sides[this.seats.get(thrower)] || 3 })),
      blasts: grenades.filter(({ kind, popped }) => kind === "he" && popped).map(({ position, popped }) => ({ at: position, tick: popped })),
      bullets: shots.map(([tick, , origin, way, distance]) => ({ from: origin, to: place(origin, way, distance), tick })),
    };
  }

  steamId(seat) {
    return this.match.players[seat].steamId;
  }

  /** What a player has at a tick, or null while they are not playing. */
  player(seat, tick) {
    const track = this.detail.players[this.steamId(seat)];
    const state = this.ticks.row(seat, Math.floor(tick));
    if (!track || !this.sides[seat]) return null;
    const alive = state?.health > 0 && !this.dead(seat, tick);
    const carried = (valueAt(track.carried, tick) ?? []).map((index) => this.items.get(index)).filter(Boolean);
    return {
      alive, health: alive ? state.health : 0, side: this.sides[seat],
      armor: valueAt(track.armor, tick) ?? 0, helmet: valueAt(track.helmet, tick) ?? false, kit: valueAt(track.kit, tick) ?? false, money: valueAt(track.money, tick) ?? 0,
      equipment: valueAt(track.equipment, tick) ?? 0, place: valueAt(track.place, tick) ?? "", held: this.items.get(valueAt(track.held, tick)) ?? null,
      gun: carried.find(isMain) ?? carried.find(isPistol) ?? null, grenades: carried.filter(isGrenade), bomb: carried.some(({ definition }) => definition === BOMB),
    };
  }

  dead(seat, tick) {
    const death = this.deaths.get(seat);
    return Boolean(death) && tick >= death.tick;
  }

  /** Who to watch when `chosen` is wanted: them, or once they are dead whoever got them. */
  watched(chosen, tick) {
    let seat = chosen;
    for (let hop = 0; hop < 10; hop++) {
      const death = this.deaths.get(seat);
      if (!death || tick < death.tick + LINGER) return seat;
      const killer = this.seats.get(death.attacker);
      if (killer === undefined || killer === seat) break;
      seat = killer;
    }
    const alive = this.sides.findIndex((side, seat) => side && !this.dead(seat, tick) && this.ticks.row(seat, Math.floor(tick))?.health > 0);
    return alive < 0 ? chosen : alive;
  }

  /** Ticks since someone last fired. */
  fired(seat, tick) {
    return tick - (this.shots.get(seat)?.findLast(([at]) => at <= tick)?.[0] ?? -Infinity);
  }

  /** The same for the kick of the gun in their hands: one taken out after the shot did not fire it. */
  kicked(seat, tick) {
    const fired = this.fired(seat, tick);
    return tick - fired > sinceWhen(this.detail.players[this.steamId(seat)]?.held, tick) ? fired : Infinity;
  }

  track(seat, name, tick) {
    return valueAt(this.detail.players[this.steamId(seat)]?.[name], tick);
  }

  /** How blind someone is, 1 being all white. */
  blind(seat, tick) {
    const id = this.steamId(seat);
    let most = 0;
    for (const { tick: from, victim, seconds } of this.detail.blinds) {
      if (victim !== id || from > tick) continue;
      const left = seconds - (tick - from) / SECOND;
      // Fully white at first, then fading over what is left.
      if (left > 0) most = Math.max(most, Math.min(1, left / Math.max(0.6, Math.min(seconds * 0.6, 2.2))));
    }
    return most;
  }

  /** The share of the way back that a camera behind someone has room for. */
  room(seat, tick) {
    const samples = this.detail.behind?.[this.steamId(seat)];
    if (!samples) return 1;
    const at = (Math.min(tick, (this.deaths.get(seat)?.tick ?? Infinity) - 1) - this.detail.from) / 8;
    // The tightest of the moments around now, so it is never late.
    return Math.min(...[-1, 0, 1, 2].map((step) => samples[Math.max(0, Math.min(samples.length - 1, Math.floor(at) + step))])) / 100;
  }

  /** Guns and the bomb, for the moments nobody carries them. */
  loose() {
    const items = [...this.items.values()].filter(({ lying }) => lying.length).map((item) => ({
      name: item.name, item, from: Math.max(item.from, this.detail.from), to: item.to,
      at: (tick) => (valueAt(item.holder, tick) ? null : between(item.lying, tick)),
    }));
    const planted = this.detail.bombs.map(({ at, angles, from, to }) => ({ name: "C4 Explosive", from, to: to ?? Infinity, at: () => [...at, ...angles] }));
    return [...items, ...planted];
  }

  /** How far the kick of the gun has turned the view: down and left, in degrees. */
  punch(seat, tick) {
    const track = this.detail.players[this.steamId(seat)]?.punch;
    const [low, high] = [settle(track, Math.floor(tick)), settle(track, Math.floor(tick) + 1)];
    return low.map((value, axis) => (value + (high[axis] - value) * (tick % 1)) * VIEW_KICK);
  }

  /** What the clock on top shows: seconds left and what they count down to. */
  clock(tick) {
    const { live, end, plant } = this.about;
    if (tick < live) return { left: (live - tick) / SECOND, phase: "freeze" };
    if (tick >= end) return { left: 0, phase: "over" };
    if (plant && tick >= plant.tick) return { left: Math.max(0, BOMB_SECONDS - (tick - plant.tick) / SECOND), phase: "bomb" };
    return { left: Math.max(0, ROUND_SECONDS - (tick - live) / SECOND), phase: "live" };
  }

  /** Where the bomb is when nobody carries it: `{at, planted}` or null. */
  bomb(tick) {
    const planted = this.detail.bombs.find(({ from, to }) => tick >= from && tick <= (to ?? Infinity));
    if (planted) return { at: planted.at, angles: planted.angles, planted: true, from: planted.from };
    for (const item of this.items.values()) {
      if (item.definition !== BOMB || tick < item.from || tick > item.to) continue;
      if (valueAt(item.holder, tick)) return null;
      const lying = valueAt(item.lying, tick);
      if (lying) return { at: lying.slice(0, 3), angles: lying.slice(3), planted: false };
    }
    return null;
  }
}

/** Rounds won by each side's team before `number`, as [T, CT] of that round. */
export function scoreBefore(match, number) {
  const sideOf = (round, steamId) => round.players.find((player) => player.steamId === steamId)?.side;
  const now = match.rounds[number - 1];
  const score = { T: 0, CT: 0 };
  for (const round of match.rounds.slice(0, number - 1)) {
    // Teams swap sides, so follow someone from the winning side to today's.
    const winner = round.players.find((player) => player.side === round.winner && sideOf(now, player.steamId));
    if (winner) score[sideOf(now, winner.steamId)]++;
  }
  return score;
}

/** Kills, deaths and assists of a player up to a tick. */
export function tally(match, steamId, tick) {
  const count = { kills: 0, deaths: 0, assists: 0 };
  for (const round of match.rounds) {
    if (round.start > tick) break;
    for (const kill of round.kills) {
      if (kill.tick > tick) break;
      if (kill.attacker === steamId && kill.attackerSide !== kill.victimSide) count.kills++;
      if (kill.victim === steamId) count.deaths++;
      if (kill.assister === steamId) count.assists++;
    }
  }
  return count;
}
