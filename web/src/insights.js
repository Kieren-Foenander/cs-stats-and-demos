// What every match says about the player, gathered from `/api/insights`: the
// loading, and the counting behind the coach pages. Nothing here draws.
import { api } from "./ui.js";

export const SECOND = 64;
/** Teammates closer than this can still trade, see TRADE_REACH in fights.rs. */
export const TRADE_REACH = 800;
/** Fewer cases than this say little, and the pages say so. */
export const FEW = 20;

let kept = null;

/** Every match that is ready, first played first. Asked again once more are. */
export async function loadInsights() {
  const progress = await (await fetch("/api/insights/progress")).json();
  if (kept?.progress.ready !== progress.ready) {
    const [body, { matches }] = await Promise.all([fetch("/api/insights").then((reply) => reply.json()), api("matches")]);
    kept = { progress: body.progress, odds: body.odds, matches: arrange(body, matches) };
  }
  kept.progress = progress;
  return kept;
}

/** Kills after a round has ended change nothing, so nothing is learned from them. */
const counts = (kill) => kill.before != null;

/** Ties fights, rounds and matches together, so each knows where it belongs. */
export function arrange({ matches, order }, reports) {
  const about = new Map(reports.map((report) => [report.id, report]));
  return order.filter((id) => matches[id]).map((id, index) => {
    const match = { ...matches[id], id, index, report: about.get(id) };
    match.steamId = match.players[match.owner].steamId;
    match.rounds = match.rounds.map((round) => ({ ...round, match }));
    const rounds = new Map(match.rounds.map((round) => [round.number, round]));
    match.fights = match.fights.filter((fight) => counts(fight) && rounds.has(fight.round)).map((fight) => arrangeFight(fight, match, rounds.get(fight.round)));
    match.mates = match.mates.map((death) => ({ ...death, match, round: rounds.get(death.round) }));
    match.throws = match.throws.map((thrown) => ({ ...thrown, match, round: rounds.get(thrown.round) }));
    return match;
  });
}

/** One match in full, with rounds and fights like the ones above. */
export function arrangeMatch(insights, report) {
  const match = { ...insights, id: report.id, report };
  match.steamId = match.players[match.owner].steamId;
  match.rounds = match.rounds.map((round) => ({
    ...round, match,
    // Rounds before the player joined have no side to win or lose with.
    won: round.side === "Unknown" ? null : round.winner === round.side,
    ours: round.side === "T" ? round.t : round.ct,
    theirs: round.side === "T" ? round.ct : round.t,
    me: round.players.find(({ seat }) => seat === match.owner),
  }));
  const rounds = new Map(match.rounds.map((round) => [round.number, round]));
  match.kills = match.kills.map((kill) => ({ ...kill, round: rounds.get(kill.round), match }));
  match.fights = match.kills.filter((kill) => counts(kill) && [kill.killer?.seat, kill.victim.seat].includes(match.owner)).map((kill) => arrangeFight(kill, match, kill.round));
  return match;
}

export function arrangeFight(fight, match, round) {
  const won = fight.killer?.seat === match.owner;
  const [me, foe] = won ? [fight.killer, fight.victim] : [fight.victim, fight.killer];
  const moved = fight.before - fight.after;
  // A death costs what it took from the round, less what a trade gave back.
  return { ...fight, match, round, won, me, foe, moved: won ? moved : -moved, cost: won ? 0 : moved - (fight.back ?? 0) };
}

/** Everything the pages count, after the filters. */
export function pick(matches, { map = null, side = null, last = null } = {}) {
  const chosen = matches.filter((match) => !map || match.map === map).slice(last ? -last : 0);
  const mine = (item) => !side || item.round?.side === side;
  const rounds = chosen.flatMap((match) => match.rounds.filter((round) => !side || round.side === side));
  const all = chosen.flatMap((match) => match.fights.filter(mine));
  return {
    matches: chosen,
    rounds,
    /** Against an enemy, won or lost. */
    fights: all.filter((fight) => fight.foe),
    deaths: all.filter((fight) => !fight.won),
    kills: all.filter((fight) => fight.won),
    mates: chosen.flatMap((match) => match.mates.filter(mine)),
    throws: chosen.flatMap((match) => match.throws.filter(mine)),
    others: chosen.map((match) => match.others),
    /** Others' numbers are per match, so they cannot be split by side. */
    side,
  };
}

