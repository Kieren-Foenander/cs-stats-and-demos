// The match round by round, and one round at a time up close.
import { change, clock, hint, percent, replayLink } from "../coach/parts.js";
import { SECOND } from "../insights.js";
import { icon } from "../items.js";
import { placeName } from "../reasons.js";
import { h, plural } from "../ui.js";

export const BUYS = { pistol: "pistol round", eco: "saving", force: "half buy", full: "full buy" };
const TILE = { pistol: "pistol", eco: "save", force: "half", full: "full" };
/** An icon, and how the round ended from the winner's side. */
const ENDS = {
  t_killed: ["elimination", "every T died"], ct_killed: ["elimination", "every CT died"], time_ran_out: ["timer", "time ran out"],
  bomb_defused: ["defuser", "the bomb was defused"], bomb_exploded: ["bomb_c4", "the bomb went off"],
  t_surrender: ["timer", "the T side gave up"], ct_surrender: ["timer", "the CT side gave up"],
};
const ending = (round) => ENDS[round.reason] ?? ["timer", "unfinished"];
const picture = ([name]) => (name === "defuser" ? icon(name) : icon(name, "", "ui"));
const result = (round) => (round.won == null ? "You were not in this round" : round.won ? "Won" : "Lost");
const tone = (round) => (round.won == null ? "" : round.won ? "good" : "bad");
const dollars = (value) => `$${Math.round(value).toLocaleString("en")}`;

/** The round last looked at in each match, for coming back from a replay. */
const opened = new Map();

export function roundStory(match, first) {
  const strip = h("div", { class: "story", role: "group", "aria-label": "Rounds" });
  const detail = h("div", { class: "upclose" });
  const open = (round) => {
    opened.set(match.id, round.number);
    for (const [index, tile] of tiles.entries()) tile.setAttribute("aria-pressed", String(match.rounds[index] === round));
    detail.replaceChildren(...upClose(match, round));
  };
  const tiles = match.rounds.map((round) => {
    const { me } = round;
    const tile = h("button", { class: tone(round), onclick: () => open(round) },
      h("span", { class: "num" }, String(round.number)), picture(ending(round)),
      h("span", { class: "marks" }, "●".repeat(me?.kills ?? 0), me?.died && h("i", {}, "×")),
      h("span", {}, TILE[round.ours.buy]), h("span", { class: "soft" }, TILE[round.theirs.buy]));
    return hint(tile, `Round ${round.number}, ${round.side} side. ${result(round)}: ${ending(round)[1]}.\nYour team: ${BUYS[round.ours.buy]}. Enemies: ${BUYS[round.theirs.buy]}.\nYou: ${plural(me?.kills ?? 0, "kill")}, ${me?.died ? "died" : "survived"}.`);
  });
  strip.append(...tiles.flatMap((tile, index) => (index && match.rounds[index].side !== match.rounds[index - 1].side ? [h("hr", {}), tile] : [tile])));
  open(match.rounds.find(({ number }) => number === opened.get(match.id)) ?? first ?? match.rounds[0]);
  return [strip, detail];
}

