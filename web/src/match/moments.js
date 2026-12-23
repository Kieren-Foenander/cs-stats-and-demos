// The rounds and deaths that mattered most to the player.
import { change, clock, replayLink, table } from "../coach/parts.js";
import { group } from "../insights.js";
import { REASONS, evidence, placeName } from "../reasons.js";
import { h, plural } from "../ui.js";

/** What the player did in a round, the telling parts only. */
function told({ me, clutch, number, match }) {
  const fights = match.fights.filter((fight) => fight.round.number === number);
  const first = fights.find((fight) => fight.opening);
  return [
    clutch && `${clutch.won ? "won" : "lost"} a 1 against ${clutch.against}`,
    me.kills > 0 && plural(me.kills, "kill"),
    first && (first.won ? "got the first kill" : "died first"),
    me.died && !(first && !first.won) && "died",
  ].filter(Boolean).join(", ").replace(/^\w/, (letter) => letter.toUpperCase());
}

export function moments(match) {
  const rounds = match.rounds.filter(({ me, won }) => me && won != null).map((round) => ({ ...round, clutch: round.clutches.find(({ seat }) => seat === match.owner) }));
  const list = (title, chosen) => h("div", {}, h("h3", {}, title), chosen.length ? h("ol", { class: "happened" }, chosen.map((round) => {
    const fights = match.fights.filter((fight) => fight.round.number === round.number && !fight.decided);
    const good = round.me.impact > 0;
    const telling = fights.reduce((a, b) => ((good ? b.moved > a.moved : b.moved < a.moved) ? b : a));
    // A round that went well is watched from its first kill on.
    const from = good ? fights.find(({ won }) => won) : telling;
    return h("li", {}, h("a", { href: replayLink(match, round, Math.min(from.sight ?? from.tick, from.tick)) },
      h("time", { class: "soft" }, `Round ${round.number}`),
      h("span", {}, told(round), h("small", { class: "soft" }, `${round.side} side, round ${round.won ? "won" : "lost"}`)),
      h("span", {}), change(round.me.impact)));
  })) : h("p", { class: "soft" }, "None that stood out."));
  const sorted = [...rounds].sort((a, b) => b.me.impact - a.me.impact);
  return h("div", { class: "two" },
    list("Helped most", sorted.filter(({ me }) => me.impact > 0.1).slice(0, 4)),
    list("Hurt most", sorted.reverse().filter(({ me }) => me.impact < -0.1).slice(0, 4)));
}

export function deathList(match) {
  const deaths = match.fights.filter((fight) => !fight.won);
  if (!deaths.length) return h("p", {}, "You did not die once.");
  const common = group(deaths, ({ me }) => me.signs[0]).filter(({ items }) => items.length > 1).slice(0, 2);
  return [
    common.length > 0 && h("p", { class: "note" }, `Most often: ${common.map(({ name, items }) => `${REASONS[name].short.toLowerCase()} (${items.length} of ${deaths.length})`).join(", ")}.`),
    table([["Round", "left"], ["Why", "left wide"], ["Killed by", "left hide"], ["Where", "left hide"], ["Traded", "left hide"], ["Cost"]], deaths.map((fight) => {
      const { round, me, foe } = fight;
      const [main, ...rest] = me.signs;
      const link = replayLink(match, round, Math.min(fight.sight ?? fight.tick, fight.tick));
      return {
        open: () => (location.hash = link),
        cells: [
          `${round.number}, ${clock(round, fight.tick)}`,
          h("span", { class: "stack" }, h("b", {}, evidence(main, fight)), rest.length > 0 && h("span", { class: "soft" }, rest.map((sign) => evidence(sign, fight)).join(". "))),
          foe ? h("span", { class: "stack" }, match.players[foe.seat].name, h("span", { class: "soft" }, foe.weapon || fight.weapon)) : "",
          placeName(me.place),
          fight.traded ? "Yes" : "No",
          fight.decided ? h("span", { class: "soft" }, "round over") : change(-(fight.before - fight.after)),
        ],
      };
    })),
  ];
}
