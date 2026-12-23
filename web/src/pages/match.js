import { VERDICTS } from "../body.js";
import { api, figure, h, mapName, metres, resultClass, when } from "../ui.js";
import { headline, matchup, played, verdictKey } from "../words.js";

export async function matchPage(id) {
  const [match, data] = await Promise.all([api(`matches/${id}`), api(`matches/${id}/duels`)]);
  const { stats } = match;
  document.title = `${mapName(match.map)} ${stats.roundsFor}:${stats.roundsAgainst} · omarCS`;
  const names = new Map(data.players.map((player) => [player.steamId, player.name]));
  const mine = data.duels.flatMap((duel) => duel.shots.filter((shot) => shot.shooter === data.player));
  const list = h("div", {});
  const filter = h("div", { class: "filters", role: "group", "aria-label": "Which duels" });
  let everything = false;

  function render() {
    const shown = data.duels.filter((duel) => played(duel) && (everything || duel.outcome !== "open"));
    filter.replaceChildren(...[[false, "Kills and deaths"], [true, "Every exchange of fire"]].map(([all, label]) =>
      h("button", { "aria-pressed": String(everything === all), onclick: () => { everything = all; render(); } }, label)));
    const rounds = [...new Set(shown.map((duel) => duel.round))];
    list.replaceChildren(...rounds.map((round) =>
      h("section", { class: "round" }, h("h3", {}, `Round ${round}`),
        h("div", {}, shown.filter((duel) => duel.round === round).map((duel) =>
          h("a", { class: "duel", href: `#/match/${id}/duel/${duel.id}` },
            h("b", { class: duel.outcome === "won" ? "won" : duel.outcome === "lost" ? "lost" : "soft" }, headline(duel, names.get(duel.enemy) ?? "Unknown")),
            h("span", { class: "soft hide" }, `${matchup(duel)}, ${metres(duel.distance)}`),
            h("span", { class: "soft hide" }, duel.mine.shots ? `You hit ${duel.mine.hits} of ${duel.mine.shots}` : "You didn't shoot"),
            h("span", { class: "watch" }, "Watch"))))))); 
  }
  render();

  return h("main", { class: "page" },
    h("nav", { class: "crumbs" }, h("a", { href: "#/" }, "Matches"), h("span", {}, mapName(match.map))),
    h("div", { class: "top" },
      h("h1", {}, mapName(match.map)),
      h("span", { class: `num ${resultClass(stats.result)}` }, `${{ W: "Won", L: "Lost" }[stats.result] ?? "Tied"} ${stats.roundsFor}:${stats.roundsAgainst}`),
      h("span", { class: "soft" }, when(match.playedAt))),
    h("div", { class: "figures" },
      figure(stats.rating.toFixed(2), "rating"),
      figure(stats.kills, "kills"),
      figure(stats.deaths, "deaths"),
      figure(stats.assists, "assists"),
      figure(stats.adr.toFixed(0), "damage per round")),
    h("h2", {}, "Duels"),
    h("p", { class: "note" }, "Pick one to watch it play back and see where every bullet went."),
    filter, list,
    mine.length > 0 && [
      h("h2", { class: "later" }, `All ${mine.length} bullets you fired at someone`),
      h("div", { class: "split" }, Object.entries(VERDICTS).map(([key, { color, label }]) => {
        const count = mine.filter((shot) => shot.verdict === key).length;
        return count > 0 && h("i", { title: label, style: { background: color, flexGrow: String(count) } });
      })),
      verdictKey(mine, true),
    ]);
}
