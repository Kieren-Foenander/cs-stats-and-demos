import { api, figure, h, mapName, resultClass, when } from "../ui.js";

export async function historyPage() {
  document.title = "omarCS";
  const { matches } = await api("matches");
  let map = null;
  const page = h("main", { class: "page" });
  const maps = [...new Set(matches.map((match) => match.map))].sort();
  const render = () => {
    const shown = matches.filter((match) => !map || match.map === map);
    const wins = shown.filter((match) => match.stats.result === "W").length;
    const average = (key) => shown.reduce((sum, match) => sum + match.stats[key], 0) / (shown.length || 1);
    page.replaceChildren(
      h("div", { class: "top" }, h("h1", {}, "Matches"), h("span", { class: "soft" }, `${shown.length} played, ${wins} won. Pick one to see its rounds and duels.`), h("a", { class: "aside", href: "#/steam" }, "Get matches from Steam"), h("a", { class: "button strong", href: "#/coach" }, "What to work on")),
      h("div", { class: "figures" },
        figure(average("rating").toFixed(2), "average rating"),
        figure(average("adr").toFixed(0), "damage per round"),
        figure(`${average("headshotPercent").toFixed(0)}%`, "headshot kills"),
        figure(`${average("kast").toFixed(0)}%`, "KAST")),
      h("p", { class: "note" }, "Rating in each match, oldest to newest. Green is a win, red a loss, and the line is your ten-match average."),
      trend([...shown].reverse()),
      h("div", { class: "filters", role: "group", "aria-label": "Map" },
        [null, ...maps].map((name) =>
          h("button", { "aria-pressed": String(map === name), onclick: () => { map = name; render(); } }, name ? mapName(name) : "All maps"))),
      h("div", { class: "scroll" }, h("table", {},
        h("thead", {}, h("tr", {}, ["Map", "Score", "K", "D", "A", "Rating", "ADR", "HS", "Played"].map((label) => h("th", {}, label)))),
        h("tbody", {}, shown.map((match) => {
          const { stats } = match;
          const link = `#/match/${match.id}`;
          return h("tr", { onclick: () => (location.hash = link) },
            h("td", {}, h("a", { href: link }, mapName(match.map))),
            h("td", { class: `num ${resultClass(stats.result)}` }, `${stats.roundsFor}:${stats.roundsAgainst}`),
            [stats.kills, stats.deaths, stats.assists, stats.rating.toFixed(2), stats.adr.toFixed(0), `${stats.headshotPercent.toFixed(0)}%`]
              .map((value) => h("td", { class: "num" }, String(value))),
            h("td", { class: "soft" }, when(match.playedAt)));
        })))),
    );
  };
  render();
  return page;
}

/** Rating per match with its ten-match average. */
function trend(matches) {
  const [width, height, low, high] = [1072, 120, 0.3, 2];
  const x = (index) => 4 + (index / Math.max(1, matches.length - 1)) * (width - 8);
  const y = (rating) => height - 8 - ((Math.min(high, Math.max(low, rating)) - low) / (high - low)) * (height - 16);
  const smooth = matches.map((_, index) => {
    const recent = matches.slice(Math.max(0, index - 9), index + 1);
    return recent.reduce((sum, match) => sum + match.stats.rating, 0) / recent.length;
  });
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const shape = (tag, attributes) => {
    const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    svg.append(node);
    return node;
  };
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("class", "trend");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "Rating per match, with the ten-match average as a line");
  shape("line", { x1: 0, x2: width, y1: y(1), y2: y(1), stroke: "#31363c" });
  matches.forEach((match, index) => {
    const dot = shape("circle", { cx: x(index), cy: y(match.stats.rating), r: 3.5, fill: match.stats.result === "W" ? "#7fd15f" : match.stats.result === "L" ? "#ee6a58" : "#8c939b", opacity: 0.75 });
    const title = document.createElementNS("http://www.w3.org/2000/svg", "title");
    title.textContent = `${mapName(match.map)}, ${when(match.playedAt)}: ${match.stats.rating.toFixed(2)}`;
    dot.append(title);
  });
  if (matches.length > 1) shape("polyline", { points: smooth.map((rating, index) => `${x(index)},${y(rating)}`).join(" "), fill: "none", stroke: "#e9e7e1", "stroke-width": 2, "stroke-linejoin": "round" });
  return svg;
}
