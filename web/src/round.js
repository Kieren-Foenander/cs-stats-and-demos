// One round of a match as it stood at any tick.
import { BOMB, isGrenade, isMain, isPistol } from "./items.js";
import { api } from "./ui.js";
import { Ticks } from "./stage.js";

export const SECOND = 64;
/** How long a smoke lasts from popping to being gone. */
const SMOKE = 22.1 * SECOND;
const ROUND_SECONDS = 115;
const BOMB_SECONDS = 40;
/** The server refuses to send more player states than this at once. */
const LONGEST = 64 * 240;
const T = 2;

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
  return new Round(match, about, detail, new Ticks(buffer, match.players.length, detail.from));
}

export const loadMatch = (id) => api(`matches/${id}/replay`);

/** What a Stage needs to show people as they looked in a round. */
export async function loadLooks(id, number) {
  const [{ players }, { items, players: tracks }] = await Promise.all([loadMatch(id), api(`matches/${id}/replay/${number}`)]);
  return { looks: players.map(({ look }) => look), held: (player, tick) => items[valueAt(tracks[players[player].steamId]?.held, tick)] };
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

  /** Ticks since someone last fired, for the kick of the gun. */
  fired(seat, tick) {
    return tick - (this.shots.get(seat)?.findLast(([at]) => at <= tick)?.[0] ?? -Infinity);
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
