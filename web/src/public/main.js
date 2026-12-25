// The public website: the same pages as the desktop app's, over demos and a copy
// of CS2 that never leave the visitor's computer.
import { run } from "../app.js";
import { madeBy } from "../movies.js";
import { coachPage } from "../pages/coach.js";
import { duelPage } from "../pages/duel.js";
import { moviePage } from "../pages/movies.js";
import { replayPage } from "../pages/replay.js";
import { h } from "../ui.js";
import { serve } from "./agent.js";
import { busy, callTool, maker } from "./filming.js";
import { homePage } from "./home.js";
import { ownMatchPage } from "./manage.js";
import { ownMoviesPage } from "./movies.js";
import { open } from "./site.js";

const routes = [
  [/^#\/match\/(\w+)\/duel\/(\d+)$/, duelPage],
  [/^#\/match\/(\w+)\/round\/(\d+)(?:\/(\d+))?(?:\/(\d+))?$/, replayPage],
  [/^#\/match\/(\w+)$/, ownMatchPage],
  [/^#\/coach(?:\/(\w+))?(?:\?(.*))?$/, coachPage],
  [/^#\/movies$/, ownMoviesPage],
  [/^#\/movies\/([\w-]+)$/, moviePage],
  [/^/, homePage],
];

madeBy(maker);
// A movie that is being made would be lost.
addEventListener("beforeunload", (event) => busy() && event.preventDefault());
try {
  await open();
  serve(callTool);
  run(routes, { places: [["#/", "Matches", /^(#\/?$|$|#\/match)/], ["#/coach", "Coach", /^#\/coach/], ["#/movies", "Movies", /^#\/movies/]], pictures: [duelPage, replayPage] });
} catch (problem) {
  document.querySelector("#app").replaceChildren(h("main", { class: "wrap plain-page" }, h("h1", {}, "CS Stats & Demos could not start"), h("p", { class: "problem" }, problem.message)));
}
