// The first thing to see: what to work on now.
import { SECOND, alone, group, habit, pick, priorities, recent, swing } from "../insights.js";
import { REASONS, evidence } from "../reasons.js";
import { glyph } from "../glyphs.js";
import { h, mapName, plural } from "../ui.js";
import { count, fightRow, openEvidence, percent, placesOf, points, replayLink, score, section, table } from "./parts.js";

const often = (rounds, matches) => (matches / rounds >= 1.5 ? `1 round every ${Math.round(matches / rounds)} matches` : `${(rounds / matches).toFixed(1)} rounds a match`);
const show = (item) => openEvidence(REASONS[item.sign].habit, costly(item).map((fight) => fightRow(fight, item.sign)), `${REASONS[item.sign].about} The most costly deaths come first.`);
const costly = ({ items }) => [...items].sort((a, b) => b.cost - a.cost);
const lost = ({ items }) => items.filter((fight) => !fight.won);
const fightLink = (fight) => replayLink(fight.match, fight.round, Math.min(fight.sight ?? fight.tick, fight.tick - SECOND));

/** The costliest habit, for the top of the page: the words, the numbers, and the map it happens on. */
export function worst(picked, filters) {
  const [item] = priorities(picked);
  if (!item) return null;
  const [first] = costly(item).filter((fight) => !fight.won);
  return {
    map: group(lost(item), (fight) => fight.match.map)[0]?.name,
    title: REASONS[item.sign].habit,
    over: `Work on this first. It costs you about ${often(item.rounds, picked.matches.length)}.`,
    more: h("div", { class: "worst" },
      h("div", {},
        versus(item),
        h("div", { class: "actions" },
          first && h("a", { class: "button main", href: fightLink(first) }, glyph("play"), "Watch the worst one"),
          h("button", { class: "button", onclick: () => show(item) }, `All ${plural(item.items.length, item.sign === "alone" ? "death" : "fight")}`))),
      h("div", { class: "worst-words" }, h("h2", {}, "What to do"), h("p", { class: "drill" }, drillOf(item, filters)), facts(item, picked, filters))),
  };
}

/** The same fights with and without the habit, as big as they deserve. */
function versus(item) {
  const [without, withIt, unit] = item.sign === "alone"
    ? [item.near, item.far, ["of deaths traded far from teammates", "with someone near"]]
    : [item.usual, item.winRate, ["of fights won when it happens", "when it does not"]];
  const side = (share, kind, words) => h("div", { class: kind }, h("b", {}, percent(share)), h("i", {}, h("i", { style: { width: percent(share) } })), h("span", {}, words));
  return h("div", { class: "versus-bars" }, side(withIt, "bad", unit[0]), side(without, "good", unit[1]));
}

const drillOf = (item, filters) => REASONS[item.sign].drill(placesOf(lost(item), filters.map));

/** How often it happens, to others and lately. */
function facts(item, picked, filters) {
  const { sign, items } = item;
  const lone = sign === "alone";
  const share = (matches) => {
    const part = pick(matches, { side: filters.side });
    const measured = lone ? alone(part) : habit(sign, part);
    return [measured.items.length, measured.possible.length];
  };
  const trend = recent(picked.matches, share);
  const of = lone ? "deaths" : sign === "moving" ? "long-range rifle fights" : "fights";
  return h("p", { class: "soft" }, `${REASONS[sign].about} It was there in ${count(items.length)} of your ${count(item.possible.length)} ${of}`,
    item.others != null && !lone && sign !== "moving" ? `, or ${percent(item.share)}. For the others in your matches it was ${percent(item.others)}. ` : ". ",
    trend && (trend.change ? `In your last ${trend.newest} matches it was ${percent(trend.now)}, ${trend.change < 0 ? "down" : "up"} from ${percent(trend.before)} before.` : `Your last ${trend.newest} matches were about the same (${percent(trend.now)}).`));
}

export function focus(picked, filters) {
  const found = priorities(picked);
  const matches = picked.matches.length;
  if (!found.length) return [h("p", { class: "lead" }, "There are too few rounds here to pick out a habit. Choose more matches or another map.")];
  // Less than a round in thirty matches is not worth anyone's time.
  const rest = found.slice(3).filter(({ rounds }) => rounds > matches / 30);
  return [
    examples(found[0]),
    found.length > 1 && section("Then these", null, h("ol", { class: "next-habits" }, found.slice(1, 3).map((item) => goal(item, picked, filters)))),
    rest.length > 0 && section("After that", "The same reckoning for the rest. The smaller ones may well be chance.",
      table([["Habit", "left wide"], ["Fights"], ["Won"], ["Won without it"], ["Costs about"]],
        rest.map((item) => ({
          open: () => show(item),
          cells: [REASONS[item.sign].habit, count(item.items.length), item.sign === "alone" ? "" : percent(item.winRate), item.sign === "alone" ? "" : percent(item.usual), often(item.rounds, matches)],
        })))),
    h("details", { class: "how" }, h("summary", {}, "How is this worked out?"),
      h("p", {}, `For each habit, your fights with it are compared to your own fights without it. If you won them as often as the others, you would have won so many more. Winning a fight instead of losing it moves your team's chance to win the round by ${points(swing(picked.fights))} percentage points on average, so the extra wins add up to rounds.`),
      h("p", {}, "That chance comes from every round in your own demos: how often teams won with the same number of players alive, the bomb planted or not, and similar gear. Checked on matches it had not seen, it was right to within a few percent."),
      h("p", {}, "This shows what goes together, not what causes what. Fights with a habit may have been harder for other reasons too. Some habits, like being shot from behind or with a knife out, are mostly noticed because you died, which makes them look worse. So read the order as a hint and trust the replays more.")),
  ];
}

/** The three deaths that cost the most, to go and look at. */
const examples = (item) => h("ul", { class: "examples" }, costly(item).filter((fight) => !fight.won).slice(0, 3).map((fight) =>
  h("li", {}, h("a", { href: fightLink(fight) }, h("span", { class: "example-play" }, glyph("play")),
    h("span", {}, h("b", {}, `${mapName(fight.match.map)} ${score(fight.match)}, round ${fight.round.number}`), h("span", { class: "soft" }, evidence(item.sign, fight)))))));

function goal(item, picked, filters) {
  return h("li", {},
    h("h3", {}, REASONS[item.sign].habit),
    h("p", { class: "costs" }, `Costs you about ${often(item.rounds, picked.matches.length)}`),
    versus(item),
    h("p", { class: "drill" }, drillOf(item, filters)),
    facts(item, picked, filters),
    examples(item),
    h("button", { class: "button", onclick: () => show(item) }, `All ${plural(item.items.length, item.sign === "alone" ? "death" : "fight")}`));
}
