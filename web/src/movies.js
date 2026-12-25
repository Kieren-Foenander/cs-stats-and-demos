// Movies for the pages: which there are, how far they are, and buttons that make
// one. The desktop app's server makes them, or the public website by itself.
import { momentName, movieButton } from "./films.js";

const PAUSE = 1200;

/** Movies change while they are made, so nothing here is remembered as `api` does. */
async function ask(path, options) {
  const reply = await fetch(`/api/movies${path}`, options);
  const answer = await reply.json().catch(() => ({}));
  if (!reply.ok) throw new Error(answer.error ?? "CS Stats & Demos did not answer");
  return answer;
}
const order = (path) => ask(path, { method: "POST", body: "" });
/** With the addresses of its poster and its video. */
const found = (movie) => ({
  ...movie,
  picture: movie.poster ? `/api/movies/${movie.id}/poster.jpg?${movie.made ?? 0}` : null,
  file: movie.ready ? `/api/movies/${movie.id}/movie.mp4?${movie.made}` : null,
});

let maker = {
  able: () => true,
  list: async () => (await ask("")).movies.map(found),
  one: async (id) => found(await ask(`/${id}`)),
  film: async (id) => found(await order(`/${id}/render`)),
  make: async (match, moment) => found(await order(`/make?match=${match.id}&highlight=${encodeURIComponent(moment.id)}`)),
};
/** Has someone else make movies: anything with the methods above, and `remove(id)` if it can. */
export const madeBy = (other) => (maker = other);
export const canMakeMovies = () => maker.able();
export const movieOf = (id) => maker.one(id);
export const filmMovie = (id) => maker.film(id);
/** Takes a movie away, where that is possible. */
export const remover = () => maker.remove ?? null;

/** What a movieButton shows for a movie. */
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
    const movie = await maker.one(id).catch(() => null);
    if (!movie) continue;
    tell(movie);
    if (movie.status.state !== "making") return;
  }
}

/** The movies there are; the pages ask for them once for all of their buttons. */
let asked = null;
export function movies(again = false) {
  if (again || !asked || performance.now() - asked.at > 5000) asked = { at: performance.now(), list: maker.list().catch(() => []) };
  return asked.list;
}

/** A button that makes a movie of a highlight, or plays the one there is. */
export function movieFor(match, moment) {
  if (!maker.able()) return null;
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
      const made = movie?.id ? await maker.film(movie.id) : await maker.make(match, moment);
      show(made);
      follow(made.id, button, show);
    } catch (problem) {
      button.title = problem.message;
      button.update({ state: "failed", label: "Could not start", onclick: () => make(movie) });
    }
  }
  movies().then((all) => {
    const movie = all.find(({ matchId, round, clips }) => matchId === match.id && round === moment.round && !clips);
    if (!movie) return;
    show(movie);
    if (movie.status.state === "making") follow(movie.id, button, show);
  });
  button.setAttribute("aria-label", `Movie of your ${momentName(moment)}`);
  return button;
}
