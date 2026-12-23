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

/** Builds elements; text is always set as text, so Demo names stay inert. */
export function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value == null || value === false) continue;
    if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key === "style") Object.assign(node.style, value);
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

export const figure = (value, label) => h("div", {}, h("b", {}, value), h("span", {}, label));

/** Waits until the server has exported a map, saying what is going on. */
export async function prepare(map, cover, gone) {
  const started = Date.now();
  while (!gone()) {
    const response = await fetch(`/api/scene/${map}`);
    // A server started before this page was built exports nothing by itself.
    if (response.status === 404) return;
    const scene = await response.json();
    if (!response.ok) throw new Error(scene.error);
    if (scene.status === "ready") return;
    if (scene.status === "failed") throw new Error(scene.message);
    cover.replaceChildren(
      h("p", {}, `Getting ${mapName(map)} ready`),
      h("p", { class: "soft" }, `Copying the map and player models out of your CS2 install. This happens once per map and usually takes under a minute. ${Math.round((Date.now() - started) / 1000)} s so far.`));
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}
