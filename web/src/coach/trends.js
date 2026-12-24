// How things change from match to match.
import { FEW, has, mean, rate, sum } from "../insights.js";
import { REASONS } from "../reasons.js";
import { plot } from "../charts.js";
import { h, mapName, premierOf, resultClass, when } from "../ui.js";
import { count, percent, score, section } from "./parts.js";

/** Matches the line is averaged over. */
const SPAN = 10;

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

const words = (match, first) => `${first}\n${mapName(match.map)} ${score(match)}${match.report ? `, ${when(match.report.playedAt)}` : ""}`;
const dot = (match, value, first) => ({ value, tone: resultClass(match.report?.stats.result), href: `#/match/${match.id}`, words: words(match, first) });

/** Dots per match and their running average, weighted by how much each had. */
function line(matches, title, unit, measure, format) {
  const found = matches.map((match) => ({ match, ...measure(match) })).filter(({ weight }) => weight);
  const about = h("figcaption", {}, h("b", {}, title), h("span", { class: "soft" }, found.length < 3 ? "Too few matches" : unit));
  if (found.length < 3) return h("figure", {}, about);
  const smooth = found.map((_, index) => {
    const span = found.slice(Math.max(0, index - SPAN + 1), index + 1);
    return sum(span, ({ value, weight }) => value * weight) / sum(span, ({ weight }) => weight);
  });
  // Single matches can be extreme; they sit on the edge instead of flattening the rest.
  const sorted = found.map(({ value }) => value).sort((a, b) => a - b);
  const at = (part) => sorted[Math.round(part * (sorted.length - 1))];
  const [low, high] = [Math.min(at(0.04), ...smooth), Math.max(at(0.96), ...smooth)];
  const before = found.length >= SPAN + 5 ? smooth[found.length - SPAN - 1] : null;
  return h("figure", {}, about,
    h("p", { class: "now-value" }, h("b", {}, format(smooth.at(-1))), h("span", { class: "soft" }, before == null ? `last ${Math.min(SPAN, found.length)} matches` : `last ${SPAN} matches, ${format(before)} in the ${SPAN} before`)),
    plot({
      low, high, keys: true, label: title, kind: "small", marks: [[high, format(high)], [low, format(low)]],
      // The first few averages are of too little to draw.
      line: smooth.map((value, index) => (index < Math.min(4, found.length - 2) ? null : value)),
      items: found.map(({ match, value }) => dot(match, value, `${title}: ${format(value)}`)),
    }));
}

/** Premier rating after each match, read from the end of each demo. */
function rating(matches) {
  const ranked = matches.map((match) => ({ match, rank: premierOf(match.rank) })).filter(({ rank }) => rank);
  if (ranked.length < 3) return null;
  const values = ranked.map(({ rank }) => rank.after);
  const [low, high] = [Math.floor(Math.min(...values) / 500) * 500, Math.ceil(Math.max(...values) / 500) * 500];
  const step = high - low > 2500 ? 1000 : 500;
  const marks = Array.from({ length: Math.floor((high - low) / step) }, (_, index) => [low + (index + 1) * step, count(low + (index + 1) * step)]);
  const [first, last] = [ranked[0].rank.before, values.at(-1)];
  return section("Premier rating", `${count(last)} now, ${count(Math.abs(last - first))} ${last < first ? "below" : "above"} where these matches began. The best was ${count(Math.max(...values))}. Pick a dot to open the match.${ranked.length < FEW ? " Few matches, so read it loosely." : ""}`,
    plot({
      low, high, marks, line: values, keys: true, kind: "tall", label: "Premier rating after each match",
      items: ranked.map(({ match, rank }) => dot(match, rank.after, `${count(rank.after)}, ${rank.after >= rank.before ? "+" : "−"}${Math.abs(rank.after - rank.before)}`)),
    }));
}
