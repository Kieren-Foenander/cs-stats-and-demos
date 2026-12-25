import { glyph } from "../glyphs.js";
import { art, badge, day, h, plural } from "../ui.js";

const clock = (iso) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
const time = (iso) => new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const date = (iso) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
/** Steam writes "Dust II" where the game's files say de_dust2. */
const MAPS = { "dust ii": "de_dust2", office: "cs_office", italy: "cs_italy", agency: "cs_agency" };
const fileOf = (name) => MAPS[name.toLowerCase()] ?? `de_${name.toLowerCase().replace(/\W/g, "")}`;

async function ask(path = "", method = "GET") {
  const response = await fetch(`/api/steam${path}`, { method });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error);
  return body;
}

export async function steamPage() {
  document.title = "Steam · CS Stats & Demos";
  let status = await ask();
  let trouble = "";
  let shown = "";
  let gone = false;
  let timer = 0;
  let asked = 0;
  const top = h("section", { class: "hero steam-top" }, art("de_ancient", { eager: true }));
  const words = h("div", { class: "wrap" });
  top.append(words);
  const content = h("div", { class: "wrap" });

  const render = () => {
    // Drawing only what changed keeps buttons and links steady.
    const now = JSON.stringify([status, trouble]);
    if (now === shown) return;
    shown = now;
    const inside = Boolean(status.signedIn);
    top.classList.toggle("tall", !inside);
    words.replaceChildren(...[trouble && problem(trouble), inside ? account(status, act) : signIn(status, act)].flat().filter(Boolean));
    content.replaceChildren(...(inside ? list(status) : []).filter(Boolean));
  };
  async function update(path, method) {
    clearTimeout(timer);
    // Only the newest answer counts: an older one may still say "signed out".
    const turn = ++asked;
    try {
      const answer = await ask(path, method);
      if (turn !== asked) return;
      status = answer;
      trouble = "";
    } catch (failure) {
      if (turn !== asked) return;
      trouble = failure instanceof TypeError ? "CS Stats & Demos is not running any more. Start it again with `omarcs serve`." : failure.message;
    }
    if (gone) return;
    render();
    timer = setTimeout(update, status.busy || waiting(status) ? 1000 : 10000);
  }
  const act = (action) => update(`/${action}`, "POST");

  render();
  const page = h("main", {}, top, content);
  page.mounted = () => {
    timer = setTimeout(update, 1000);
    return () => {
      gone = true;
      clearTimeout(timer);
      if (waiting(status)) ask("/cancel", "POST").catch(() => {});
    };
  };
  return page;
}

const waiting = ({ login }) => Boolean(login) && login.stage !== "failed";
const problem = (text) => h("p", { class: "problem", role: "alert" }, text);

function signIn({ login, ended }, act) {
  if (!login || login.stage === "failed") {
    return [
      h("h1", {}, "Get your matches from Steam"),
      h("p", { class: "lead" }, "Sign in once and CS Stats & Demos finds your Premier, Competitive and Wingman matches from the last few weeks and downloads the demos."),
      login && problem(login.message),
      !login && ended && problem("Steam has ended your sign-in. Sign in again to keep getting matches."),
      h("div", { class: "actions" },
        h("button", { class: "button main large", onclick: () => act("login") }, glyph("phone"), login ? "Get a new code" : "Sign in with your phone"),
        h("span", { class: "aside" }, "You approve it in the Steam app, so CS Stats & Demos never sees your password.")),
    ];
  }
  const cancel = h("button", { class: "button", onclick: () => act("cancel") }, "Cancel");
  if (login.stage === "approve") return [h("h1", {}, "Now approve it on your phone"), h("p", { class: "lead", role: "status" }, "The Steam app is asking whether this was you."), h("div", { class: "actions" }, cancel)];
  if (login.stage === "finishing") return [h("h1", {}, "Approved"), h("p", { class: "lead", role: "status" }, "Finishing the sign-in…")];
  return h("div", { class: "scan" },
    login.size > 0 ? code(login) : h("div", { class: "code blank" }),
    h("div", {},
      h("h1", {}, "Scan this with your phone"),
      h("ol", {},
        h("li", {}, "Open the Steam app."),
        h("li", {}, "Tap the shield (Steam Guard), then scan the code."),
        h("li", {}, "Approve the sign-in.")),
      h("div", { class: "actions" }, cancel, h("span", { class: "aside", role: "status" }, login.size > 0 ? "Waiting for your phone… The code changes now and then, just scan the one you see." : "Getting a code from Steam…"))));
}

