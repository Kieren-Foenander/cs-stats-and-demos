// Each map by side, and where on it the player lives and dies.
import { FEW, group, rate } from "../insights.js";
import { placeName } from "../reasons.js";
import { h, mapName, metres, when } from "../ui.js";
import { bar, count, few, fightRow, openEvidence, replayLink, score, section, table } from "./parts.js";
import { picture } from "./picture.js";

const [GREEN, RED, BLUE] = ["#62d9a0", "#ee6a5f", "#6ea8e8"];

const contactRow = (round) => ({
  href: replayLink(round.match, round, round.contact.tick),
  title: `First saw ${round.match.players[round.contact.enemy].name} at ${placeName(round.contact.place)}`,
  detail: `${mapName(round.match.map)} ${score(round.match)}, round ${round.number}, ${round.side} side, ${Math.round((round.contact.tick - round.live) / 64)} s in`,
  more: `${metres(round.contact.distance)} away. The round was ${round.won ? "won" : "lost"}`,
});

/** What can be shown on the map picture. */
const LAYERS = {
  deaths: { label: "Deaths", color: RED, marks: ({ deaths }) => deaths.map((death) => [death.me.at, death.me.place, fightRow(death)]) },
  kills: { label: "Kills", color: GREEN, marks: ({ kills }) => kills.map((kill) => [kill.me.at, kill.me.place, fightRow(kill)]) },
  contacts: { label: "First sight of an enemy", color: BLUE, marks: ({ rounds }) => rounds.filter((round) => round.contact).map((round) => [round.contact.at, round.contact.place, contactRow(round)]) },
};

export function maps(picked, filters) {
  const { rounds, matches } = picked;
  const side = (items, which) => items.filter((round) => round.side === which);
  const won = (items) => h("span", { class: "cell" }, bar(rate(items, (round) => round.won)), h("span", { class: "soft" }, `of ${items.length}`), few(items.length, 40));
  const played = group(matches, (match) => match.map);
  const shown = filters.map ?? played[0]?.name;
  return [
    section("Rounds won on each map", "A side needs about 40 rounds, or four matches, before its share means much.",
      table([["Map", "left"], ["Matches"], ["Won"], ["As T", "left"], ["As CT", "left"]], played.map(({ name, items }) => {
        const here = rounds.filter((round) => round.match.map === name);
        return {
          open: () => openEvidence(`Matches on ${mapName(name)}`, items.map(matchRow)),
          cells: [mapName(name), String(items.length), String(items.filter(({ report }) => report?.stats.result === "W").length), won(side(here, "T")), won(side(here, "CT"))],
        };
      }))),
    shown && places(shown, picked, played.map(({ name }) => name), filters),
  ];
}

const matchRow = (match) => ({
  href: `#/match/${match.id}`, title: `${mapName(match.map)} ${score(match)}`, detail: when(match.report.playedAt),
  side: h("span", { class: match.report.stats.result === "W" ? "won" : "lost" }, { W: "Won", L: "Lost" }[match.report.stats.result] ?? "Tied"),
});

function places(first, picked, names, filters) {
  const state = { map: first, layer: "deaths", side: filters.side ?? "T" };
  const box = h("div", {});
  const pressed = (options, key) => h("div", { class: "segments", role: "group" }, options.map(([value, label]) =>
    h("button", { "aria-pressed": String(state[key] === value), onclick: () => { state[key] = value; draw(); } }, label)));
  const draw = () => {
    const here = (item) => item.match.map === state.map && (item.round?.side ?? item.side) === state.side;
    const part = { deaths: picked.deaths.filter(here), kills: picked.kills.filter(here), rounds: picked.rounds.filter(here) };
    const layer = LAYERS[state.layer];
    const marks = layer.marks(part);
    const at = (items) => (place) => items.filter((item) => item.me.place === place);
    const seen = group([...part.kills, ...part.deaths], ({ me }) => me.place);
    box.replaceChildren(
      h("div", { class: "choices" }, !filters.map && pressed(names.map((name) => [name, mapName(name)]), "map"), !filters.side && pressed([["T", "As T"], ["CT", "As CT"]], "side"), pressed(Object.entries(LAYERS).map(([key, { label }]) => [key, label]), "layer")),
      h("div", { class: "beside" },
        h("div", {}, picture(state.map, marks.map(([at, , row]) => ({ at, color: layer.color, label: `${row.title}. ${row.detail}`, open: () => openEvidence(layer.label, [row, ...marks.map((mark) => mark[2]).filter((other) => other !== row)]) })), { glow: layer.color }),
          h("p", { class: "note" }, `${count(marks.length)} marks, ${part.rounds.length} rounds. Dots are where you stood. Pick one to watch it.`)),
        table([["Place", "left"], ["Kills"], ["Deaths"], ["Fights won", "left"], [""]], seen.slice(0, 14).map(({ name, items }) => ({
          open: () => openEvidence(placeName(name), items.map((fight) => fightRow(fight))),
          cells: [placeName(name), String(at(part.kills)(name).length), String(at(part.deaths)(name).length), bar(rate(items, (fight) => fight.won)), few(items.length, FEW)],
        })))));
  };
  draw();
  return section("Where it happens", null, box);
}
