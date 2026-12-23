// The first thing to see: what to work on now.
import { SECOND, alone, habit, pick, priorities, recent, swing } from "../insights.js";
import { REASONS, evidence } from "../reasons.js";
import { h, mapName, plural } from "../ui.js";
import { bar, count, fightRow, openEvidence, percent, placesOf, points, replayLink, section, score, table } from "./parts.js";

export function focus(picked, filters) {
  const found = priorities(picked);
  const matches = picked.matches.length;
  if (!found.length) return [h("p", {}, "There are too few rounds here to pick out a habit. Choose more matches or another map.")];
  // Less than a round in thirty matches is not worth anyone's time.
  const rest = found.slice(3).filter(({ rounds }) => rounds > matches / 30);
  const often = (rounds) => (matches / rounds >= 1.5 ? `about 1 round every ${Math.round(matches / rounds)} matches` : `about ${(rounds / matches).toFixed(1)} rounds per match`);
  return [
    h("h2", { class: "lead" }, "Work on these first"),
    h("p", { class: "note" }, "The habits that cost you the most rounds, with where you can see them for yourself."),
    h("ol", { class: "focus" }, found.slice(0, 3).map((item) => goal(item, picked, filters, often))),
    rest.length > 0 && section("After that", "The same reckoning for the rest. The smaller ones may well be chance.",
      table([["Habit", "left wide"], ["Fights"], ["Won"], ["Won without it"], ["Costs"]],
        rest.map((item) => ({
          open: () => show(item),
          cells: [REASONS[item.sign].habit, count(item.items.length), item.sign === "alone" ? "" : percent(item.winRate), item.sign === "alone" ? "" : percent(item.usual), often(item.rounds)],
        })))),
    h("details", { class: "how" }, h("summary", {}, "How is this worked out?"),
      h("p", {}, `For each habit, your fights with it are compared to your own fights without it. If you won them as often as the others, you would have won so many more. Winning a fight instead of losing it moves your team's chance to win the round by ${points(swing(picked.fights))} percentage points on average, so the extra wins add up to rounds.`),
      h("p", {}, "That chance comes from every round in your own demos: how often teams won with the same number of players alive, the bomb planted or not, and similar gear. Checked on matches it had not seen, it was right to within a few percent."),
      h("p", {}, "This shows what goes together, not what causes what. Fights with a habit may have been harder for other reasons too. Some habits, like being shot from behind or with a knife out, are mostly noticed because you died, which makes them look worse. So read the order as a hint and trust the replays more.")),
  ];
}

const show = (item) => openEvidence(REASONS[item.sign].habit, costly(item).map((fight) => fightRow(fight, item.sign)), `${REASONS[item.sign].about} The most costly deaths come first.`);
const costly = ({ items }) => [...items].sort((a, b) => b.cost - a.cost);

function goal(item, picked, filters, often) {
  const { sign, items } = item;
  const { habit: title, about, drill } = REASONS[sign];
  const lone = sign === "alone";
  const share = (matches) => {
    const part = pick(matches, { side: filters.side });
    const measured = lone ? alone(part) : habit(sign, part);
    return [measured.items.length, measured.possible.length];
  };
  const trend = recent(picked.matches, share);
  const of = lone ? "deaths" : sign === "moving" ? "long-range rifle fights" : "fights";
  const examples = costly(item).filter((fight) => !fight.won).slice(0, 3);
  return h("li", {},
    h("div", {},
      h("h3", {}, title),
      h("p", { class: "note" }, about),
      h("p", {}, h("b", {}, `Costs ${often(item.rounds)}. `),
        `It was there in ${count(items.length)} of your ${count(item.possible.length)} ${of}`,
        item.others != null && !lone && sign !== "moving" ? `, or ${percent(item.share)}. For the others in your matches it was ${percent(item.others)}. ` : ". ",
        trend && (trend.change ? `In your last ${trend.newest} matches it was ${percent(trend.now)}, ${trend.change < 0 ? "down" : "up"} from ${percent(trend.before)} before.` : `Your last ${trend.newest} matches were about the same (${percent(trend.now)}).`)),
      h("p", {}, h("b", {}, "To practise: "), drill(placesOf(items.filter((fight) => !fight.won), filters.map)))),
    h("div", { class: "proof" },
      h("dl", {},
        lone
          ? [h("dt", {}, "Deaths traded with someone near"), h("dd", {}, bar(item.near, "good")), h("dt", {}, "Traded without"), h("dd", {}, bar(item.far, "bad"))]
          : [h("dt", {}, "Fights won without it"), h("dd", {}, bar(item.usual, "good")), h("dt", {}, "Won with it"), h("dd", {}, bar(item.winRate, "bad"))]),
      h("ul", { class: "examples" }, examples.map((fight) =>
        h("li", {}, h("a", { href: replayLink(fight.match, fight.round, Math.min(fight.sight ?? fight.tick, fight.tick - SECOND)) },
          h("b", {}, `${mapName(fight.match.map)} ${score(fight.match)}, round ${fight.round.number}`), h("span", { class: "soft" }, evidence(sign, fight)))))),
      h("button", { class: "button", onclick: () => show(item) }, `See all ${plural(items.length, lone ? "death" : "fight")}`)));
}