export const sum = (items, value) => items.reduce((total, item) => total + value(item), 0);
export const mean = (items, value) => (items.length ? sum(items, value) / items.length : 0);
export const rate = (items, test) => (items.length ? items.filter(test).length / items.length : 0);
export const has = (sign) => (fight) => fight.me.signs.includes(sign);

/** Groups items by a key, biggest group first. */
export function group(items, key) {
  const groups = new Map();
  for (const item of items) {
    const name = key(item);
    if (name == null) continue;
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(item);
  }
  return [...groups].map(([name, members]) => ({ name, items: members })).sort((a, b) => b.items.length - a.items.length);
}

/** How far apart winning and losing a fight leave the round, on average. */
export function swing(fights) {
  return mean(fights.filter((fight) => fight.won), (fight) => fight.moved) + mean(fights.filter((fight) => !fight.won), (fight) => fight.cost);
}

/** Things a player can change. The rest of the signs only describe a fight. */
const HABITS = ["flashed", "handsFull", "unseen", "secondTry", "hurt", "outgunned", "outnumbered", "walkedIn", "moving", "crosshairOff"];
/** Fights in which a habit could have shown up, where that is not all of them. */
const POSSIBLE = { moving: (fight) => fight.me.steadyGun && fight.me.shots > 0 && fight.distance >= 700 };

/**
 * What a habit costs: fights with it are compared to the player's own fights
 * without it. Winning as often as usual would have won `lost` more of them,
 * and each is worth a `swing` of a round.
 */
export function habit(sign, { fights, others, side }) {
  const possible = POSSIBLE[sign] ? fights.filter(POSSIBLE[sign]) : fights;
  const items = possible.filter(has(sign));
  const without = possible.filter((fight) => !has(sign)(fight));
  const usual = rate(without, (fight) => fight.won);
  const wins = items.filter((fight) => fight.won).length;
  const lost = items.length * usual - wins;
  const theirs = sum(others, (other) => other.fights);
  return {
    sign, items, possible,
    wins,
    winRate: items.length ? wins / items.length : 0,
    usual,
    rounds: lost * swing(fights),
    share: fights.length ? items.length / fights.length : 0,
    others: side || !theirs ? null : sum(others, (other) => other.signs[sign]?.[0] ?? 0) / theirs,
  };
}

/** Dying out of a teammate's reach, priced by the trades it rules out. */
export function alone({ deaths, others }) {
  const possible = deaths.filter((death) => death.foe && death.me.mates > 0);
  const near = possible.filter((death) => death.me.nearestMate < TRADE_REACH);
  const items = possible.filter((death) => death.me.nearestMate >= TRADE_REACH);
  const traded = (deaths) => rate(deaths, (death) => death.traded);
  const back = mean(possible.filter((death) => death.traded), (death) => death.back);
  return {
    sign: "alone", items, possible, others: null,
    near: traded(near), far: traded(items),
    share: possible.length ? items.length / possible.length : 0,
    rounds: items.length * Math.max(0, traded(near) - traded(items)) * back,
  };
}

/** Everything worth working on, the costliest first. */
export function priorities(picked) {
  return [...HABITS.map((sign) => habit(sign, picked)), alone(picked)]
    .filter(({ items, rounds }) => items.length >= FEW && rounds > 0)
    .sort((a, b) => b.rounds - a.rounds);
}

/**
 * How often something happened in the newest matches against the ones before.
 * `measure` returns [times, out of]. `change` is 0 while the gap is no bigger
 * than chance alone gives one time in ten.
 */
