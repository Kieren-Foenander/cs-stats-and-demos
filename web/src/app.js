// Shows the page an address stands for. Used by the desktop website (main.js)
// and by the public one (public/main.js), which have some pages of their own.
import { navigation } from "./shell.js";
import { h } from "./ui.js";

/** A page that is here sooner than this should not flash a waiting one first. */
const PATIENCE = 350;

/**
 * `routes` are pages by address. Each gets what its pattern captured and returns
 * an element; one with a `mounted` method has it called once on screen, and
 * whatever that returns is called when the page is left. `places` is what the
 * navigation leads to; `pictures` are pages that are one big picture, with
 * controls of their own instead of the navigation.
 */
export function run(routes, { places, pictures }) {
  const app = document.querySelector("#app");
  const shell = navigation(places);
  app.before(shell.bar);
  let leave = null;

  function show(content, picture) {
    document.body.classList.toggle("picture-page", picture);
    app.replaceChildren(content);
  }

  async function navigate() {
    const here = location.hash;
    const [pattern, page] = routes.find(([pattern]) => pattern.test(here));
    const picture = pictures.includes(page);
    const clear = () => {
      leave?.();
      leave = null;
    };
    document.body.classList.add("loading");
    const waiting = setTimeout(() => {
      if (location.hash !== here) return;
      clear();
      shell.at(here);
      show(h("div", { class: "waiting-page", role: "status" }, h("p", {}, here.startsWith("#/match") ? "Reading the demo" : "Loading")), picture);
    }, app.childElementCount ? PATIENCE : 0);
    try {
      const content = await page(...(here.match(pattern) ?? []).slice(1));
      if (location.hash !== here) return;
      clearTimeout(waiting);
      clear();
      shell.at(here);
      show(content, picture);
      leave = content.mounted?.() ?? null;
      scrollTo(0, history.state?.scroll ?? 0);
    } catch (problem) {
      if (location.hash !== here) return;
      clearTimeout(waiting);
      clear();
      shell.at(here);
      show(h("main", { class: "wrap plain-page" }, h("h1", {}, "This page did not load"), h("p", { class: "problem" }, problem.message), h("a", { class: "button", href: "#/" }, "Back to matches")), false);
    } finally {
      clearTimeout(waiting);
      if (location.hash === here) document.body.classList.remove("loading");
    }
  }

  // Going back to a page shows the part of it that was left.
  addEventListener("click", () => history.replaceState({ scroll: scrollY }, ""), true);
  addEventListener("hashchange", navigate);
  navigate();
}
