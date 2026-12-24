// Pieces for anything about moments and movies. Used on the home and match
// pages, and made for the Movies pages to build on.
//
//   momentCard(match, moment, options)   A highlight: map picture, "Ace", the guns,
//     each kill on a timeline. `match` is one from /api/matches, `moment` one of its
//     `highlights`. The whole card opens the replay. `options.movie` is an element
//     to put beside it, normally a movieButton. Class: .moment
//   movieButton({ state, part, href, onclick, label })   "Make movie" and what became
//     of it. `state` is idle, waiting, working, ready or failed; `part` is 0 to 1
//     while working. Call its .update({ state, part, ... }) to change it in place;
//     what is left out stays as it was. Class: .movie-button, with data-state
//   videoCard({ href, title, detail, seconds, thumbnail, map, view, fresh, tools })
//     A finished movie. `thumbnail` is an image address; without one the picture of
//     `map` stands in. `tools` are extra buttons below. Class: .video
//   emptyState({ title, text, map, view, action })   A place with nothing in it yet,
//     over a map picture. `action` is a link or button. Class: .empty
//   reel(cards, label)   Cards in one row that scrolls sideways. Class: .reel
//   strip(cards, label)   A few cards sharing the whole width; a reel when there are more. Class: .strip
//   grid(cards)   Cards that wrap. Class: .film-grid
//   momentName(moment)   "Ace", "4K", "AWP double" and so on
//
// The looks are in styles/films.css.
import { glyph } from "./glyphs.js";
import { icon } from "./items.js";
import { art, h, mapName, plural, viewOf, when } from "./ui.js";

const TICKS = 64;
const NAMES = { "Quick double kill": "Quick 2K", "AWP double kill": "AWP 2K", "AWP flick candidate": "AWP flick" };
export const momentName = ({ labels }) => NAMES[labels[0]] ?? labels[0];
const long = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, "0")}`;

/** Where to start watching: a little before the first kill. */
export const momentLink = (match, moment) => `#/match/${match.id}/round/${moment.round}/${moment.startTick}`;

/** The guns of the kills in order, the same one in a row only once. */
export function guns(moment) {
  const runs = [];
  for (const kill of moment.with ?? []) {
    if (!kill) continue;
    if (runs.at(-1)?.weapon === kill.weapon) runs.at(-1).times++;
    else runs.push({ weapon: kill.weapon, times: 1 });
  }
  return h("span", { class: "guns" }, runs.map(({ weapon, times }) => h("span", {}, icon(weapon, weapon), times > 1 && h("small", {}, `×${times}`))));
}

/** The moment as a line, with a mark for each kill. */
export function killLine(moment) {
  const length = moment.endTick - moment.startTick;
  return h("div", { class: "kill-line", role: "img", "aria-label": `${plural(moment.killTicks.length, "kill")} in ${long(length / TICKS)}` },
    moment.killTicks.map((tick, index) => h("i", { class: moment.with?.[index]?.headshot ? "headshot" : "", style: { left: `${((tick - moment.startTick) / length) * 100}%` } })));
}

export function momentCard(match, moment, { movie = null } = {}) {
  const name = momentName(moment);
  return h("article", { class: `moment ${moment.kills >= 5 ? "ace" : ""}` },
    h("a", { class: "moment-picture", href: momentLink(match, moment), "aria-label": `Watch: ${name} on ${mapName(match.map)}, round ${moment.round}` },
      art(match.map, { height: 720, view: viewOf(match.id, moment.round) }),
      h("b", { class: "moment-name" }, name),
      h("span", { class: "moment-play" }, glyph("play")),
      h("span", { class: "moment-foot" }, guns(moment), killLine(moment))),
    h("div", { class: "moment-about" },
      h("div", {}, h("b", {}, `${mapName(match.map)}, round ${moment.round}`), h("span", { class: "soft" }, when(match.playedAt))),
      movie));
}

const WORDS = { idle: "Make movie", waiting: "In line", working: "Making", ready: "Play movie", failed: "Try again" };
const MARKS = { idle: "film", waiting: "film", working: "film", ready: "play", failed: "again" };

export function movieButton(options = {}) {
  let now = { state: "idle", part: 0, label: null, href: null, onclick: null, ...options };
  const box = h("span", { class: "movie-button" });
  box.update = (change) => {
    now = { ...now, ...change };
    const { state, part, label, href, onclick } = now;
    const busy = state === "waiting" || state === "working";
    const text = label ?? (state === "working" ? `${WORDS.working} ${Math.round(part * 100)}%` : WORDS[state]);
    box.dataset.state = state;
    box.replaceChildren(h(href && !busy ? "a" : "button", { class: "button", href: busy ? null : href, disabled: busy && !onclick, onclick }, h("i", { class: "filled", style: { transform: `scaleX(${state === "working" ? part : 0})` } }), glyph(MARKS[state]), h("span", { role: busy ? "status" : null }, text)));
  };
  box.update({});
  return box;
}

export function videoCard({ href, title, detail = "", seconds = null, thumbnail = null, map = null, view = 0, fresh = false, tools = [] }) {
  return h("article", { class: "video" },
    h("a", { class: "video-picture", href, "aria-label": `Play ${title}` },
      thumbnail ? h("img", { class: "art", src: thumbnail, alt: "", loading: "lazy" }) : map && art(map, { height: 720, view }),
      h("span", { class: "moment-play" }, glyph("play")),
      fresh && h("span", { class: "video-new" }, "New"),
      seconds !== null && h("span", { class: "video-length" }, long(seconds))),
    h("div", { class: "video-about" }, h("div", {}, h("b", {}, title), detail && h("span", { class: "soft" }, detail)), tools.length > 0 && h("div", { class: "video-tools" }, tools)));
}

export const reel = (cards, label) => h("div", { class: "reel", role: "group", "aria-label": label, tabindex: "0" }, cards);
export const strip = (cards, label) => (cards.length > 4 ? reel(cards, label) : h("div", { class: "strip" }, cards));
export const grid = (cards) => h("div", { class: "film-grid" }, cards);

export function emptyState({ title, text = "", map = null, view = 0, action = null }) {
  return h("div", { class: "empty" }, map && art(map, { view }), h("div", { class: "empty-words" }, h("h2", {}, title), text && h("p", {}, text), action));
}
