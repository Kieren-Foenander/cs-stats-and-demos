// What stays put while pages come and go: the navigation.
import { crosshair } from "./crosshair.js";
import { api, h } from "./ui.js";

/** `places` are links: where to, what they say and which addresses belong to them. */
export function navigation(places) {
  // The mark is the player's own crosshair, or the game's until that is read.
  const mark = h("span", { class: "mark", "aria-hidden": "true" }, crosshair({}, 480));
  api("settings").then((settings) => mark.replaceChildren(crosshair(settings, 700)), () => {});
  const links = places.map(([href, label]) => h("a", { href }, label));
  const bar = h("header", { class: "nav" },
    h("a", { class: "brand", href: "#/", "aria-label": "CS Stats & Demos, all matches" }, mark, "CS Stats & Demos"),
    h("nav", { "aria-label": "Pages" }, links));
  const stick = () => bar.classList.toggle("stuck", scrollY > 24);
  addEventListener("scroll", stick, { passive: true });
  return {
    bar,
    /** Marks the page someone is on. */
    at(hash) {
      links.forEach((link, index) => (places[index][2].test(hash) ? link.setAttribute("aria-current", "page") : link.removeAttribute("aria-current")));
      stick();
    },
  };
}
