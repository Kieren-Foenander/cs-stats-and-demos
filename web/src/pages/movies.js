// The movies there are, the moments to make more of, and a page to watch one.
import { emptyState, grid, momentCard, movieButton, videoCard } from "../films.js";
import { glyph } from "../glyphs.js";
import { filmMovie, follow, movieFor, movieOf, movies, remover, stateOf } from "../movies.js";
import { api, h, mapName, plural, viewOf, when } from "../ui.js";

/** Moments worth a movie: three kills or more, or something rare with a sniper rifle. */
const WORTH = 55;
const FRESH = 24 * 3600;
const CAMERAS = { eyes: "Through their eyes", follow: "Alongside", tripod: "From one spot", duel: "Both in the picture", bullet: "With the bullet", descend: "From above", path: "A free path" };
const dated = (seconds) => when(new Date(seconds * 1000).toISOString());

/** `top` comes before everything else, and `note` says where the videos are. */
export async function moviesPage({ top = null, note = "Finished videos are in Videos/omarCS as well." } = {}) {
  document.title = "Movies · CS Stats & Demos";
  const [{ matches }, all] = await Promise.all([api("matches"), movies(true)]);
  const found = matches.flatMap((match) => (match.highlights ?? []).filter(({ score }) => score >= WORTH).map((moment) => ({ match, moment })));
  const best = found.sort((a, b) => b.moment.score - a.moment.score || b.match.playedAt.localeCompare(a.match.playedAt));
  return h("main", {},
    top,
    all.length
      ? h("section", { class: "wrap band first-band" }, h("div", { class: "section-head" }, h("h1", {}, "Your movies"), h("p", { class: "note" }, note)), grid(all.map(card)))
      : !top && emptyState({ title: "No movies yet", map: matches[0]?.map ?? "de_dust2", view: 3, text: "Pick one of your best moments below and CS Stats & Demos films it in the game's own maps." }),
    best.length > 0 && h("section", { class: "wrap band" },
      h("div", { class: "section-head" }, h("h2", {}, "Moments worth a movie"), h("p", { class: "note" }, "Best first. The picture opens the replay.")),
      grid(best.slice(0, 24).map(({ match, moment }) => momentCard(match, moment, { movie: movieFor(match, moment) })))));
}

function card(movie) {
  const { id, title, subtitle, map, status, ready } = movie;
  const box = videoCard({
    href: `#/movies/${id}`, title: subtitle || title, thumbnail: movie.picture, map, view: viewOf(movie.matchId, movie.round), seconds: ready ? status.seconds : null,
    detail: ready ? `Made ${dated(movie.made)}` : movie.clips ? plural(movie.clips, "clip") : plural(movie.shots, "shot"), fresh: ready && Date.now() / 1000 - movie.made < FRESH, tools: ready && status.state !== "making" ? [] : [render(movie, () => box.replaceWith(card(movie)))],
  });
  return box;
}

/** A button that films a movie; `done` is called with it once it is finished. */
function render(movie, done, label = null) {
  const button = movieButton();
  const show = (now) => {
    Object.assign(movie, now);
    const { title = "", ...state } = stateOf(now);
    button.title = title;
    const busy = state.state === "working" || state.state === "waiting";
    button.update({ ...state, state: busy ? state.state : state.state === "failed" ? "failed" : "idle", label: busy ? null : label, onclick: busy ? null : start });
    if (now.status.state === "ready") done(now);
  };
  async function start() {
    try {
      show(await filmMovie(movie.id));
      follow(movie.id, button, show);
    } catch (problem) {
      button.title = problem.message;
      button.update({ state: "failed", label: "Could not start", onclick: start });
    }
  }
  const { title = "", ...state } = stateOf(movie);
  const busy = state.state === "working" || state.state === "waiting";
  button.title = title;
  button.update({ ...state, state: state.state === "ready" ? "idle" : state.state, label: busy ? null : label, onclick: busy ? null : start });
  if (busy) queueMicrotask(() => setTimeout(() => follow(movie.id, button, show)));
  return button;
}

export async function moviePage(id) {
  const movie = await movieOf(id).catch(() => null);
  if (!movie) {
    document.title = "Movie · CS Stats & Demos";
    return h("main", {}, emptyState({ title: "This movie does not exist", map: "de_dust2", view: 1, action: h("a", { class: "button strong", href: "#/movies" }, "All movies") }));
  }
  const page = h("main", { class: "movie" });
  const fill = () => page.replaceChildren(...content(movie, fill));
  fill();
  return page;
}

function content(movie, again) {
  const { id, title, subtitle, map, status, ready, script, clips } = movie;
  document.title = `${subtitle || title} · CS Stats & Demos`;
  const making = status.state === "making";
  const screen = ready
    ? h("video", { class: "movie-screen", src: movie.file, poster: movie.picture, controls: true, preload: "metadata", playsinline: true })
    : emptyState({ title: making ? "Being filmed" : "Not filmed yet", map, view: viewOf(movie.matchId, movie.round), text: making ? "Every frame is drawn on its own, so this takes some minutes. It goes on if you leave this page." : status.message || "The shots are chosen. Film it to get the video." });
  const step = h("p", { class: "soft movie-step", role: "status" }, making ? status.step : "");
  return [
    h("div", { class: ready ? "movie-stage" : "" }, screen),
    h("section", { class: "wrap movie-head" },
      h("div", {}, h("h1", {}, subtitle || title), h("p", { class: "soft" }, [title, !clips && mapName(map), !clips && `round ${movie.round}`, ready && `made ${dated(movie.made)}${status.draft ? " as a draft" : ""}`].filter(Boolean).join(", ")), step),
      h("div", { class: "actions" },
        render(movie, () => again(), ready ? "Film it again" : "Film it"),
        ready && h("a", { class: "button", href: movie.file, download: `${id}.mp4` }, glyph("down"), "Save"),
        !clips && h("a", { class: "button", href: `#/match/${movie.matchId}/round/${movie.round}/${script.shots[0].from}` }, "Open the replay"),
        remover() && removal(id))),
    clips ? h("section", { class: "wrap band" },
      h("div", { class: "section-head" }, h("h2", {}, plural(clips.length, "clip")), h("p", { class: "note" }, "To change them or their order, ask an agent that is connected to CS Stats & Demos.")),
      h("ol", { class: "movie-shots" }, clips.map((clip) => h("li", {}, h("a", { href: `#/match/${clip.matchId}/round/${clip.round}` }, h("b", {}, clip.subtitle)), h("span", { class: "soft" }, plural(clip.shots, "shot")))))) : h("section", { class: "wrap band" },
      h("div", { class: "section-head" }, h("h2", {}, plural(script.shots.length, "shot")), h("p", { class: "note" }, "To change them, ask an agent that is connected to CS Stats & Demos.")),
      h("ol", { class: "movie-shots" }, script.shots.map((shot) => h("li", {}, h("b", {}, shot.note || CAMERAS[shot.camera.kind]), h("span", { class: "soft" }, [CAMERAS[shot.camera.kind], shot.speed !== 1 || shot.ramps?.length ? "slow motion" : null].filter(Boolean).join(", ")))))),
  ];
}

/** Asks once more before a movie is gone. */
function removal(id) {
  const button = h("button", { class: "button", onclick: () => {
    if (!button.dataset.sure) {
      button.dataset.sure = "yes";
      button.textContent = "Really remove it?";
      return;
    }
    remover()(id).then(() => (location.hash = "#/movies"), ({ message }) => (button.textContent = message));
  } }, "Remove");
  return button;
}
