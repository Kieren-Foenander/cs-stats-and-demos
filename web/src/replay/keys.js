// The card with every key, opened with "?".
import { glyph } from "../glyphs.js";
import { h } from "../ui.js";

const GROUPS = [
  ["Watch", [[["Space"], "Play and pause"], [["←", "→"], "Skip five seconds"], [["↑", "↓"], "Previous and next kill"], [["[", "]"], "Previous and next round"], [[",", "."], "One tick back and on"]]],
  ["Camera", [[["1", "…", "0"], "Watch a player"], [["V"], "Behind them, or their eyes"], [["C"], "Next camera"], [["W", "A", "S", "D"], "Fly, with Q and E for down and up"], [["Shift", "Alt"], "Fly faster and slower"], [["Click"], "Catch the mouse while flying"]]],
  ["Screen", [[["F"], "Full screen"], [["M"], "Sound on and off"], [["R"], "Bigger map"], [["N"], "Whose names show"], [["H"], "Hide everything but the picture"], [["Esc"], "Back to the match"], [["?"], "This card"]]],
];

export function keyCard() {
  const card = h("dialog", { class: "key-card", "aria-label": "Keys", onclick: (event) => event.target === card && card.close() },
    h("div", {},
      h("header", {}, h("h2", {}, "Keys"), h("button", { class: "tool", "aria-label": "Close", onclick: () => card.close() }, glyph("close"))),
      h("div", { class: "key-groups" }, GROUPS.map(([title, keys]) => h("section", {}, h("h3", {}, title),
        h("dl", {}, keys.flatMap(([names, words]) => [h("dt", {}, names.map((name) => (name === "…" ? "…" : h("kbd", {}, name)))), h("dd", {}, words)])))))));
  card.toggle = () => (card.open ? card.close() : card.showModal());
  return card;
}
