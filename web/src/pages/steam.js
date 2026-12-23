import { h } from "../ui.js";

const time = (iso) => new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const date = (iso) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });

async function ask(path = "", method = "GET") {
  const response = await fetch(`/api/steam${path}`, { method });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error);
  return body;
}

export async function steamPage() {
  document.title = "Steam · omarCS";
  let status = await ask();
  let trouble = "";
  let shown = "";
  let gone = false;
  let timer = 0;
  let asked = 0;
  const content = h("div", {});

  const render = () => {
    // Drawing only what changed keeps buttons and links steady.
    const now = JSON.stringify([status, trouble]);
    if (now === shown) return;
    shown = now;
    content.replaceChildren(
      ...[trouble && h("p", { class: "problem", role: "alert" }, trouble), status.signedIn ? account(status, act) : signIn(status, act)].flat().filter(Boolean));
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
    } catch (problem) {
      if (turn !== asked) return;
      trouble = problem instanceof TypeError ? "omarCS is not running any more. Start it again with `omarcs serve`." : problem.message;
    }
    if (gone) return;
    render();
    timer = setTimeout(update, status.busy || waiting(status) ? 1000 : 10000);
  }
  const act = (action) => update(`/${action}`, "POST");

  render();
  const page = h("main", { class: "page" },
    h("nav", { class: "crumbs" }, h("a", { href: "#/" }, "Matches"), h("span", {}, "Steam")),
    h("div", { class: "top" }, h("h1", {}, "Get matches from Steam")),
    content);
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

function signIn({ login, ended }, act) {
  const start = (label) => h("button", { class: "button strong", onclick: () => act("login") }, label);
  if (!login || login.stage === "failed") {
    return [
      login && h("p", { class: "problem", role: "alert" }, login.message),
      !login && ended && h("p", { class: "problem" }, "Steam has ended your sign-in. Sign in again to keep getting matches."),
      h("p", { class: "note" }, "Steam keeps a list of your Premier, Competitive and Wingman matches from the last few weeks. Sign in once and omarCS can read that list and download the demos. You approve it with the Steam app on your phone, so omarCS never sees your password."),
      start(login ? "Get a new code" : "Sign in with your phone"),
    ];
  }
  const cancel = h("button", { class: "button", onclick: () => act("cancel") }, "Cancel");
  const step = (text) => h("p", { class: "step", role: "status" }, text);
  if (login.stage === "approve") return [step("Approve on your phone…"), h("p", { class: "note" }, "The Steam app is asking whether this was you."), cancel];
  if (login.stage === "finishing") return step("Approved. Finishing the sign-in…");
  return h("div", { class: "scan" },
    login.size > 0 ? code(login) : h("div", { class: "code empty" }),
    h("div", {},
      h("ol", {},
        h("li", {}, "Open the Steam app on your phone."),
        h("li", {}, "Tap the shield (Steam Guard), then scan the code."),
        h("li", {}, "Approve the sign-in.")),
      step(login.size > 0 ? "Waiting for your phone…" : "Getting a code from Steam…"),
      h("p", { class: "soft" }, "The code changes now and then. That is normal, just scan the one you see."),
      cancel));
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

function account(status, act) {
  const { demos } = status;
  const count = (state) => demos.filter((demo) => demo.state === state).length;
  const left = count("waiting") + count("working");
  return [
    h("p", { class: "note" }, `Signed in${status.account ? ` as ${status.account}` : ""}. `,
      status.until && `Steam will ask you to sign in again around ${date(status.until)}. `,
      h("button", { class: "link", onclick: () => act("logout") }, "Sign out")),
    status.otherAccount && h("p", { class: "problem" }, "This is not the Steam account you last used on this computer. omarCS looks for that one in the demos, so it may not find you in these matches."),
    status.login?.stage === "failed" && h("p", { class: "problem", role: "alert" }, `You are signed in, but the last step did not work yet: ${status.login.message}`),
    h("div", { class: "fetch" },
      h("button", { class: "button strong", disabled: status.busy, onclick: () => act("fetch") }, "Get new matches"),
      h("span", { class: "soft", role: "status" }, status.busy ? `${status.step}…${left > 0 && demos.length ? ` ${left} to go.` : ""}` : status.checkedAt ? `Last checked ${time(status.checkedAt)}.` : "Not checked yet. The first time gets everything Steam still has, which can take a while.")),
    status.error ? h("p", { class: "problem", role: "alert" }, left > 0 ? `Stopped before everything was done: ${status.error}. Press the button to carry on.` : status.error)
      : status.problem && !status.busy && h("p", { class: "problem", role: "alert" }, status.problem),
    demos.length > 0 ? table(demos)
      : status.checkedAt && !status.busy && !status.problem && h("p", {}, "Steam lists no matches with a demo from the last few weeks. If you did play, check that ", h("a", { class: "link", href: "https://steamcommunity.com/my/gcpd/730", target: "_blank", rel: "noreferrer" }, "your match history on Steam"), " shows them."),
    demos.length > 0 && h("p", { class: "note later" },
      `${demos.length} ${demos.length === 1 ? "match" : "matches"} with a demo: ${[[count("ready"), "in your matches"], [left, "to go"], [count("skipped"), "skipped"]].filter(([number]) => number > 0).map((part) => part.join(" ")).join(", ")}. `,
      "Steam deletes demos after a few weeks, so older matches are not listed."),
  ];
}

function table(demos) {
  const color = { ready: "won", working: "", waiting: "soft", skipped: "soft" };
  return h("div", { class: "scroll" }, h("table", { class: "plain" },
    h("thead", {}, h("tr", {}, ["Map", "Kind", "Played", "Demo"].map((label) => h("th", { class: "left" }, label)))),
    h("tbody", {}, demos.map((demo) => {
      const map = demo.map ?? "Unknown map";
      return h("tr", {},
        h("td", { class: "left" }, demo.match ? h("a", { href: `#/match/${demo.match}` }, map) : map),
        h("td", { class: "left soft" }, demo.mode),
        h("td", { class: "left soft" }, demo.playedAt ? time(demo.playedAt) : "Unknown"),
        h("td", { class: `left ${color[demo.state]}` }, demo.state === "working" ? `${demo.detail}…` : demo.detail));
    }))));
}
