import { run } from "./app.js";
import { coachPage } from "./pages/coach.js";
import { duelPage } from "./pages/duel.js";
import { historyPage } from "./pages/history.js";
import { matchPage } from "./pages/match.js";
import { moviePage, moviesPage } from "./pages/movies.js";
import { replayPage } from "./pages/replay.js";
import { steamPage } from "./pages/steam.js";
import { studioPage } from "./pages/studio.js";

const routes = [
  [/^#\/match\/(\w+)\/duel\/(\d+)$/, duelPage],
  [/^#\/match\/(\w+)\/round\/(\d+)(?:\/(\d+))?(?:\/(\d+))?$/, replayPage],
  [/^#\/match\/(\w+)$/, matchPage],
  [/^#\/coach(?:\/(\w+))?(?:\?(.*))?$/, coachPage],
  [/^#\/movies$/, moviesPage],
  [/^#\/movies\/([\w-]+)$/, moviePage],
  [/^#\/steam$/, steamPage],
  [/^#\/studio$/, studioPage],
  [/^/, historyPage],
];

run(routes, { places: [["#/", "Matches", /^(#\/?$|$|#\/match)/], ["#/coach", "Coach", /^#\/coach/], ["#/movies", "Movies", /^#\/movies/], ["#/steam", "Steam", /^#\/steam/]], pictures: [duelPage, replayPage, studioPage] });
