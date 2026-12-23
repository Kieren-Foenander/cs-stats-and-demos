// Every exchange of fire in the match, to watch bullet by bullet.
import { VERDICTS } from "../body.js";
import { h, metres } from "../ui.js";
import { headline, matchup, played, verdictKey } from "../words.js";

export function duelList(id, data) {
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
  return [
    mine.length > 0 && h("div", {},
      h("p", { class: "note" }, `Where all ${mine.length} bullets you fired at someone went. Pick a duel to see each one.`),
      h("div", { class: "split" }, Object.entries(VERDICTS).map(([key, { color, label }]) => {
        const count = mine.filter((shot) => shot.verdict === key).length;
        return count > 0 && h("i", { title: label, style: { background: color, flexGrow: String(count) } });
      })),
      verdictKey(mine, true)),
    filter, list,
  ];
}
