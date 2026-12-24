import { coachPage } from "./pages/coach.js";
import { duelPage } from "./pages/duel.js";
import { historyPage } from "./pages/history.js";
import { matchPage } from "./pages/match.js";
import { replayPage } from "./pages/replay.js";
import { steamPage } from "./pages/steam.js";
import { studioPage } from "./pages/studio.js";
import { h } from "./ui.js";

/**
 * Pages by address. Each gets what its pattern captured and returns an
 * element; one with a `mounted` method has it called once on screen, and
 * whatever that returns is called when the page is left.
 */
const routes = [
  [/^#\/match\/(\w+)\/duel\/(\d+)$/, duelPage],
  [/^#\/match\/(\w+)\/round\/(\d+)(?:\/(\d+))?(?:\/(\d+))?$/, replayPage],
  [/^#\/match\/(\w+)$/, matchPage],
  [/^#\/coach(?:\/(\w+))?(?:\?(.*))?$/, coachPage],
  [/^#\/steam$/, steamPage],
  [/^#\/studio$/, studioPage],
  [/^/, historyPage],
];

const app = document.querySelector("#app");
let leave = null;

async function navigate() {
  leave?.();
  leave = null;
  const here = location.hash;
  const [pattern, page] = routes.find(([pattern]) => pattern.test(here));
  app.replaceChildren(h("div", { class: "page soft" }, here.startsWith("#/match") ? "Reading the demo…" : "Loading…"));
  try {
    const content = await page(...(here.match(pattern) ?? []).slice(1));
    if (location.hash !== here) return;
    app.replaceChildren(content);
    leave = content.mounted?.() ?? null;
    scrollTo(0, history.state?.scroll ?? 0);
  } catch (problem) {
    if (location.hash !== here) return;
    app.replaceChildren(
      h("div", { class: "page" }, h("p", { class: "problem" }, `Could not load this page: ${problem.message}`), h("a", { href: "#/" }, "Back to matches")),
    );
  }
}

// Going back to a page shows the part of it that was left.
addEventListener("click", () => history.replaceState({ scroll: scrollY }, ""), true);
addEventListener("hashchange", navigate);
navigate();