function upClose(match, round) {
  const { me } = round;
  const kills = match.kills.filter((kill) => kill.round === round);
  const name = (seat) => (seat === match.owner ? "You" : match.players[seat].name);
  const buys = `Your team had ${dollars(round.ours.equipment)} of gear each (${BUYS[round.ours.buy]}), the enemies ${dollars(round.theirs.equipment)} (${BUYS[round.theirs.buy]}).`;
  const yours = me && `You: ${plural(me.kills, "kill")}, ${me.damage} damage, ${me.died ? "died" : "survived"}${me.died && me.unused.length ? ` with ${plural(me.unused.length, "grenade")} unused` : ""}.`;
  const contact = round.contact && `You first met an enemy ${clock(round, round.contact.tick)} in, ${placeName(round.contact.place)}.`;
  return [
    h("header", {},
      h("h3", {}, `Round ${round.number}, ${round.side} side. `, h("span", { class: round.won ? "won" : "lost" }, result(round)), `: ${ending(round)[1]}`),
      h("a", { class: "button", href: replayLink(match, round, round.live + 3 * SECOND) }, "Watch the round")),
    h("div", { class: "beside" },
      h("div", {}, graph(match, round, kills, name), h("p", { class: "note" }, [buys, yours, contact].filter(Boolean).join(" "))),
      h("ol", { class: "happened" }, kills.map((kill) => {
        const involved = [kill.killer?.seat, kill.victim.seat].includes(match.owner);
        const who = (fighter) => h("span", { class: `${fighter.side.toLowerCase()} ${fighter.seat === match.owner ? "you" : ""}` }, name(fighter.seat));
        const moved = kill.before == null ? null : (kill.victim.side === round.side ? -1 : 1) * (kill.before - kill.after);
        return h("li", {}, h("a", { href: replayLink(match, round, Math.min(kill.sight ?? kill.tick, kill.tick), involved ? match.steamId : match.players[(kill.killer ?? kill.victim).seat].steamId) },
          h("time", { class: "num soft" }, clock(round, kill.tick)),
          h("span", { class: "killed" }, kill.killer && who(kill.killer), icon(kill.weapon === "world" ? "customplayer" : kill.weapon, kill.weapon), kill.headshot && icon("icon_headshot", "Headshot", "kill"), who(kill.victim)),
          kill.traded ? h("span", { class: "few", title: "A teammate killed the killer within 5 seconds" }, "traded") : h("span", {}),
          moved == null || round.won == null ? h("span", { class: "soft" }, "after the end") : change(moved)));
      }))),
  ];
}

const SVG = "http://www.w3.org/2000/svg";
/** The chance to win the round as it went, for the player's own team. */
function graph(match, round, kills, name) {
  if (round.won == null) return null;
  const [width, height] = [520, 170];
  const last = Math.max(round.end, ...round.states.map(({ tick }) => tick));
  const x = (tick) => 6 + ((tick - round.live) / Math.max(1, last - round.live)) * (width - 12);
  const y = (chance) => 8 + (1 - chance) * (height - 16);
  const svg = document.createElementNS(SVG, "svg");
  const shape = (tag, attributes) => {
    const node = document.createElementNS(SVG, tag);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    svg.append(node);
    return node;
  };
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", `Your team's chance to win went from ${percent(round.chances[0])} to ${round.won ? "a win" : "a loss"}`);
  shape("line", { x1: 0, x2: width, y1: y(0.5), y2: y(0.5), stroke: "#31363c" });
  const steps = round.states.flatMap(({ tick }, index) => [[x(tick), y(round.chances[index])], [x(round.states[index + 1]?.tick ?? last), y(round.chances[index])]]);
  steps.push([x(last), y(Number(round.won))]);
  const line = steps.map((point) => point.join(",")).join(" ");
  shape("polygon", { points: `${x(round.live)},${y(0)} ${line} ${x(last)},${y(0)}`, fill: "#e9e7e1", opacity: 0.07 });
  shape("polyline", { points: line, fill: "none", stroke: "#e9e7e1", "stroke-width": 2, "stroke-linejoin": "round" });
  if (round.plant) {
    const at = x(round.plant.tick);
    hint(shape("line", { x1: at, x2: at, y1: 0, y2: height, stroke: "#e3a63f", "stroke-width": 2, "stroke-dasharray": "3 4" }), `Bomb planted on ${round.plant.site}`);
  }
  for (const kill of kills.filter(({ state }) => state != null)) {
    const ours = kill.victim.side === round.side;
    const dot = shape("circle", { cx: x(kill.tick), cy: y(round.chances[kill.state]), r: 5, fill: ours ? "#ee6a58" : "#7fd15f", stroke: "#15171a", "stroke-width": 2 });
    hint(dot, `${kill.killer ? `${name(kill.killer.seat)} killed ${name(kill.victim.seat).replace("You", "you")}` : `${name(kill.victim.seat)} died`}\n${percent(round.chances[kill.state - 1])} to ${percent(round.chances[kill.state])}`);
  }
  return h("figure", { class: "chance" },
    h("figcaption", {}, h("span", {}, "Your team's chance to win"), h("span", { class: "soft" }, `${percent(round.chances[0])} at the start`)),
    svg);
}
