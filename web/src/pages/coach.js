import { deaths } from "../coach/deaths.js";
import { fights } from "../coach/fights.js";
import { focus, worst } from "../coach/focus.js";
import { grenades } from "../coach/grenades.js";
import { maps } from "../coach/maps.js";
import { money } from "../coach/money.js";
import { closeEvidence, count, leaveEvidence, returnEvidence } from "../coach/parts.js";
import { trends } from "../coach/trends.js";
import { group, loadInsights, pick } from "../insights.js";
import { art, h, mapName, plural } from "../ui.js";

const TABS = [["", "What to work on", focus], ["deaths", "Deaths", deaths], ["fights", "Fights", fights], ["grenades", "Grenades", grenades], ["money", "Money", money], ["maps", "Maps", maps], ["trends", "Over time", trends]];

const reading = ({ ready, total, missing }) => `Reading your demos: ${ready} of ${total - Object.keys(missing).length} matches analysed so far`;

/** The tab and filters live in the address, so going back keeps them. */
export async function coachPage(tab = "", query = "") {
  const [, title, draw] = TABS.find(([name]) => name === (tab ?? "")) ?? TABS[0];
  document.title = `${title} · CS Stats & Demos`;
  const asked = new URLSearchParams(query ?? "");
  const filters = { map: asked.get("map"), side: asked.get("side"), last: Number(asked.get("last")) || null };
  const address = (change = {}, to = tab ?? "") => {
    const wanted = Object.entries({ ...filters, ...change }).filter(([, value]) => value);
    return `#/coach${to ? `/${to}` : ""}${wanted.length ? `?${new URLSearchParams(wanted)}` : ""}`;
  };

  let library = await loadInsights();
  let timer = 0;
  const state = h("p", { class: "coach-state", "aria-live": "polite" });
  const content = h("div", { class: "coach" });
  const names = [...new Set(library.matches.map((match) => match.map))].sort();
  const options = (label, key, choices) => h("div", { class: "segments", role: "group", "aria-label": label }, choices.map(([value, text]) =>
    h("a", { href: address({ [key]: value }), "aria-current": String(filters[key] === value) }, text)));

  const top = h("section", { class: "hero coach-top" });
  const bar = h("div", { class: "coach-bar" }, h("div", { class: "wrap" },
      h("nav", { class: "tabs", "aria-label": "Parts of the coach" }, TABS.map(([name, text]) => h("a", { href: address({}, name), "aria-current": name === (tab ?? "") ? "page" : null }, text))),
      h("div", { class: "choices" },
        h("select", { "aria-label": "Map", onchange: (event) => (location.hash = address({ map: event.target.value })) },
          h("option", { value: "" }, "All maps"), names.map((map) => h("option", { value: map, selected: map === filters.map }, mapName(map)))),
        options("Side", "side", [[null, "Both sides"], ["T", "T"], ["CT", "CT"]]),
        options("Matches", "last", [[null, "All matches"], [30, "Last 30"], [10, "Last 10"]]))));
  const page = h("main", {}, top, bar, h("div", { class: "wrap" }, content));

  /** The first tab opens with what to work on; the others with what they are about. */
  function header(picked) {
    const found = draw === focus ? worst(picked, filters) : null;
    const map = filters.map ?? found?.map ?? group(picked.matches, (match) => match.map)[0]?.name;
    top.classList.toggle("short", !found);
    top.replaceChildren(...[
      map && art(map, { view: 1 + Math.max(0, TABS.findIndex(([name]) => name === (tab ?? ""))) % 4, eager: true }),
      h("div", { class: "wrap" }, h("p", { class: "over" }, found?.over ?? "Coach"), h("h1", {}, found?.title ?? title), found?.more, state),
    ].filter(Boolean));
  }

  function render() {
    const { progress, matches } = library;
    const picked = pick(matches, filters);
    const gone = Object.values(progress.missing).filter((why) => why === "gone").length;
    const unreadable = Object.keys(progress.missing).length - gone;
    state.textContent = progress.working
      ? reading(progress)
      : !matches.length ? "" : [`${count(picked.rounds.length)} rounds in ${plural(picked.matches.length, "match").replace("matchs", "matches")}`, gone && `${gone} older demos are no longer on disk`, unreadable && `${unreadable} could not be read`].filter(Boolean).join(". ");
    header(picked);
    content.replaceChildren(...(picked.rounds.length ? [draw(picked, filters, library)].flat(2).filter(Boolean) : [h("p", {}, progress.working ? "The first matches will show up here in a moment." : matches.length ? "No rounds with these filters." : ["Your habits show up here once ", h("a", { class: "link", href: "#/" }, "you add a match"), "."])]));
    bar.hidden = !matches.length;
  }
  async function follow() {
    const before = library.progress;
    library = await loadInsights().catch(() => library);
    // Redrawing under someone's pointer is worse than being a match behind.
    if (library.progress.ready !== before.ready && (before.ready < 5 || !library.progress.working)) render();
    else if (library.progress.working) state.textContent = reading(library.progress);
    if (library.progress.working) timer = setTimeout(follow, 4000);
  }

  render();
  page.mounted = () => {
    closeEvidence();
    returnEvidence();
    if (library.progress.working) timer = setTimeout(follow, 2000);
    return () => {
      clearTimeout(timer);
      leaveEvidence();
    };
  };
  return page;
}
