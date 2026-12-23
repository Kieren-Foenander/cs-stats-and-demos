// The pieces every coach page is made of.
import { SECOND } from "../insights.js";
import { REASONS, evidence, placeName } from "../reasons.js";
import { h, mapName, plural } from "../ui.js";

export const percent = (share) => `${Math.round(share * 100)}%`;
export const points = (chance) => `${Math.abs(chance * 100).toFixed(0)}`;
export const count = (value) => Math.round(value).toLocaleString("en");
export const score = ({ report }) => `${report?.stats.roundsFor ?? "?"}:${report?.stats.roundsAgainst ?? "?"}`;
export const clock = (round, tick) => {
  const seconds = Math.max(0, Math.round((tick - round.live) / SECOND));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

/** The replay, three seconds before the moment, through the player's eyes. */
export const replayLink = (match, round, tick, steamId = match.steamId) =>
  `#/match/${match.id}/round/${round.number}/${Math.max(round.live, Math.round(tick - 3 * SECOND))}/${steamId}`;

const where = ({ match, round }) => `${mapName(match.map)} ${score(match)}, round ${round.number}`;
export function change(moved) {
  const whole = Math.round(moved * 100);
  return h("b", { class: `num ${whole > 0 ? "won" : whole < 0 ? "lost" : "soft"}` }, `${whole > 0 ? "+" : whole < 0 ? "−" : ""}${Math.abs(whole)}%`);
}

/** Everything against someone in the fight they lost, most telling first. */
export const why = (fight) => fight.me.signs.map((sign) => evidence(sign, fight)).join(". ");

export function fightRow(fight, sign = null) {
  const { match, round, won, me, foe } = fight;
  const name = foe ? match.players[foe.seat].name : null;
  const place = placeName(me.place);
  return {
    href: replayLink(match, round, Math.min(fight.sight ?? fight.tick, fight.tick)),
    title: won ? `You killed ${name}` : name ? `${name} killed you` : "You died",
    detail: `${where(fight)}, ${clock(round, fight.tick)} in, ${place}`,
    more: won ? (sign && me.signs.includes(sign) ? evidence(sign, fight) : `Your ${me.weapon} against ${foe.weapon || "nothing"}`) : why(fight),
    side: fight.decided ? h("span", { class: "soft" }, "round over") : change(won ? fight.moved : -(fight.before - fight.after)),
  };
}

export function roundRow(round, more = "") {
  const { match, me } = round;
  return {
    href: replayLink(match, round, round.live + 3 * SECOND),
    title: where({ match, round }),
    detail: `${round.side} side, ${round.won ? "won" : "lost"}. You: ${plural(me?.kills ?? 0, "kill")}, ${me?.died ? "died" : "survived"}`,
    more,
    side: h("span", { class: round.won ? "won" : "lost" }, round.won ? "Won" : "Lost"),
  };
}

/** The rounds behind a number, in a panel beside the page. */
let panel = null;
export function openEvidence(title, rows, note = "") {
  closeEvidence();
  const list = h("ol", {});
  let shown = 0;
  const more = h("button", { class: "button", onclick: () => show() });
  const show = () => {
    list.append(...rows.slice(shown, shown + 40).map(({ href, title, detail, more, side }) =>
      h("li", {}, h("a", { href }, h("b", {}, title), side, h("span", { class: "soft" }, detail), more && h("span", {}, more)))));
    shown = Math.min(rows.length, shown + 40);
    more.hidden = shown === rows.length;
    more.textContent = `Show ${Math.min(40, rows.length - shown)} more`;
  };
  show();
  const close = h("button", { class: "button", onclick: closeEvidence }, "Close");
  const node = h("aside", { class: "evidence", role: "dialog", "aria-label": title, tabindex: "-1" },
    h("header", {}, h("h2", {}, title), close),
    h("p", { class: "note" }, note || `${plural(rows.length, "example")}. Pick one to watch it.`),
    list, more);
  const from = document.activeElement;
  const key = (event) => event.key === "Escape" && closeEvidence();
  addEventListener("keydown", key);
  document.body.append(node);
  node.focus({ preventScroll: true });
  // Coming back from a replay brings the list back as it was left.
  panel = { node, key, from, here: location.hash, title, rows, note };
}
export function closeEvidence() {
  if (!panel) return;
  panel.node.remove();
  removeEventListener("keydown", panel.key);
  panel.from?.focus?.({ preventScroll: true });
  panel = null;
}
/** Hides the panel while its page is left, to be reopened by `returnEvidence`. */
let left = null;
export function leaveEvidence() {
  left = panel && { ...panel, scroll: panel.node.scrollTop };
  closeEvidence();
}
export function returnEvidence() {
  if (left?.here !== location.hash) return;
  const { title, rows, note, scroll } = left;
  left = null;
  openEvidence(title, rows, note);
  panel.node.scrollTop = scroll;
}

/** A number that opens what it was counted from. */
export const counted = (text, title, rows, note) =>
  (rows().length ? h("button", { class: "counted", onclick: () => openEvidence(title, rows(), typeof note === "function" ? note() : note) }, text) : h("span", {}, text));

export const few = (items, needed) => items < needed && h("span", { class: "few", title: `Only ${plural(items, "case")}, so this can easily be chance` }, "few");

/** A share as a bar with its number; the bar is only a help for the eye. */
export const bar = (share, tone = "", label = percent(share)) =>
  h("span", { class: `meter ${tone}` }, h("i", { style: { width: `${Math.min(100, share * 100)}%` } }), h("b", { class: "num" }, label));

/** `columns` are [label, class]; a row is a list of cells, or { cells, open }. */
export function table(columns, rows, empty = "Nothing here with these filters.") {
  if (!rows.length) return h("p", { class: "soft" }, empty);
  return h("div", { class: "scroll" }, h("table", { class: "facts" },
    h("thead", {}, h("tr", {}, columns.map(([label, kind]) => h("th", { class: kind ?? "" }, label)))),
    h("tbody", {}, rows.map((row) => {
      const { cells, open } = Array.isArray(row) ? { cells: row } : row;
      return h("tr", { class: open ? "opens" : "", onclick: open && ((event) => event.target.closest("a, button") || open()) },
        cells.map((cell, index) => h("td", { class: columns[index][1] ?? "" }, index === 0 && open ? h("button", { onclick: open }, cell) : cell)));
    }))));
}

export const section = (title, note, ...content) => h("section", { class: "part" }, h("h2", {}, title), note && h("p", { class: "note" }, note), ...content);

/** Where something happened most, as the end of a sentence. */
export function placesOf(fights, map) {
  const names = new Map();
  for (const { me, match } of fights) {
    const name = `${placeName(me.place)}${map ? "" : ` on ${mapName(match.map)}`}`;
    names.set(name, (names.get(name) ?? 0) + 1);
  }
  const top = [...names].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([name, times]) => `${name} (${times})`);
  return top.length > 1 ? `at ${top.slice(0, -1).join(", ")} and ${top.at(-1)}` : `at ${top[0] ?? "no one place"}`;
}

export const reasonName = (sign) => REASONS[sign]?.short ?? sign;

const tip = h("div", { class: "tip", hidden: true });
/** Shows words beside a mark while the pointer or the keyboard is on it. */
export function hint(node, words) {
  const show = (event) => {
    tip.textContent = typeof words === "function" ? words() : words;
    document.body.append(tip);
    tip.hidden = false;
    const box = node.getBoundingClientRect();
    const { width, height } = tip.getBoundingClientRect();
    const x = event.clientX ?? box.x + box.width / 2;
    tip.style.left = `${Math.max(8, Math.min(innerWidth - width - 8, x - width / 2))}px`;
    tip.style.top = `${box.top - height - 8 < 0 ? box.bottom + 8 : box.top - height - 8}px`;
  };
  const hide = () => tip.remove();
  for (const [event, act] of [["pointerenter", show], ["focus", show], ["pointerleave", hide], ["blur", hide], ["click", hide]]) node.addEventListener(event, act);
  return node;
}
