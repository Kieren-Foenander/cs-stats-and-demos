// Home: the last match, the best moments lately, and every match by day.
import { plot, running } from "../charts.js";
import { momentCard, momentName, reel } from "../films.js";
import { canMakeMovies, movieFor } from "../movies.js";
import { api, art, badge, day, gauge, h, mapName, plural, premier, premierOf, resultClass, signed, tone, viewOf, when, word } from "../ui.js";

/** Matches that make up "lately". */
const LATELY = 10;
const FORM = 20;
/** A moment this good is worth showing again. */
const GOOD = 55;
/** Matches to list before asking for more. */
const PAGE = 24;
/** What was chosen, for coming back from a match. */
const kept = { map: null, all: false };
const average = (matches, key) => matches.reduce((sum, match) => sum + match.stats[key], 0) / (matches.length || 1);
const wins = (matches) => matches.filter(({ stats }) => stats.result === "W").length;
/** Two matches in a row on one map show other parts of its picture. */
const CROPS = [22, 32, 42, 50];
const link = (match) => `#/match/${match.id}`;

export async function historyPage() {
  document.title = "CS Stats & Demos";
  const { matches } = await api("matches");
  if (!matches.length) return nothing();
  return h("main", { class: "home" }, lastMatch(matches), moments(matches), rating(matches), everything(matches));
}

function nothing() {
  return h("main", {}, h("section", { class: "hero tall" }, art("de_mirage", { view: 1, eager: true }),
    h("div", { class: "wrap" }, h("h1", {}, "No matches yet"), h("p", { class: "lead" }, "Sign in to Steam once and CS Stats & Demos gets your matches of the last few weeks."), h("div", { class: "actions" }, h("a", { class: "button strong", href: "#/steam" }, "Get matches from Steam")))));
}

function lastMatch(matches) {
  const [match] = matches;
  const { stats, map } = match;
  const rank = premierOf(match.rank);
  const best = [...match.highlights].sort((a, b) => b.score - a.score)[0];
  return h("section", { class: "hero" },
    art(map, { eager: true }),
    h("div", { class: "wrap hero-split" },
      h("div", {},
        h("p", { class: "over" }, `Last match, ${day(match.playedAt)}`),
        h("h1", { class: "versus" }, h("a", { href: link(match) }, mapName(map)), h("span", { class: `score ${resultClass(stats.result)}` }, `${stats.roundsFor}:${stats.roundsAgainst}`)),
        h("dl", { class: "line-up" }, [["Kills", stats.kills], ["Deaths", stats.deaths], ["Assists", stats.assists], ["Rating", stats.rating.toFixed(2)], ["Damage a round", stats.adr.toFixed(0)]].map(([label, value]) => h("div", {}, h("dt", {}, label), h("dd", {}, value)))),
        h("div", { class: "actions" },
          h("a", { class: "button strong", href: link(match) }, "Open the match"),
          best && best.score >= GOOD && h("a", { class: "button", href: `#/match/${match.id}/round/${best.round}/${best.startTick}` }, `Watch your ${momentName(best).toLowerCase().replace("awp", "AWP").replace(/(\d)k/, "$1K")}`),
          rank && h("span", { class: "rank" }, premier(rank.after), rank.moved !== null && h("b", { class: tone(rank.moved) }, signed(rank.moved))))),
      form(matches)));
}

/** The matches lately as bars that grow away from an average rating. */
function form(matches) {
  const lately = matches.slice(0, LATELY);
  const before = matches.slice(LATELY, 2 * LATELY);
  const now = average(lately, "rating");
  const gap = now - average(before, "rating");
  const change = Math.abs(gap) < 0.02 ? "the same as" : `${Math.abs(gap).toFixed(2)} ${gap > 0 ? "up on" : "down on"}`;
  return h("div", { class: "form" },
    h("div", { class: "form-words" },
      h("div", { class: "big" }, h("b", {}, `${wins(lately)} of ${lately.length}`), h("span", {}, "won lately")),
      h("div", { class: "big" }, h("b", {}, now.toFixed(2)), h("span", {}, before.length ? `rating, ${change} the ${before.length} before` : "rating"))),
    ratingBars(matches.slice(0, FORM), `Your rating in the last ${FORM} matches`));
}

