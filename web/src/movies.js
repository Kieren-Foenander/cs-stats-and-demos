// Asks the server for movies and follows how far they are.
import { momentName, movieButton } from "./films.js";
import { api } from "./ui.js";

const PAUSE = 1200;

export async function post(path) {
  const reply = await fetch(`/api/${path}`, { method: "POST", body: "" });
  const answer = await reply.json().catch(() => ({}));
  if (!reply.ok) throw new Error(answer.error ?? "omarCS did not answer");
  return answer;
}

/** What a movieButton shows for a movie as the server describes it. */
export function stateOf(movie) {
  const { state, step, progress, message } = movie.status;
  if (state === "making") return step.startsWith("Waiting") ? { state: "waiting" } : { state: "working", part: progress };
  if (movie.ready) return { state: "ready" };
  return state === "failed" ? { state: "failed", title: message } : { state: "idle" };
}

/** Calls `tell` with a movie until it is made or `node` has left the page. */
export async function follow(id, node, tell) {
  for (;;) {
    await new Promise((done) => setTimeout(done, PAUSE));
    if (!node.isConnected) return;
    const movie = await api(`movies/${id}`).catch(() => null);
    if (!movie) continue;
    tell(movie);
    if (movie.status.state !== "making") return;
  }
}

/** The movies there are; the pages ask for them once for all of their buttons. */
let asked = null;
export function movies(again = false) {
  if (again || !asked || performance.now() - asked.at > 5000) asked = { at: performance.now(), list: api("movies").then(({ movies }) => movies).catch(() => []) };
  return asked.list;
}

let able = true;
/** Movies are made by the desktop app, so the public website goes without. */
export const withoutMovies = () => (able = false);
export const canMakeMovies = () => able;

/** A button that makes a movie of a highlight, or plays the one there is. */
export function movieFor(match, moment) {
  if (!able) return null;
  const button = movieButton({ onclick: make });
  const show = (movie) => {
    const { title = "", ...state } = stateOf(movie);
    button.title = title;
    const open = state.state === "ready" || state.state === "working" || state.state === "waiting";
    button.update({ ...state, href: open ? `#/movies/${movie.id}` : null, onclick: open ? () => (location.hash = `#/movies/${movie.id}`) : () => make(movie) });
  };
  async function make(movie) {
    button.update({ state: "waiting", onclick: null });
    try {
      const made = movie?.id ? await post(`movies/${movie.id}/render`) : await post(`movies/make?match=${match.id}&highlight=${encodeURIComponent(moment.id)}`);
      show(made);
      follow(made.id, button, show);
    } catch (problem) {
      button.title = problem.message;
      button.update({ state: "failed", label: "Could not start", onclick: () => make(movie) });
    }
  }
  movies().then((all) => {
    const movie = all.find(({ matchId, round, title }) => matchId === match.id && round === moment.round && title);
    if (!movie) return;
    show(movie);
    if (movie.status.state === "making") follow(movie.id, button, show);
  });
  button.setAttribute("aria-label", `Movie of your ${momentName(moment)}`);
  return button;
}