/** Always dark on white: phones have trouble with the other way round. */
function code({ size, squares }) {
  const create = (tag, attributes) => {
    const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    return node;
  };
  const path = [...squares].map((square, index) => (square === "1" ? `M${index % size} ${Math.floor(index / size)}h1v1h-1z` : "")).join("");
  const svg = create("svg", { viewBox: `-4 -4 ${size + 8} ${size + 8}`, class: "code", role: "img", "aria-label": "Code to scan with the Steam app", "shape-rendering": "crispEdges" });
  svg.append(create("path", { d: path, fill: "#000" }));
  return svg;
}

const tally = (demos) => {
  const count = (state) => demos.filter((demo) => demo.state === state).length;
  return { ready: count("ready"), skipped: count("skipped"), left: count("waiting") + count("working") };
};

function account(status, act) {
  const { left } = tally(status.demos);
  const total = status.demos.length;
  const title = status.busy ? (left && total ? `${total - left} of ${plural(total, "match").replace("matchs", "matches")} done` : "Asking Steam") : left ? `${left} still to get` : status.checkedAt ? "Everything is here" : "Ready for the first look";
  return [
    h("h1", {}, title),
    status.busy
      ? h("p", { class: "lead", role: "status" }, `${status.step}…`)
      : h("p", { class: "lead", role: "status" }, status.checkedAt ? `Last checked ${time(status.checkedAt)}.` : "The first time gets everything Steam still has, which can take a while."),
    status.busy && h("div", { class: "loader", role: "progressbar", "aria-label": "Matches done", "aria-valuenow": total - left, "aria-valuemax": total || 1 }, h("i", { style: { transform: `scaleX(${total ? (total - left) / total : 0})` } })),
    status.error ? problem(left > 0 ? `Stopped before everything was done: ${status.error}. Press the button to carry on.` : status.error)
      : status.problem && !status.busy && problem(status.problem),
    status.login?.stage === "failed" && problem(`You are signed in, but the last step did not work yet: ${status.login.message}`),
    status.otherAccount && problem("This is not the Steam account you last used on this computer. CS Stats & Demos looks for that one in the demos, so it may not find you in these matches."),
    h("div", { class: "actions" },
      !status.busy && h("button", { class: "button main large", onclick: () => act("fetch") }, glyph("down"), "Get new matches"),
      h("span", { class: "aside" }, `Signed in${status.account ? ` as ${status.account}` : ""}${status.until ? ` until ${date(status.until)}` : ""}. `,
        h("button", { class: "link", onclick: () => act("logout") }, "Sign out"))),
  ].filter(Boolean);
}

function list(status) {
  const { demos } = status;
  if (!demos.length) {
    return [status.checkedAt && !status.busy && !status.problem && h("p", { class: "note band" }, "Steam lists no matches with a demo from the last few weeks. If you did play, check that ", h("a", { class: "link", href: "https://steamcommunity.com/my/gcpd/730", target: "_blank", rel: "noreferrer" }, "your match history on Steam"), " shows them.")];
  }
  const days = Map.groupBy(demos, (demo) => (demo.playedAt ? day(demo.playedAt) : "Day unknown"));
  const { ready, skipped, left } = tally(demos);
  const parts = [[ready, "in your matches"], [left, "to go"], [skipped, "skipped"]].filter(([number]) => number > 0).map((part) => part.join(" "));
  return [
    h("section", { class: "band" },
      h("div", { class: "section-head" }, h("h2", {}, "On Steam"), h("span", { class: "soft" }, `${parts.join(", ")}.`)),
      [...days].map(([name, played]) => h("div", { class: "steam-day" }, h("h3", {}, name), h("ol", {}, played.map(row)))),
      h("p", { class: "note" }, "Steam deletes demos after a few weeks, so older matches are not listed.")),
  ];
}

function row(demo) {
  const file = demo.map && fileOf(demo.map);
  const inside = [
    h("span", { class: "steam-map" }, file && art(file, { height: 360 }), file && badge(file)),
    h("b", {}, demo.map ?? "Unknown map"),
    h("span", { class: "soft" }, demo.mode),
    h("span", { class: "soft" }, demo.playedAt ? clock(demo.playedAt) : ""),
    h("span", { class: "steam-fate" }, demo.state === "ready" ? glyph("check") : demo.state === "working" ? h("i", { class: "spin" }) : null, demo.state === "working" ? `${demo.detail}…` : demo.detail),
  ];
  return h("li", { class: demo.state }, demo.match ? h("a", { href: `#/match/${demo.match}` }, inside) : h("div", {}, inside));
}