/** Newest first in, oldest first out, as time runs. */
function ratingBars(matches, label, line = false) {
  const items = [...matches].reverse();
  return plot({
    base: 1, low: 0.3, high: 2, label, marks: [[1, "1.00"]], kind: line ? "wide" : "short",
    line: line ? running(items.map(({ stats }) => stats.rating)) : null,
    items: items.map((match) => ({ value: match.stats.rating, tone: resultClass(match.stats.result), href: link(match), words: `${match.stats.rating.toFixed(2)} on ${mapName(match.map)}\n${word(match.stats.result)} ${match.stats.roundsFor}:${match.stats.roundsAgainst}, ${when(match.playedAt)}` })),
  });
}

/** The best of the newest matches first, then the best of all. */
function moments(matches) {
  const all = matches.flatMap((match, age) => match.highlights.map((moment) => ({ match, moment, worth: moment.score - age * 1.6 })));
  const best = all.sort((a, b) => b.worth - a.worth).slice(0, 10);
  if (!best.length) return null;
  return h("section", { class: "wrap band" },
    h("div", { class: "section-head" }, h("h2", {}, "Best moments lately"), canMakeMovies() && h("a", { class: "more", href: "#/movies" }, "All of them")),
    reel(best.map(({ match, moment }) => momentCard(match, moment, { movie: movieFor(match, moment) })), "Best moments"));
}

/** Premier after each match, as one line over the whole width. */
function rating(matches) {
  const ranked = matches.map((match) => ({ match, rank: premierOf(match.rank) })).filter(({ rank }) => rank).reverse();
  if (ranked.length < 3) return null;
  const values = ranked.map(({ rank }) => rank.after);
  const [now, peak] = [values.at(-1), Math.max(...values)];
  const [low, high] = [Math.floor(Math.min(...values) / 500) * 500, Math.ceil(peak / 500) * 500];
  const step = high - low > 2500 ? 1000 : 500;
  const marks = [];
  for (let value = low + step; value <= high; value += step) marks.push([value, value.toLocaleString("en")]);
  const start = ranked[0].rank.before || values[0];
  return h("section", { class: "wrap band premier-band" },
    h("div", { class: "premier-words" },
      h("h2", {}, "Premier"), premier(now),
      h("p", {}, now === start ? "Right where you started. " : h("span", {}, h("b", { class: tone(now - start) }, signed(now - start)), ` since ${when(ranked[0].match.playedAt)}. `), now === peak ? "This is your best so far." : `Your best was ${peak.toLocaleString("en")}, ${(peak - now).toLocaleString("en")} above now.`)),
    plot({
      low, high, marks, line: values, kind: "tall", label: `Premier rating after each of ${ranked.length} matches`,
      items: ranked.map(({ match, rank }, index) => ({ value: rank.after, tone: index === ranked.length - 1 ? "now" : resultClass(match.stats.result), href: link(match), words: `${rank.after.toLocaleString("en")}${rank.moved === null ? "" : ` (${signed(rank.moved)})`}\n${mapName(match.map)} ${match.stats.roundsFor}:${match.stats.roundsAgainst}, ${when(match.playedAt)}` })),
    }));
}