export function recent(matches, measure, newest = 10) {
  if (matches.length < newest + 5) return null;
  const [[a, before], [b, now]] = [measure(matches.slice(0, -newest)), measure(matches.slice(-newest))];
  if (before < 30 || now < 30) return null;
  const both = (a + b) / (before + now);
  const gap = b / now - a / before;
  const chance = 1.64 * Math.sqrt(both * (1 - both) * (1 / before + 1 / now));
  return { before: a / before, now: b / now, newest, change: Math.abs(gap) > chance ? Math.sign(gap) : 0 };
}

const apart = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const isFire = (kind) => kind === "molotov" || kind === "incendiary";
const family = (kind) => (isFire(kind) ? "fire" : kind);

/**
 * Throws that keep coming back: the same grenade, let go from the same spot
 * in the same way, landing in the same place. The one nearest to the middle
 * of its group stands for all of them, so its aim is one that worked.
 */
export function lineups(throws, { reach = 130, atLeast = 2 } = {}) {
  const groups = [];
  for (const thrown of throws) {
    if (!thrown.popped) continue;
    const found = groups.find(([first]) =>
      first.match.map === thrown.match.map && family(first.kind) === family(thrown.kind)
      && (first.stance === "jumping") === (thrown.stance === "jumping")
      && apart(first.land, thrown.land) < reach && apart(first.from, thrown.from) < reach);
    if (found) found.push(thrown);
    else groups.push([thrown]);
  }
  return groups.filter((items) => items.length >= atLeast).map((items) => {
    const middle = [0, 1, 2].map((axis) => mean(items, (item) => item.land[axis]));
    const best = items.reduce((a, b) => (apart(b.land, middle) < apart(a.land, middle) ? b : a));
    return { items, best, spread: mean(items, (item) => apart(item.land, best.land)) };
  }).sort((a, b) => b.items.length - a.items.length);
}

/** Puts a player's feet and eyes where they were as the grenade left. */
export const setpos = ({ from, angles }) =>
  // `setpos` takes the feet, unlike `getpos`, which prints the eyes 64 units
  // higher: pasting those drops the player onto the spot.
  `setpos ${from.map((value) => value.toFixed(2)).join(" ")}; setang ${angles.map((value) => value.toFixed(2)).join(" ")} 0`;

const WEAPONS = { smoke: "weapon_smokegrenade", flash: "weapon_flashbang", he: "weapon_hegrenade", molotov: "weapon_molotov", incendiary: "weapon_incgrenade", decoy: "weapon_decoy" };

/** A config that steps through lineups, one key press each. */
export function practiceConfig(map, lines, describe) {
  // Quotes and semicolons would end a command early.
  const plain = (text) => text.replace(/[^\w ,.()-]/g, "");
  const steps = lines.map((line, index) => {
    const next = index + 1 === lines.length ? 1 : index + 2;
    return `alias omarcs_${index + 1} "${setpos(line.best)}; use ${WEAPONS[line.best.kind]}; echo ${index + 1} of ${lines.length} - ${plain(describe(line))}; alias omarcs_next omarcs_${next}"`;
  });
  return [
    `// Your own repeated throws on ${plain(map)}, written by CS Stats & Demos.`,
    "// Start a practice match on this map, then type: exec " + configName(map),
    "// Press N for the next throw. Change the key on the last line if you use it.",
    "sv_cheats 1", "mp_warmup_end", "mp_freezetime 0", "mp_roundtime_defuse 60", "mp_buy_anywhere 1", "mp_buytime 9999", "mp_maxmoney 60000", "mp_startmoney 60000",
    "sv_infinite_ammo 1", "ammo_grenade_limit_total 6", "sv_grenade_trajectory_prac_pipreview 1", "sv_showimpacts 0", "bot_kick",
    "give weapon_smokegrenade", "give weapon_flashbang", "give weapon_hegrenade", "give weapon_molotov", "give weapon_incgrenade",
    ...steps,
    "alias omarcs_next omarcs_1",
    'bind n "omarcs_next"',
    "",
  ].join("\n");
}
export const configName = (map) => `omarcs_${map.replace(/\W/g, "")}`;
