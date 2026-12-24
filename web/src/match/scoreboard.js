// Everyone in the match, and the rounds behind each of their numbers.
import { change, clock, count, counted, percent, reasonName, replayLink } from "../coach/parts.js";
import { group, rate, sum } from "../insights.js";
import { gauge, h, plural, signed } from "../ui.js";
import { weapon } from "../words.js";

/** Label, what it is, class. */
const COLUMNS = [
  ["Rating", "The usual overall mark from kills, deaths and damage. The notch is 1.00, which is about average.", "wide"],
  ["K"], ["D", "Deaths to an enemy."], ["A"],
  ["Damage", "Damage done to enemies, per round (ADR)."],
  ["KAST", "Rounds with a kill or an assist, survived, or avenged by a teammate."],
  ["HS", "Kills that were headshots."],
  ["First fights", "The first kill of a round, won and lost."],
  ["Grenades", "Damage done by HE grenades and fire."],
  ["Blinded", "Enemies blinded by their flashes for half a second or more."],
  ["Rounds gained", "How much their kills and deaths moved the chance to win, added up. +1.0 is worth one whole round.", "wide"],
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
  const cells = [
    [player.rating, gauge(player.rating, you)],
    [kills.length, listed(count(kills.length), "Kills", kills)],
    [-deaths.length, listed(count(deaths.length), "Deaths", deaths)],
    [assists.length, listed(count(assists.length), "Assists", assists)],
    [player.adr, rounds(player.adr.toFixed(0), "Damage", "damage", (value) => value)],
    [player.kast, rounds(percent(rate(parts, ({ his }) => his.kast)), "Rounds without any part in KAST", "kast", () => "", parts.filter(({ his }) => !his.kast))],
    [kills.length ? rate(kills, (kill) => kill.headshot) : -1, kills.length ? listed(percent(rate(kills, (kill) => kill.headshot)), "Headshot kills", kills.filter((kill) => kill.headshot)) : "–"],
    [firstWon.length - firstLost.length, listed(`${firstWon.length}–${firstLost.length}`, "First fights", [...firstWon, ...firstLost])],
    [whole("grenadeDamage"), rounds(count(whole("grenadeDamage")), "Grenade damage", "grenadeDamage", (value) => value)],
    [whole("flashed"), rounds(count(whole("flashed")), "Enemies blinded", "flashed", (value) => value)],
    [gained, h("span", { class: "gained" }, balance(gained), rounds(h("span", { class: gained > 0 ? "won" : "lost" }, signed(gained, 1)), "Rounds gained", "impact", (value) => signed(value, 2), parts.filter(({ his }) => his.impact)))],
  ];
  return { you, name: player.name, cells };
}

/** Rounds given or taken as a bar to either side of nothing. */
function balance(rounds) {
  const size = Math.min(50, (Math.abs(rounds) / 4) * 50);
  return h("i", { class: `balance ${rounds > 0 ? "won" : "lost"}`, "aria-hidden": "true" }, h("i", { style: { width: `${size}%`, left: `${rounds > 0 ? 50 : 50 - size}%` } }));
}

export function scoreboard(match) {
  const { stats } = match.report;
  const people = match.players.map((player, seat) => ({ friend: player.friend, row: personRow(match, player, seat) }));
  // The best of the ten in each column stands out.
  const best = COLUMNS.map((_, column) => Math.max(...people.map(({ row }) => row.cells[column][0])));
  const team = (title, score, friend) => h("tbody", {},
    h("tr", { class: "team-name" }, h("th", { scope: "rowgroup" }, title, h("b", {}, score)), COLUMNS.map(([label, about, kind]) => h("th", { class: kind ?? "", title: about ?? null }, label))),
    people.filter((person) => person.friend === friend).sort((a, b) => b.row.cells[0][0] - a.row.cells[0][0]).map(({ row }) =>
      h("tr", { class: row.you ? "you" : "" }, h("td", {}, row.name, row.you && h("small", {}, "you")), row.cells.map(([value, cell], column) => h("td", { class: `${COLUMNS[column][2] ?? ""} ${value === best[column] ? "best" : ""}` }, cell)))));
  return [
    h("div", { class: "scroll" }, h("table", { class: "scores" }, team("Your team", stats.roundsFor, true), team("Enemies", stats.roundsAgainst, false))),
    h("details", { class: "how" }, h("summary", {}, "What the columns mean"),
      h("dl", {}, COLUMNS.filter(([, about]) => about).map(([label, about]) => [h("dt", {}, label), h("dd", {}, about)]).flat())),
  ];
}
