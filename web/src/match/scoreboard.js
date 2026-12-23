// Everyone in the match, and the rounds behind each of their numbers.
import { change, clock, count, counted, percent, reasonName, replayLink } from "../coach/parts.js";
import { group, rate, sum } from "../insights.js";
import { h, plural } from "../ui.js";
import { weapon } from "../words.js";

export const signed = (value, digits = 1) => `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value).toFixed(digits)}`;

/** Label, what it is, whether more is better. */
const COLUMNS = [
  ["K"], ["D", "Deaths to an enemy."], ["A"],
  ["Damage", "Damage done to enemies, per round (ADR)."],
  ["KAST", "Rounds with a kill or an assist, survived, or avenged by a teammate."],
  ["HS", "Kills that were headshots."],
  ["First fights", "The first kill of a round, won and lost."],
  ["Grenade damage", "Damage done by HE grenades and fire."],
  ["Blinded", "Enemies blinded by their flashes for half a second or more."],
  ["Rating", "The usual overall mark from kills, deaths and damage. About 1.00 is average."],
  ["Rounds gained", "How much their kills and deaths moved the chance to win, added up. +1.0 is worth one whole round."],
];

export function killRow(kill) {
  const { match, round, killer, victim } = kill;
  const name = (fighter) => (fighter.seat === match.owner ? "you" : match.players[fighter.seat].name);
  const title = killer ? `${name(killer)} killed ${name(victim)}` : `${name(victim)} died`;
  return {
    href: replayLink(match, round, Math.min(kill.sight ?? kill.tick, kill.tick), match.players[(killer ?? victim).seat].steamId),
    title: title.replace(/^you/, "You"),
    detail: `Round ${round.number}, ${clock(round, kill.tick)} in${killer ? `, with ${weapon(killer.weapon) || kill.weapon}` : ""}`,
    more: group(victim.signs.slice(0, 2), reasonName).map((sign) => sign.name).join(", "),
    side: kill.before == null ? h("span", { class: "soft" }, "round over") : change(kill.before - kill.after),
  };
}

function personRow(match, player, seat) {
  const parts = match.rounds.map((round) => ({ round, his: round.players.find((each) => each.seat === seat) })).filter(({ his }) => his);
  const whole = (key) => sum(parts, ({ his }) => his[key]);
  const you = seat === match.owner;
  const name = you ? "You" : player.name;
  // Like the Match Report: enemies only, also after the round has ended.
  const kills = match.kills.filter((kill) => kill.killer?.seat === seat);
  const deaths = match.kills.filter((kill) => kill.killer && kill.victim.seat === seat);
  const [firstWon, firstLost] = [kills, deaths].map((list) => list.filter((kill) => kill.opening));
  const assists = match.kills.filter((kill) => kill.killer && kill.assister === seat);
  const listed = (text, title, list) => counted(text, `${title}: ${name}`, () => list.map(killRow));
  /** Rounds behind a sum, the ones that made it first. */
  const rounds = (text, title, key, say, chosen = parts.filter(({ his }) => his[key])) =>
    counted(text, `${title}: ${name}`, () => [...chosen].sort((a, b) => (Number(b.his[key]) - Number(a.his[key])) || a.round.number - b.round.number).map(({ round, his }) => ({
      href: replayLink(match, round, round.live + 3 * 64, player.steamId),
      title: `Round ${round.number}`,
      detail: `${his.side} side, ${plural(his.kills, "kill")}, ${his.damage} damage, ${his.died ? "died" : "survived"}`,
      side: h("b", { class: "num" }, say(his[key])),
    })), "Pick a round to watch it.");
  const gained = whole("impact");
  return h("tr", { class: you ? "you" : "" },
    h("td", {}, you ? h("b", {}, player.name) : player.name),
    [
      listed(count(kills.length), "Kills", kills),
      listed(count(deaths.length), "Deaths", deaths),
      listed(count(assists.length), "Assists", assists),
      rounds(player.adr.toFixed(0), "Damage", "damage", (value) => value),
      rounds(percent(rate(parts, ({ his }) => his.kast)), "Rounds without any part in KAST", "kast", () => "", parts.filter(({ his }) => !his.kast)),
      kills.length ? listed(percent(rate(kills, (kill) => kill.headshot)), "Headshot kills", kills.filter((kill) => kill.headshot)) : "–",
      listed(`${firstWon.length}–${firstLost.length}`, "First fights", [...firstWon, ...firstLost]),
      rounds(count(whole("grenadeDamage")), "Grenade damage", "grenadeDamage", (value) => value),
      rounds(count(whole("flashed")), "Enemies blinded", "flashed", (value) => value),
      player.rating.toFixed(2),
      rounds(h("span", { class: gained > 0 ? "won" : "lost" }, signed(gained)), "Rounds gained", "impact", (value) => signed(value, 2), parts.filter(({ his }) => his.impact)),
    ].map((cell) => h("td", { class: "num" }, cell)));
}

export function scoreboard(match) {
  const seats = match.players.map((player, seat) => ({ player, seat, gained: sum(match.rounds.flatMap((round) => round.players.filter((each) => each.seat === seat)), (each) => each.impact) }));
  const team = (title, friend) => h("table", { class: "scores" },
    h("thead", {}, h("tr", {}, h("th", {}, title), COLUMNS.map(([label, about]) => h("th", { title: about ?? null }, label)))),
    h("tbody", {}, seats.filter(({ player }) => player.friend === friend).sort((a, b) => b.gained - a.gained).map(({ player, seat }) => personRow(match, player, seat))));
  return [
    h("div", { class: "scroll" }, team("Your team", true), team("Enemies", false)),
    h("details", { class: "how" }, h("summary", {}, "What the columns mean"),
      h("dl", {}, COLUMNS.filter(([, about]) => about).map(([label, about]) => [h("dt", {}, label), h("dd", {}, about)]).flat())),
  ];
}
