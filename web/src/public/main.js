// The public website: the same pages as the desktop app's, over demos and a copy
// of CS2 that never leave the visitor's computer.
import { run } from "../app.js";
import { withoutMovies } from "../movies.js";
import { coachPage } from "../pages/coach.js";
import { duelPage } from "../pages/duel.js";
import { replayPage } from "../pages/replay.js";
import { h } from "../ui.js";
import { homePage } from "./home.js";
import { ownMatchPage } from "./manage.js";
import { open } from "./site.js";

const routes = [
  [/^#\/match\/(\w+)\/duel\/(\d+)$/, duelPage],
  [/^#\/match\/(\w+)\/round\/(\d+)(?:\/(\d+))?(?:\/(\d+))?$/, replayPage],
  [/^#\/match\/(\w+)$/, ownMatchPage],
  [/^#\/coach(?:\/(\w+))?(?:\?(.*))?$/, coachPage],
  [/^/, homePage],
];

withoutMovies();
try {
  await open();
  run(routes, { places: [["#/", "Matches", /^(#\/?$|$|#\/match)/], ["#/coach", "Coach", /^#\/coach/]], pictures: [duelPage, replayPage] });
} catch (problem) {
  document.querySelector("#app").replaceChildren(h("main", { class: "wrap plain-page" }, h("h1", {}, "omarCS could not start"), h("p", { class: "problem" }, problem.message)));
}
