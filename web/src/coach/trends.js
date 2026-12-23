// How things change from match to match.
import { FEW, has, mean, rate, sum } from "../insights.js";
import { REASONS } from "../reasons.js";
import { h, mapName, when } from "../ui.js";
import { count, hint, percent, score, section } from "./parts.js";
import { shape } from "./picture.js";

/** Matches the line is averaged over. */
const SPAN = 10;
const PREMIER = 11;

export function trends(picked) {
  const { matches, side } = picked;
  if (matches.length < 3) return [h("p", {}, "Three matches or more are needed to show a change.")];
  const own = (items) => (side ? items.filter((item) => item.round.side === side) : items);
  const rounds = (match) => match.rounds.filter((round) => round.me && (!side || round.side === side));
  const fights = (match) => own(match.fights.filter((fight) => fight.foe));
  const deaths = (match) => fights(match).filter((fight) => !fight.won);
  const share = (items, test) => (items.length ? { value: rate(items, test), weight: items.length } : null);
  const average = (items, value) => (items.length ? { value: mean(items, value), weight: items.length } : null);
  const habitChart = (sign) => [REASONS[sign].short, "of your fights. Lower is better.", (match) => share(fights(match), has(sign)), percent];
  return [
    rating(matches),
    section("How you play", `Each dot is a match, green when won and red when lost. The line is the average over the last ${SPAN} matches.`,
      h("div", { class: "charts" }, [
        ["Damage per round", "to enemies' health", (match) => average(rounds(match), (round) => round.me.damage), (value) => value.toFixed(0)],
        ["KAST", "of rounds with a kill, assist, survival or trade", (match) => share(rounds(match), (round) => round.me.kast), percent],
        ["Fights won", "of all your kills and deaths", (match) => share(fights(match), (fight) => fight.won), percent],
        ["Rounds gained", "your kills less your deaths, in chance to win each round", (match) => average(rounds(match), (round) => round.impact), (value) => `${value < 0 ? "−" : "+"}${Math.abs(value * 100).toFixed(1)}%`],
        ["Deaths traded", "of your deaths", (match) => share(deaths(match), (death) => death.traded), percent],
        ["Grenades thrown", "per round", (match) => average(rounds(match), (round) => round.me.threw.length), (value) => value.toFixed(1)],
      ].map((chart) => line(matches, ...chart)))),
    section("Your habits", "The disadvantages from the first page, match by match.",
      h("div", { class: "charts" }, [
        habitChart("crosshairOff"), habitChart("unseen"), habitChart("hurt"), habitChart("handsFull"), habitChart("outnumbered"),
        ["Nobody near", "of your deaths, 20 metres or more from a teammate. Lower is better.", (match) => share(deaths(match).filter((death) => death.me.mates > 0), has("alone")), percent],
      ].map((chart) => line(matches, ...chart)))),
  ];
}

