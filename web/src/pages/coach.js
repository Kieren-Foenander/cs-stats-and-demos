import { deaths } from "../coach/deaths.js";
import { fights } from "../coach/fights.js";
import { focus } from "../coach/focus.js";
import { grenades } from "../coach/grenades.js";
import { maps } from "../coach/maps.js";
import { money } from "../coach/money.js";
import { closeEvidence, count, leaveEvidence, returnEvidence } from "../coach/parts.js";
import { trends } from "../coach/trends.js";
import { loadInsights, pick } from "../insights.js";
import { h, mapName, plural } from "../ui.js";

const TABS = [["", "What to work on", focus], ["deaths", "Deaths", deaths], ["fights", "Fights", fights], ["grenades", "Grenades", grenades], ["money", "Money", money], ["maps", "Maps", maps], ["trends", "Over time", trends]];

const reading = ({ ready, total, missing }) => `Reading your demos: ${ready} of ${total - Object.keys(missing).length} matches analysed so far`;

/** The tab and filters live in the address, so going back keeps them. */
export async function coachPage(tab = "", query = "") {
  const [, title, draw] = TABS.find(([name]) => name === (tab ?? "")) ?? TABS[0];
  document.title = `${title} · omarCS`;
  const asked = new URLSearchParams(query ?? "");
  const filters = { map: asked.get("map"), side: asked.get("side"), last: Number(asked.get("last")) || null };
  const address = (change = {}, to = tab ?? "") => {
    const wanted = Object.entries({ ...filters, ...change }).filter(([, value]) => value);
    return `#/coach${to ? `/${to}` : ""}${wanted.length ? `?${new URLSearchParams(wanted)}` : ""}`;
  };

  let library = await loadInsights();
  let timer = 0;
  const state = h("span", { class: "soft", "aria-live": "polite" });
  const content = h("div", { class: "coach" });
  const names = [...new Set(library.matches.map((match) => match.map))].sort();
  const options = (label, key, choices) => h("div", { class: "segments", role: "group", "aria-label": label }, choices.map(([value, text]) =>
    h("a", { href: address({ [key]: value }), "aria-current": String(filters[key] === value) }, text)));

  const page = h("main", { class: "page" },
    h("nav", { class: "crumbs" }, h("a", { href: "#/" }, "Matches"), h("span", {}, "Coach")),
    h("div", { class: "top" }, h("h1", {}, "Coach"), state),
    h("nav", { class: "tabs", "aria-label": "Parts of the coach" }, TABS.map(([name, text]) => h("a", { href: address({}, name), "aria-current": name === (tab ?? "") ? "page" : null }, text))),
    h("div", { class: "choices" },
      h("select", { "aria-label": "Map", onchange: (event) => (location.hash = address({ map: event.target.value })) },
        h("option", { value: "" }, "All maps"), names.map((map) => h("option", { value: map, selected: map === filters.map }, mapName(map)))),
      options("Side", "side", [[null, "Both sides"], ["T", "T"], ["CT", "CT"]]),
      options("Matches", "last", [[null, "All matches"], [30, "Last 30"], [10, "Last 10"]])),
    content);

  function render() {
    const { progress, matches } = library;
    const picked = pick(matches, filters);
    const gone = Object.values(progress.missing).filter((why) => why === "gone").length;
    const unreadable = Object.keys(progress.missing).length - gone;
    state.textContent = progress.working
      ? reading(progress)
      : [`${count(picked.rounds.length)} rounds in ${plural(picked.matches.length, "match").replace("matchs", "matches")}`, gone && `${gone} older demos are no longer on disk`, unreadable && `${unreadable} could not be read`].filter(Boolean).join(". ");
    content.replaceChildren(...(picked.rounds.length ? [draw(picked, filters, library)].flat(2).filter(Boolean) : [h("p", {}, progress.working ? "The first matches will show up here in a moment." : "No rounds with these filters.")]));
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
