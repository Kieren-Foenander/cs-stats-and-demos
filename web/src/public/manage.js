// What can be done with a match that is kept in this browser: see it as someone
// else who played, or take it out again.
import { matchPage } from "../pages/match.js";
import { h, plural } from "../ui.js";
import { playersOf, removeMatch, seeAs } from "./site.js";

/** Both teams, best player first, as buttons that `pick` someone. */
export function lineup(players, pick, current = null) {
  const teams = new Map();
  for (const player of players) teams.set(player.won, [...(teams.get(player.won) ?? []), player]);
  return h("div", { class: "who" }, [...teams.values()].map((team) => h("div", {}, team.toSorted((a, b) => b.rating - a.rating).map((player) =>
    h("button", { class: "who-player", "aria-pressed": String(player.steamId === current), onclick: () => pick(player.steamId) },
      h("b", {}, player.name), h("span", {}, `${player.kills} / ${player.deaths}`), h("span", { class: "soft" }, player.rating.toFixed(2)))))));
}

export async function ownMatchPage(id) {
  const [page, about] = await Promise.all([matchPage(id), playersOf(id)]);
  if (!about) return page;
  const box = h("section", { class: "wrap manage", "aria-live": "polite" });
  const show = (...parts) => box.replaceChildren(...parts);
  const button = (words, act, look = "button") => h("button", { class: look, onclick: act }, words);
  const attempt = (act) => act().catch(({ message }) => show(h("p", { class: "problem", role: "alert" }, message), button("Back", idle)));

  const idle = () => show(h("div", { class: "actions" }, button("See it as someone else", choose), button("Remove this match", sure)));
  const choose = () => show(h("p", { class: "soft" }, `${plural(about.players.length, "player")} were in this match.`), lineup(about.players, (player) => attempt(async () => {
    show(h("p", { class: "soft" }, "Working out every fight."));
    await seeAs(id, player);
    // The same address, now seen from another side.
    dispatchEvent(new HashChangeEvent("hashchange"));
  }), about.player), h("div", { class: "actions" }, button("Never mind", idle)));
  const sure = () => show(h("p", {}, "Remove this match and its demo from this browser? The file on your computer stays."),
    h("div", { class: "actions" }, button("Remove", () => attempt(async () => {
      await removeMatch(id);
      location.hash = "#/";
    }), "button strong"), button("Keep it", idle)));
  idle();
  page.append(box);
  return page;
}
