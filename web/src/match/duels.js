// Every exchange of fire in the match, to watch bullet by bullet.
import { VERDICTS } from "../body.js";
import { icon, iconNamed } from "../items.js";
import { h, metres } from "../ui.js";
import { bullets, headline, matchup, played, verdictKey } from "../words.js";

export function duelList(id, data) {
  const names = new Map(data.players.map((player) => [player.steamId, player.name]));
  const mine = data.duels.flatMap((duel) => duel.shots.filter((shot) => shot.shooter === data.player));
  const list = h("div", { class: "duels" });
  const filter = h("div", { class: "segments", role: "group", "aria-label": "Which duels" });
  let everything = false;

  function render() {
    const shown = data.duels.filter((duel) => played(duel) && (everything || duel.outcome !== "open"));
    filter.replaceChildren(...[[false, "Kills and deaths"], [true, "Every exchange of fire"]].map(([all, label]) =>
      h("button", { "aria-pressed": String(everything === all), onclick: () => { everything = all; render(); } }, label)));
    list.replaceChildren(...shown.map((duel, index) => tile(id, duel, data.player, names.get(duel.enemy) ?? "Unknown", shown[index - 1]?.round !== duel.round)));
  }
  render();
  return [
    mine.length > 0 && h("div", { class: "all-bullets" },
      h("p", { class: "note" }, `Where all ${mine.length} bullets you fired at someone went. Pick a duel to see each one.`),
      h("div", { class: "split" }, Object.entries(VERDICTS).map(([key, { color, label }]) => {
        const count = mine.filter((shot) => shot.verdict === key).length;
        return count > 0 && h("i", { title: label, style: { background: color, flexGrow: String(count) } });
      })),
      verdictKey(mine, true)),
    filter, list,
  ];
}

/** Both guns and every bullet, the player's above the enemy's. The first of a round says which round. */
function tile(id, duel, me, enemy, first) {
  const side = (mine) => duel.shots.filter((shot) => (shot.shooter === me) === mine);
  const gun = (name, whose) => (name ? icon(iconNamed(name), `${whose} ${name}`) : h("span", {}));
  return h("a", { class: `duel ${{ won: "won", lost: "lost" }[duel.outcome] ?? "soft"}`, href: `#/match/${id}/duel/${duel.id}`, title: `${matchup(duel)}, ${metres(duel.distance)}` },
    h("span", { class: `duel-round ${first ? "" : "same"}` }, h("small", {}, "Round"), duel.round),
    h("b", {}, headline(duel, enemy)), h("span", { class: "duel-far" }, metres(duel.distance)),
    h("span", { class: "duel-side" }, gun(duel.weapon, "Your"), bullets(side(true)), h("span", { class: "duel-hits" }, duel.mine.shots ? `${duel.mine.hits} of ${duel.mine.shots}` : "didn't shoot")),
    h("span", { class: "duel-side" }, gun(duel.enemyWeapon, "Their"), bullets(side(false)), h("span", { class: "duel-hits" }, duel.theirs.shots ? `${duel.theirs.hits} of ${duel.theirs.shots}` : "didn't shoot")));
}