/** Every match by day, or those on one map. */
function everything(matches) {
  const box = h("div", {});
  const names = [...new Set(matches.map((match) => match.map))].map((name) => [name, matches.filter((match) => match.map === name)]).sort((a, b) => b[1].length - a[1].length);
  const rail = h("div", { class: "map-rail", role: "group", "aria-label": "Show one map" });
  const render = () => {
    const { map } = kept;
    const shown = matches.filter((match) => !map || match.map === map);
    rail.replaceChildren(
      h("button", { class: "map-tile all", "aria-pressed": String(!map), onclick: () => choose(null) }, h("b", {}, "All maps"), h("span", {}, `${matches.length} played`)),
      ...names.map(([name, played]) => h("button", { class: "map-tile", "aria-pressed": String(map === name), onclick: () => choose(kept.map === name ? null : name) },
        art(name, { height: 360 }), h("b", {}, mapName(name)), h("span", {}, `${wins(played)} of ${played.length} won`))));
    const days = byDay(shown);
    let count = 0;
    // Whole days only, so the sums beside them stay true.
    const listed = kept.all ? days : days.filter(([, played]) => (count += played.length) - played.length < PAGE);
    const left = shown.length - listed.reduce((sum, [, played]) => sum + played.length, 0);
    box.replaceChildren(
      h("div", { class: "figures" }, [
        [`${wins(shown)} of ${shown.length}`, "won"], [average(shown, "rating").toFixed(2), "rating"], [average(shown, "adr").toFixed(0), "damage a round"],
        [`${average(shown, "headshotPercent").toFixed(0)}%`, "headshot kills"], [`${average(shown, "kast").toFixed(0)}%`, "KAST"],
      ].map(([value, label]) => h("div", {}, h("b", {}, value), h("span", {}, label)))),
      ratingBars(shown, "Rating in each match, oldest first, with the average over ten", true),
      h("p", { class: "note chart-note" }, "Your rating in each match, oldest first. Up from the line is better than average. The curve is the average over ten matches."),
      h("div", { class: "match-row row-head", "aria-hidden": "true" }, h("span", {}), h("span", {}), h("span", { class: "row-map" }), h("span", { class: "row-score" }), h("span", { class: "row-result" }), h("span", { class: "row-kda" }, ["K", "D", "A"].map((label) => h("span", {}, label))), h("span", {}, "Rating"), h("span", { class: "row-adr" }, "Damage"), h("span", { class: "row-best" }, "Best moment"), h("span", { class: "row-moved" }, "Premier")),
      h("div", { class: "days" }, listed.map(([title, played]) => dayOf(title, played))),
      left > 0 ? h("button", { class: "button", onclick: () => { kept.all = true; render(); } }, `Show ${left} older ${left === 1 ? "match" : "matches"}`) : "");
  };
  const choose = (name) => {
    Object.assign(kept, { map: name, all: false });
    render();
  };
  render();
  return h("section", { class: "wrap band" }, h("div", { class: "section-head" }, h("h2", {}, "Matches")), rail, box);
}

function byDay(matches) {
  const days = new Map();
  for (const match of matches) {
    const title = day(match.playedAt);
    if (!days.has(title)) days.set(title, []);
    days.get(title).push(match);
  }
  return [...days];
}

function dayOf(title, matches) {
  const moved = matches.map(({ rank }) => premierOf(rank)?.moved).filter((value) => value != null);
  const total = moved.reduce((sum, value) => sum + value, 0);
  const lost = matches.filter(({ stats }) => stats.result === "L").length;
  return h("section", { class: "day" },
    h("header", {}, h("h3", {}, title), h("p", {}, [wins(matches) && `${wins(matches)} won`, lost && `${lost} lost`, matches.length - wins(matches) - lost && `${matches.length - wins(matches) - lost} tied`].filter(Boolean).join(", ")), moved.length > 0 && h("p", { class: `day-moved ${tone(total)}`, title: "Premier rating over the day" }, signed(total))),
    matches.map(matchRow));
}

function matchRow(match) {
  const { stats, map } = match;
  const rank = premierOf(match.rank);
  const best = [...match.highlights].filter(({ score }) => score >= 60).sort((a, b) => b.score - a.score)[0];
  return h("a", { class: `match-row ${resultClass(stats.result)}`, href: link(match), "aria-label": `${mapName(map)}, ${word(stats.result)} ${stats.roundsFor} to ${stats.roundsAgainst}, ${plural(stats.kills, "kill")}, rating ${stats.rating.toFixed(2)}` },
    h("span", { class: "row-art", style: { "--crop": `${CROPS[viewOf(match.id) - 1]}%` } }, art(map, { height: 360 })),
    badge(map),
    h("b", { class: "row-map" }, mapName(map)),
    h("span", { class: "row-score" }, h("b", {}, stats.roundsFor), h("i", {}, ":"), h("span", {}, stats.roundsAgainst)),
    h("span", { class: "row-result" }, word(stats.result)),
    h("span", { class: "row-kda" }, [stats.kills, stats.deaths, stats.assists].map((value) => h("span", {}, value))),
    gauge(stats.rating),
    h("span", { class: "row-adr" }, stats.adr.toFixed(0)),
    h("span", { class: "row-best" }, best && h("em", { class: best.kills >= 5 ? "ace" : "" }, momentName(best))),
    h("span", { class: `row-moved ${rank?.moved ? tone(rank.moved) : "soft"}` }, rank ? h("b", {}, rank.moved === null ? "" : signed(rank.moved)) : "", rank && h("small", {}, rank.after.toLocaleString("en"))));
}