/** Dots per match and their running average, weighted by how much each had. */
function line(matches, title, unit, measure, format) {
  const [width, height, pad] = [340, 120, 8];
  const found = matches.map((match) => ({ match, ...measure(match) })).filter(({ weight }) => weight);
  if (found.length < 3) return h("figure", {}, h("figcaption", {}, h("b", {}, title), h("span", { class: "soft" }, "Too few matches")));
  const smooth = found.map((_, index) => {
    const span = found.slice(Math.max(0, index - SPAN + 1), index + 1);
    return sum(span, ({ value, weight }) => value * weight) / sum(span, ({ weight }) => weight);
  });
  // Single matches can be extreme; they sit on the edge instead of flattening the rest.
  const sorted = found.map(({ value }) => value).sort((a, b) => a - b);
  const at = (part) => sorted[Math.round(part * (sorted.length - 1))];
  const [low, high] = [Math.min(at(0.04), ...smooth), Math.max(at(0.96), ...smooth)];
  const x = (index) => pad + (index / (found.length - 1)) * (width - 2 * pad - 38);
  const y = (value) => height - pad - ((Math.min(high, Math.max(low, value)) - low) / (high - low || 1)) * (height - 2 * pad);
  const svg = shape("svg", { viewBox: `0 0 ${width} ${height}`, role: "group", "aria-label": title },
    ...found.map(({ match, value }, index) => dot(match, x(index), y(value), `${title}: ${format(value)}`)),
    // The first few averages are of too little to draw.
    shape("polyline", { points: smooth.map((value, index) => `${x(index)},${y(value)}`).slice(Math.min(4, found.length - 2)).join(" "), fill: "none", stroke: "#e9e7e1", "stroke-width": 2, "stroke-linejoin": "round", "pointer-events": "none" }),
    ...[[high, 14], [low, height - 6]].map(([value, y]) => Object.assign(shape("text", { x: width - 4, y, "text-anchor": "end", fill: "#7a8086", "font-size": 11 }), { textContent: format(value) })));
  const before = found.length >= SPAN + 5 ? smooth[found.length - SPAN - 1] : null;
  return h("figure", {},
    h("figcaption", {}, h("b", {}, title), h("span", { class: "soft" }, unit)),
    h("p", { class: "now" }, h("b", { class: "num" }, format(smooth.at(-1))), h("span", { class: "soft" }, before == null ? `last ${Math.min(SPAN, found.length)} matches` : `last ${SPAN} matches, ${format(before)} in the ${SPAN} before`)),
    svg);
}

function dot(match, cx, cy, words) {
  const result = match.report?.stats.result;
  const mark = shape("circle", { cx, cy, r: 4, fill: result === "W" ? "#7fd15f" : result === "L" ? "#ee6a58" : "#8c939b", opacity: 0.7, tabindex: 0, role: "link", "aria-label": words });
  const go = () => (location.hash = `#/match/${match.id}`);
  mark.addEventListener("click", go);
  mark.addEventListener("keydown", (event) => event.key === "Enter" && go());
  return hint(mark, `${words}\n${mapName(match.map)} ${score(match)}, fetched ${match.report ? when(match.report.playedAt) : ""}`);
}

/** Premier rating after each match, read from the end of each demo. */
function rating(matches) {
  const ranked = matches.filter(({ rank }) => rank?.kind === PREMIER && rank.after > 0);
  if (ranked.length < 3) return null;
  const [width, height, left, pad] = [1072, 220, 56, 12];
  const values = ranked.map(({ rank }) => rank.after);
  const [low, high] = [Math.floor(Math.min(...values) / 500) * 500, Math.ceil(Math.max(...values) / 500) * 500];
  const x = (index) => left + (index / (ranked.length - 1)) * (width - left - pad);
  const y = (value) => height - pad - ((value - low) / (high - low)) * (height - 2 * pad);
  const marks = [];
  for (let value = low; value <= high; value += high - low > 2500 ? 1000 : 500) {
    marks.push(shape("line", { x1: left, x2: width, y1: y(value), y2: y(value), stroke: "#262a2f" }), Object.assign(shape("text", { x: left - 8, y: y(value) + 4, "text-anchor": "end", fill: "#7a8086", "font-size": 12 }), { textContent: count(value) }));
  }
  const [first, last] = [ranked[0].rank.before, values.at(-1)];
  const best = Math.max(...values);
  return section("Premier rating", `${count(last)} now, ${count(Math.abs(last - first))} ${last < first ? "below" : "above"} where these matches began. The best was ${count(best)}. Pick a dot to open the match.${ranked.length < FEW ? " Few matches, so read it loosely." : ""}`,
    shape("svg", { viewBox: `0 0 ${width} ${height}`, class: "rating", role: "group", "aria-label": "Premier rating after each match" }, ...marks,
      shape("polyline", { points: values.map((value, index) => `${x(index)},${y(value)}`).join(" "), fill: "none", stroke: "#e9e7e1", "stroke-width": 2, "stroke-linejoin": "round" }),
      ...ranked.map((match, index) => dot(match, x(index), y(match.rank.after), `${count(match.rank.after)}, ${match.rank.after >= match.rank.before ? "+" : "−"}${Math.abs(match.rank.after - match.rank.before)}`))));
}
