// First kills, trades, clutches, big rounds and which guns win.
import { FEW, TRADE_REACH, group, mean, rate, sum } from "../insights.js";
import { placeName } from "../reasons.js";
import { figure, h, mapName, metres } from "../ui.js";
import { bar, count, counted, few, fightRow, openEvidence, percent, points, replayLink, roundRow, score, section, table } from "./parts.js";

const byRound = (rounds, more) => rounds.map((round) => roundRow(round, more?.(round) ?? ""));
const inside = (fight, from, to) => fight.distance >= from && fight.distance < to;

export function fights(picked, filters) {
  const { rounds, fights, kills, mates } = picked;
  const played = rounds.filter((round) => round.me);
  const openings = fights.filter((fight) => fight.opening);
  const won = openings.filter((fight) => fight.won);
  const damage = sum(played, (round) => round.me.damage) / (played.length || 1);
  const steady = played.filter((round) => round.me.kast);
  const clutches = played.filter((round) => round.clutch);
  const near = mates.filter((death) => death.distance < TRADE_REACH);
  const mine = near.filter((death) => death.traded?.by === death.match.owner);
  const mateRow = (death) => ({
    href: replayLink(death.match, death.round, death.tick),
    title: `${death.match.players[death.seat].name} died ${metres(death.distance)} from you`,
    detail: `${mapName(death.match.map)} ${score(death.match)}, round ${death.round.number}, ${placeName(death.place)}`,
    more: death.traded ? `${death.traded.by === death.match.owner ? "You" : death.match.players[death.traded.by].name} traded the kill` : "Nobody traded",
  });
  const openingRows = (items) => items.map((fight) => fightRow(fight));
  const openingLine = (label, items) => {
    const [wins, losses] = [items.filter((fight) => fight.won), items.filter((fight) => !fight.won)];
    return {
      open: () => openEvidence(`First kills: ${label}`, openingRows(items)),
      cells: [label, count(items.length), bar(rate(items, (fight) => fight.won)), wins.length ? percent(rate(wins, (fight) => fight.round.won)) : "", losses.length ? percent(rate(losses, (fight) => fight.round.won)) : "", few(items.length, FEW)],
    };
  };
  const openingColumns = [["", "left"], ["First fights"], ["You got the kill", "left"], ["Round won after"], ["Round won after dying"], [""]];
  const multi = [0, 1, 2, 3, 4, 5].map((many) => played.filter((round) => round.me.kills === many));
  const best = [...played].sort((a, b) => b.impact - a.impact);

  return [
    h("div", { class: "figures" },
      figure((kills.length / (picked.deaths.length || 1)).toFixed(2), "kills per death"),
      figure(damage.toFixed(0), "damage per round"),
      figure(counted(percent(steady.length / (played.length || 1)), "Rounds without a kill, assist, survival or trade", () => byRound(played.filter((round) => !round.me.kast))), "rounds with a kill, assist, survival or trade (KAST)"),
      figure(counted(`${won.length} of ${openings.length}`, "First kill of the round", () => openingRows(openings)), "first fights won"),
      figure(counted(`${clutches.filter((round) => round.clutch.won).length} of ${clutches.length}`, "Rounds with you as the last one alive", () => byRound(clutches, clutchWords)), "clutches won")),
    section("The first kill of the round", "Rounds in which you got the first kill or were the first to die.",
      table(openingColumns, [
        ...(filters.side ? [] : [openingLine("As T", openings.filter((fight) => fight.round.side === "T")), openingLine("As CT", openings.filter((fight) => fight.round.side === "CT"))]),
        ...group(openings, (fight) => `${placeName(fight.me.place)}${filters.map ? "" : `, ${mapName(fight.match.map)}`}`).slice(0, 8).map(({ name, items }) => openingLine(name, items)),
      ])),
    section("Trades", `When a teammate died within 20 metres of you, you killed their killer within 5 seconds in ${percent(rate(near, (death) => death.traded?.by === death.match.owner))} of cases, and someone on your team did in ${percent(rate(near, (death) => death.traded))}.`,
      table([["A teammate died", "left"], ["Times"], ["You traded", "left"], ["Anyone traded", "left"], [""]],
        [["Less than 10 m away", 0, 400], ["10 to 20 m away", 400, TRADE_REACH], ["Further away", TRADE_REACH, Infinity]].map(([label, from, to]) => {
          const items = mates.filter((death) => death.distance >= from && death.distance < to);
          return { open: () => openEvidence(`A teammate died ${label.toLowerCase()}`, items.filter((death) => !death.traded).map(mateRow), "Only the ones nobody traded."), cells: [label, count(items.length), bar(rate(items, (death) => death.traded?.by === death.match.owner)), bar(rate(items, (death) => death.traded)), few(items.length, FEW)] };
        })), mine.length > 0 && h("p", {}, h("button", { class: "button", onclick: () => openEvidence("Kills you traded", mine.map(mateRow)) }, `Watch your ${mine.length} trades`))),
    section("Clutches", "From the moment you were the last one alive on your team. Kills are what you got from then on.",
      table([["Against", "left"], ["Times"], ["Won", "left"], ["Kills each"], ["Lost but lived"], [""]],
        [1, 2, 3, 4, 5].map((against) => [against, clutches.filter((round) => round.clutch.against === against)]).filter(([, items]) => items.length).map(([against, items]) => ({
          open: () => openEvidence(`One against ${against}`, byRound(items, clutchWords)),
          cells: [`1 against ${against}`, count(items.length), bar(rate(items, (round) => round.clutch.won)), mean(items, (round) => round.clutch.kills).toFixed(1), count(items.filter((round) => !round.clutch.won && round.clutch.survived).length), few(items.length, FEW)],
        })))),
    section("Rounds by how many you killed", null,
      table([["Kills", "left"], ["Rounds"], ["Share", "left"], ["Round won", "left"]],
        multi.map((items, many) => [items, many]).filter(([items]) => items.length).map(([items, many]) => ({ open: () => openEvidence(`Rounds with ${many} kills`, byRound(items)), cells: [String(many), count(items.length), bar(items.length / played.length), bar(rate(items, (round) => round.won))] })))),
    h("div", { class: "two" },
      section("With each gun", null, table([["Your gun", "left"], ["Fights"], ["Won", "left"], [""]],
        group(fights.filter((fight) => fight.me.shots), (fight) => fight.me.weapon).filter(({ items }) => items.length >= 5).slice(0, 12).map(({ name, items }) => ({ open: () => openEvidence(`Fights with the ${name}`, openingRows(items)), cells: [name, count(items.length), bar(rate(items, (fight) => fight.won)), few(items.length, FEW)] })))),
      section("At each distance", null, table([["Distance", "left"], ["Fights"], ["Won", "left"], [""]],
        [["Less than 10 m", 0, 394], ["10 to 18 m", 394, 709], ["18 to 25 m", 709, 984], ["25 to 35 m", 984, 1378], ["Further", 1378, Infinity]].map(([label, from, to]) => {
          const items = fights.filter((fight) => inside(fight, from, to));
          return { open: () => openEvidence(`Fights at ${label.toLowerCase()}`, openingRows(items)), cells: [label, count(items.length), bar(rate(items, (fight) => fight.won)), few(items.length, FEW)] };
        })))),
    section("Rounds you swung", "Kills raise your team's chance to win the round and deaths lower it. These are the rounds where yours added up to the most.",
      h("div", { class: "two" }, swung("For your team", best.slice(0, 6)), swung("Against it", best.slice(-6).reverse()))),
  ];
}

const clutchWords = ({ clutch }) => `1 against ${clutch.against}: ${clutch.won ? "won" : clutch.survived ? "lost, but you lived" : "lost"}, ${clutch.kills} killed`;

const swung = (label, rounds) => h("div", {}, h("h3", {}, label), h("ul", { class: "plain-list" }, rounds.map((round) =>
  h("li", {}, h("a", { href: replayLink(round.match, round, round.live + 192) },
    h("span", {}, `${mapName(round.match.map)} ${score(round.match)}, round ${round.number}`),
    h("span", { class: "soft" }, `${round.me.kills} killed, ${round.won ? "won" : "lost"}`),
    h("b", { class: `num ${round.impact > 0 ? "won" : "lost"}` }, `${round.impact > 0 ? "+" : "−"}${points(round.impact)}%`))))));
