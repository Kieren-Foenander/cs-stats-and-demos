// The front page of the public website: ways to get a match in, CS2 for the 3D
// view, and below them the same overview the desktop app has.
import { glyph } from "../glyphs.js";
import { historyPage } from "../pages/history.js";
import { api, h, mapName, plural } from "../ui.js";
import { lineup } from "./manage.js";
import { addDemo, addShared, canPick, canShare, connected, gameFromEntry, gameFromFiles, known, lastPlayer, onGame, pickGame, reconnect, seeAs } from "./site.js";

const CODE = /CSGO(-[A-Za-z2-9]{5}){5}/;
/** A phone or a tablet: no CS2 on it, and nothing to drag files with. */
export const HANDHELD = matchMedia("(hover: none) and (pointer: coarse)").matches;
const DEMO = /\.dem(\.bz2|\.zst|\.gz)?$/i;
const megabytes = (size) => `${Math.round(size / 1e6)} MB`;
/** Closing a chooser is not a problem worth telling. */
const told = ({ name, message }) => (name === "AbortError" ? "" : message);

export async function homePage() {
  document.title = "CS Stats & Demos: watch your CS2 demos in the browser";
  const [{ matches }, samples, shares] = await Promise.all([api("matches"), fetch("/sample/index.json").then((reply) => (reply.ok ? reply.json() : []), () => []), canShare()]);
  const adder = makeAdder(samples[0], shares);
  const cs2 = gameCard();
  const page = matches.length
    ? await historyPage()
    : h("main", { class: "home" }, h("section", { class: "hero tall front" },
      h("video", { class: "art", src: "/front.mp4", poster: "/front.webp", autoplay: true, muted: true, loop: true, playsinline: true, "aria-hidden": "true" }),
      h("div", { class: "wrap" }, h("h1", {}, "Watch your CS2 demos in the browser"),
        h("p", { class: "lead" }, "Every round in 3D, who decided it, why you died, and montages of your best moments. Demos are read on your own computer. Nothing is uploaded and there is no sign-in."))));
  const ways = h("section", { class: "ways" }, adder.node, cs2.node);
  if (matches.length) {
    ways.classList.add("wrap");
    page.querySelector(".hero").after(ways);
  } else page.querySelector(".hero .wrap").append(ways);
  // The property, which the attribute does not set on elements made by a script.
  for (const video of page.querySelectorAll("video")) video.muted = true;

  page.mounted = () => {
    const paste = ({ clipboardData }) => {
      const code = clipboardData.getData("text").match(CODE)?.[0];
      if (code && shares) adder.addShared(code);
    };
    addEventListener("paste", paste);
    const stops = [takeDrops(cs2, adder), onGame(cs2.show), () => removeEventListener("paste", paste)];
    return () => stops.forEach((stop) => stop());
  };
  return page;
}

/** Lets the CS2 folder be dropped anywhere on the page, and demos if there is an `adder` for them. Returns how to stop that. */
export function takeDrops(cs2, adder = null) {
  const over = (event) => {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    document.body.classList.add("dropping");
  };
  const out = (event) => event.relatedTarget || document.body.classList.remove("dropping");
  const drop = (event) => {
    event.preventDefault();
    document.body.classList.remove("dropping");
    const [item] = event.dataTransfer.items;
    const entry = item?.webkitGetAsEntry();
    if (entry?.isDirectory) cs2.take(() => gameFromEntry(entry));
    else if (event.dataTransfer.files.length) adder?.add([...event.dataTransfer.files]);
  };
  const listeners = [["dragover", over], ["dragleave", out], ["drop", drop]];
  for (const [name, act] of listeners) addEventListener(name, act);
  return () => {
    for (const [name, act] of listeners) removeEventListener(name, act);
    document.body.classList.remove("dropping");
  };
}

