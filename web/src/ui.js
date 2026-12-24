// What every page is made of.
const cache = new Map();

export async function api(path) {
  if (!cache.has(path)) {
    const loading = fetch(`/api/${path}`).then(async (response) => {
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      return body;
    });
    loading.catch(() => cache.delete(path));
    cache.set(path, loading);
  }
  return cache.get(path);
}

/** Asks again the next time, because something has changed. */
export const forget = () => cache.clear();

/** Builds elements; text is always set as text, so Demo names stay inert. */
export function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value == null || value === false) continue;
    if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key === "style") for (const [name, set] of Object.entries(value)) name.startsWith("--") ? node.style.setProperty(name, set) : (node.style[name] = set);
    else node.setAttribute(key, value === true ? "" : value);
  }
  node.append(...children.flat().filter((child) => child != null && child !== false));
  return node;
}

export const mapName = (map) => map.replace(/^(de|cs|ar)_/, "").replace(/^\w/, (letter) => letter.toUpperCase());
export const metres = (units) => `${(units * 0.0254).toFixed(0)} m`;
export const when = (iso) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });
export const plural = (count, noun) => `${count} ${noun}${count === 1 ? "" : "s"}`;
export const resultClass = (result) => (result === "W" ? "won" : result === "L" ? "lost" : "soft");

export const day = (iso) => new Date(iso).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
export const word = (result) => ({ W: "Won", L: "Lost" })[result] ?? "Tied";
/** Up and down with a real minus, so columns of them line up. */
export const signed = (value, digits = 0) => `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value).toFixed(digits)}`;
export const tone = (value) => (value > 0 ? "won" : value < 0 ? "lost" : "soft");

/**
 * A map's loading screen out of the player's own CS2. `view` 0 is the famous
 * one, 1 to 4 are others; the small size only has the first. A map the game
 * has no picture of leaves the plain ground.
 */
export function art(map, { view = 0, height = 1080, eager = false } = {}) {
  const picture = h("img", { class: "art", alt: "", draggable: "false", decoding: "async", loading: eager ? "eager" : "lazy", src: `/api/art/${map}/${height}p/${view}` });
  picture.addEventListener("error", () => picture.remove());
  return picture;
}

/** The same match always gets the same picture, and its neighbours others. The famous one is kept for the front page. */
export const viewOf = (id, round = 0) => 1 + ((parseInt(id.slice(0, 6), 16) || 0) + round) % 4;

/** A map's own badge. */
export function badge(map) {
  const picture = h("img", { class: "badge", alt: "", draggable: "false", src: `/api/icon/map/map_icon_${map}.svg` });
  picture.addEventListener("error", () => picture.remove());
  return picture;
}

const PREMIER = 11;
const TIERS = 5000;
/** The Premier part of a match's rank, or null. */
export const premierOf = (rank) => (rank?.kind === PREMIER && rank.after > 0 ? { ...rank, moved: rank.before > 0 ? rank.after - rank.before : null } : null);

/** A Premier rating as the game shows it, in the colour of its tier. */
export function premier(rating) {
  const text = rating.toLocaleString("en");
  const [thousands, rest] = [text.slice(0, -4), text.slice(-4)];
  return h("span", { class: `premier tier-${Math.min(6, Math.floor(rating / TIERS))}`, title: "Premier rating" }, h("b", {}, thousands), h("span", {}, rest));
}

export const figure = (value, label) => h("div", {}, h("b", {}, value), h("span", {}, label));

/** A rating as a length, with a notch where an average player would be. */
export function gauge(rating, you = false) {
  return h("span", { class: `gauge ${you ? "you" : ""}` }, h("b", {}, rating.toFixed(2)), h("i", {}, h("i", { style: { width: `${Math.min(100, (rating / 2) * 100)}%` } })));
}

let tip = null;
/** Shows words beside a mark while the pointer or the keyboard is on it. */
export function hint(node, words) {
  const show = (event) => {
    tip ??= h("div", { class: "tip", role: "tooltip" });
    tip.textContent = typeof words === "function" ? words() : words;
    document.body.append(tip);
    const box = node.getBoundingClientRect();
    const { width, height } = tip.getBoundingClientRect();
    const x = event.clientX ?? box.x + box.width / 2;
    tip.style.left = `${Math.max(8, Math.min(innerWidth - width - 8, x - width / 2))}px`;
    tip.style.top = `${box.top - height - 8 < 0 ? box.bottom + 8 : box.top - height - 8}px`;
  };
  const hide = () => tip?.remove();
  for (const [event, act] of [["pointerenter", show], ["focus", show], ["pointerleave", hide], ["blur", hide], ["click", hide]]) node.addEventListener(event, act);
  return node;
}

/**
 * What hangs in front of a 3D picture until it is there. `say` changes the
 * words; `part`, 0 to 1, shows how far along it is.
 */
export function curtain(map) {
  const words = h("div", { class: "curtain-words" });
  const loader = h("div", { class: "loader", role: "progressbar", "aria-label": "Loading", "aria-valuemin": "0", "aria-valuemax": "100", hidden: true }, h("i", {}));
  const cover = h("div", { class: "cover" }, art(map, { eager: true }), h("div", { class: "curtain" }, badge(map), words, loader));
  cover.say = (title, more = "", part = null) => {
    words.replaceChildren(h("p", { class: "curtain-title" }, title), more && h("p", { class: "soft" }, more));
    loader.hidden = part === null;
    if (part === null) return;
    loader.setAttribute("aria-valuenow", String(Math.round(part * 100)));
    loader.firstChild.style.transform = `scaleX(${part})`;
  };
  cover.say(mapName(map));
  return cover;
}

/** Waits until a map can be shown, saying what is going on. Gives "flat" where there is no CS2 to take it from. */
export async function prepare(map, cover, gone) {
  const started = Date.now();
  while (!gone()) {
    const response = await fetch(`/api/scene/${map}`);
    // A server started before this page was built exports nothing by itself.
    if (response.status === 404) return;
    const scene = await response.json();
    if (!response.ok) throw new Error(scene.error);
    if (scene.status === "ready" || scene.status === "flat") return scene.status;
    if (scene.status === "failed") throw new Error(scene.message);
    cover.say(`Getting ${mapName(map)} ready`, `Copying the map and player models out of your CS2 install. This happens once per map and usually takes under a minute. ${Math.round((Date.now() - started) / 1000)} s so far.`);
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}
