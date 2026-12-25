// The Movies page of the public website: everything the desktop app's has, and
// how to have an agent make movies in this tab.
import { glyph } from "../glyphs.js";
import { moviesPage } from "../pages/movies.js";
import { api, h, plural } from "../ui.js";
import { agent, onAgent, takeOver, turnOff, turnOn } from "./agent.js";
import { maker } from "./filming.js";
import { gameCard, HANDHELD, takeDrops } from "./home.js";
import { connected, onGame, prepareMatches } from "./site.js";

/** Kills in a round from which it goes into a montage, and rounds that make one worth it. */
const KILLS = 2;
const ROUNDS = 3;
/** Seconds of film a clip takes. */
const CLIP = 16;
const LONGEST = 5;
const ASK = "Make a montage of my best CS2 highlights with CS Stats & Demos.";
/** What the page says while the agent uses a tool. */
const DOING = {
  list_matches: "looked at your matches", find_highlights: "looked for highlights", get_round: "read a round", make_movie: "wrote a movie", make_montage: "wrote a montage", edit_movie: "changed a movie", edit_montage: "changed a montage",
  look_at_movie: "looked at stills", render_movie: "started filming", movie_status: "checked on a movie", wait_for: "is waiting", get_movie: "read a script", list_movies: "looked at your movies", list_music: "listened to music",
};

const button = (words, act, look = "button") => h("button", { class: look, onclick: act }, words);

/** Words to copy, with a button that does it. */
function copyable(words, label) {
  const copy = button("Copy", async () => {
    await navigator.clipboard.writeText(words);
    copy.textContent = "Copied";
    setTimeout(() => (copy.textContent = "Copy"), 1500);
  });
  return h("div", { class: "copy" }, h("code", { "aria-label": label }, words), copy);
}

function agentCard(count) {
  const box = h("div", { class: "way agent" });
  const heard = h("p", { class: "soft", role: "status" });
  let shown = null;

  function show() {
    const { state, address, last, calls } = agent;
    heard.textContent = state === "connecting" ? "Connecting to the website." : !last ? "Waiting for your agent. Keep this tab open."
      : `Your agent ${DOING[last.name] ?? "asked for something"} at ${new Date(last.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}. ${plural(calls, "call")} so far.`;
    const now = `${state === "connecting" ? "ready" : state} ${address}`;
    if (now === shown) return;
    shown = now;
    if (state === "off") {
      return box.replaceChildren(h("h2", {}, "Have your agent make a montage"),
        h("p", { class: "soft" }, `Claude or any other agent can pick your best rounds, look at the shots, and cut them to music. ${count ? "" : "Add some demos first, the more the better. "}It works in this tab, and your demos stay on your computer.`),
        h("div", { class: "actions" }, button("Connect your agent", () => turnOn(), "button strong")));
    }
    if (state === "elsewhere") {
      return box.replaceChildren(h("h2", {}, "Your agent is connected to another tab"), h("p", { class: "soft" }, "Only one tab can work for it at a time."), h("div", { class: "actions" }, button("Use this one", () => takeOver(), "button strong")));
    }
    box.replaceChildren(h("h2", {}, "Your agent can come in"), heard,
      h("ol", { class: "steps" },
        h("li", {}, h("p", {}, "Add this address to your agent as an MCP server or a custom connector. Anyone who has it can use this tab, so keep it to yourself."), copyable(address, "The address for your agent")),
        h("li", {}, h("p", {}, "In Claude Code, that is one command."), copyable(`claude mcp add --transport http cs-stats-and-demos ${address}`, "The command for Claude Code")),
        h("li", {}, h("p", {}, "Then ask for whatever you like."), copyable(ASK, "Something to ask for"))),
      h("div", { class: "actions" }, button("New address", () => turnOn()), button("Disconnect", () => turnOff())));
  }

  show();
  return { node: box, show };
}

/** A montage without an agent, of the best there is. */
function montageCard(rounds) {
  const minutes = Math.max(0.5, Math.min(LONGEST, Math.round((rounds * CLIP) / 30) / 2));
  const said = h("div", { role: "alert" });
  const go = button("Make a montage", async () => {
    go.disabled = true;
    go.textContent = "Choosing the shots. This takes a minute or two.";
    try {
      location.hash = `#/movies/${(await maker.montage(minutes)).id}`;
    } catch ({ message }) {
      said.replaceChildren(h("p", { class: "problem" }, message));
      go.disabled = false;
      go.textContent = "Make a montage";
    }
  }, "button strong");
  return h("div", { class: "way" }, h("h2", {}, "Or make one right here"),
    h("p", { class: "soft" }, `Your best rounds on music from the game, about ${minutes >= 1 ? plural(minutes, "minute") : "half a minute"} long. Filming takes a lot longer than that, and this tab has to stay open.`), said, h("div", { class: "actions" }, go));
}

export async function ownMoviesPage() {
  if (HANDHELD) {
    return h("main", {}, h("section", { class: "wrap band first-band" }, h("h1", {}, "Movies need your computer"), h("p", { class: "lead" }, "CS Stats & Demos films your best rounds in the maps of your own CS2. Open this page where the game is installed.")));
  }
  const { matches } = await api("matches");
  const rounds = matches.reduce((sum, { highlights = [] }) => sum + highlights.filter(({ kills }) => kills >= KILLS).length, 0);
  const mine = agentCard(matches.length);
  const cs2 = gameCard("Connect CS2 to film in its maps");
  const top = h("section", { class: "wrap band first-band" },
    h("h1", {}, "Turn your matches into movies"),
    h("p", { class: "lead" }, "Your best rounds, filmed in the game's own maps with moving cameras and cut to the beat."),
    h("section", { class: "ways" }, !connected() && cs2.node, matches.length === 0 && h("div", { class: "way" }, h("h2", {}, "Add your matches"), h("p", { class: "soft" }, "Movies are made of the demos you add on the front page."), h("div", { class: "actions" }, h("a", { class: "button strong", href: "#/" }, glyph("down"), "Add demos"))),
      mine.node, connected() && rounds >= ROUNDS && montageCard(rounds)));
  const page = await moviesPage({ top, note: "They are kept in this browser. Save the ones you like." });
  page.mounted = () => {
    if (matches.length) prepareMatches();
    const stops = [takeDrops(cs2), onAgent(mine.show), onGame(() => dispatchEvent(new HashChangeEvent("hashchange")))];
    return () => stops.forEach((stop) => stop());
  };
  return page;
}