/** Takes a demo, shows how far it is read and asks who the visitor is in it. */
function makeAdder(sample, shares) {
  const box = h("div", { class: "way", "aria-live": "polite" });
  const input = h("input", { type: "file", accept: ".dem,.bz2,.zst,.gz", multiple: true, hidden: true, onchange: () => input.files.length && add([...input.files]) });
  const show = (...parts) => box.replaceChildren(input, ...parts.filter(Boolean));

  function idle(problem = "") {
    const code = h("input", { type: "text", name: "code", placeholder: "CSGO-xxxxx-xxxxx-xxxxx-xxxxx-xxxxx", "aria-label": "Match share code", autocomplete: "off", spellcheck: "false" });
    show(
      h("h2", {}, "Add a match"),
      h("p", { class: "soft" }, HANDHELD ? `${shares ? "Paste a match share code, or see" : "See"} what it looks like with one of ours. For your own demo files, open this page on your computer.`
        : shares ? "Paste a match share code, or drop demo files anywhere on this page. In CS2 both are under Watch, Your matches."
        : "Drop demo files anywhere on this page, as many as you like. In CS2 you find them under Watch, Your matches, Download."),
      problem && h("p", { class: "problem", role: "alert" }, problem),
      shares && h("form", { class: "share", onsubmit: (event) => { event.preventDefault(); getShared(code.value); } }, code, h("button", { class: "button main" }, "Get the match")),
      h("div", { class: "actions" },
        !HANDHELD && h("button", { class: shares ? "button" : "button main", onclick: () => input.click() }, glyph("down"), "Choose demos"),
        sample && h("a", { class: HANDHELD && !shares ? "button main" : "button", href: `#/match/${sample}` }, glyph("play"), "Try it with one of ours")));
  }

  /** Reads files one after another, and opens the match if there is just one. */
  async function add(files) {
    input.value = "";
    const demos = files.filter(({ name }) => DEMO.test(name));
    if (!demos.length) return idle("That is not a CS2 demo. Their names end in .dem.");
    return inOrder(demos.map((file) => ({ name: file.name, from: (tell) => addDemo(file, tell), words: (size) => `Loading ${file.name}, ${size}` })));
  }

  function getShared(pasted) {
    const code = pasted.match(CODE)?.[0];
    if (!code) return idle("That is not a match share code. They look like CSGO-xxxxx-xxxxx-xxxxx-xxxxx-xxxxx.");
    return inOrder([{ from: (tell) => addShared(code, tell), words: (size) => `Downloading ${size} from Valve`, first: "Asking Steam where the demo is" }]);
  }

  let busy = false;
  async function inOrder(demos) {
    if (busy) return;
    busy = true;
    const problems = [];
    let id = null;
    for (const [index, demo] of demos.entries()) {
      try {
        id = await take(demo, demos.length > 1 ? `Reading demo ${index + 1} of ${demos.length}` : "Reading your demo");
      } catch ({ message }) {
        problems.push(demos.length > 1 ? `${demo.name}: ${message}` : message);
      }
    }
    busy = false;
    if (problems.length) idle(problems.join(" "));
    else if (demos.length === 1) location.hash = `#/match/${id}`;
    // The page is on screen already, now with more matches in it.
    else dispatchEvent(new HashChangeEvent("hashchange"));
  }

  /** Reads one demo and gives the id of its match, once it is known who the visitor is in it. */
  async function take({ from, words, first = "Opening the file" }, title) {
    const bar = h("i", {});
    const loader = h("div", { class: "loader", role: "progressbar", "aria-label": "Reading the demo", "aria-valuemin": "0", "aria-valuemax": "100" }, bar);
    const state = h("p", { class: "soft" }, first);
    show(h("h2", {}, title), state, loader);
    const found = await from(({ part, size }) => {
      if (size) state.textContent = words(megabytes(size));
      if (part === undefined) return;
      bar.style.transform = `scaleX(${part})`;
      loader.setAttribute("aria-valuenow", String(Math.round(part * 100)));
      if (part === 1) state.textContent = "Going through every tick. This takes a few seconds.";
    });
    const last = await lastPlayer();
    const player = found.players.some(({ steamId }) => steamId === last) ? last : await ask(found);
    show(h("h2", {}, title), h("p", { class: "soft" }, "Working out every fight."));
    await seeAs(found.id, player);
    return found.id;
  }

  const ask = (found) => new Promise((pick) => show(
    h("h2", {}, "Which one is you?"),
    h("p", { class: "soft" }, `${mapName(found.map)}, ${plural(found.players.length, "player")}. You can pick anyone, the match is then seen from their side.`),
    lineup(found.players, pick)));

  idle();
  return { node: box, add, addShared: getShared };
}

/** Where the visitor points the website at their own CS2. */
export function gameCard(title = "Connect CS2 for the 3D view") {
  const box = h("div", { class: "way", "aria-live": "polite" });
  const input = h("input", { type: "file", webkitdirectory: true, hidden: true, onchange: () => input.files.length && take(() => gameFromFiles(input.files)) });
  const button = (words, act, look = "button") => h("button", { class: look, onclick: act }, words);

  function show(problem = "") {
    if (HANDHELD) {
      return box.replaceChildren(h("h2", {}, "In 3D on your computer"), h("p", { class: "soft" }, "Open this page where CS2 is installed. Maps, players and weapons then come straight out of your own copy of the game. Here you see matches from above."));
    }
    if (connected()) {
      return box.replaceChildren(h("h2", {}, "CS2 is connected"), h("p", { class: "soft" }, "Maps, players and weapons come straight out of your own copy of the game."));
    }
    const choose = known() ? button("Connect again", () => take(reconnect), "button strong")
      : button("Choose your CS2 folder", () => (canPick() ? take(pickGame) : input.click()), "button strong");
    box.replaceChildren(...[
      input,
      h("h2", {}, title),
      h("p", { class: "soft" }, known() ? "Your browser asks once per visit whether it may read the game's folder."
        : "Maps, players and weapons come straight out of your own copy of the game. It is only read, and nothing leaves your computer."),
      !known() && h("p", { class: "note path" }, "Usually ", h("code", {}, "Steam/steamapps/common/Counter-Strike Global Offensive")),
      problem && h("p", { class: "problem", role: "alert" }, problem),
      h("div", { class: "actions" }, choose, canPick() && button("It won't let me", () => help(), "button")),
    ].filter(Boolean));
  }

  /** Browsers refuse to open folders in Program Files, which is where Steam is on most Windows computers. */
  function help() {
    show();
    box.append(h("p", { class: "note" }, "Browsers block folders inside Program Files. Drag the CS2 folder from your file manager onto this page instead, or ", h("button", { class: "link", onclick: () => input.click() }, "choose it the old way"), "."));
  }

  async function take(from) {
    box.replaceChildren(h("h2", {}, "Looking for CS2"), h("p", { class: "soft" }, "Finding the game's files in that folder."));
    try {
      await from();
      show();
    } catch (problem) {
      show(told(problem));
    }
  }

  show();
  return { node: box, take, show: () => show() };
}
