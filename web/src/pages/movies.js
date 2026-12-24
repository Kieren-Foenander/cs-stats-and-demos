// Movies made of the best moments. The list and the player come later; until
// then the page shows what there is to make them of.
import { emptyState, grid, momentCard } from "../films.js";
import { api, h } from "../ui.js";

/** Moments worth a movie: three kills or more, or something rare with a sniper rifle. */
const WORTH = 55;

export async function moviesPage() {
  document.title = "Movies · omarCS";
  const { matches } = await api("matches");
  const found = matches.flatMap((match) => (match.highlights ?? []).filter(({ score }) => score >= WORTH).map((moment) => ({ match, moment })));
  return h("main", {},
    emptyState({
      title: "No movies yet", map: matches[0]?.map ?? "de_dust2", view: 3,
      text: "Your best moments will become short films here, shot in the game's own maps.",
    }),
    found.length > 0 && h("section", { class: "wrap band" },
      h("div", { class: "section-head" }, h("h2", {}, "Moments worth a movie"), h("p", { class: "note" }, "Newest first. Pick one to watch it in the replay.")),
      grid(found.slice(0, 24).map(({ match, moment }) => momentCard(match, moment)))));
}

export async function moviePage() {
  document.title = "Movie · omarCS";
  return h("main", {}, emptyState({ title: "This movie does not exist", map: "de_dust2", view: 1, action: h("a", { class: "button strong", href: "#/movies" }, "All movies") }));
}
