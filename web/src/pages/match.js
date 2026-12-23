import { closeEvidence, leaveEvidence, returnEvidence, section } from "../coach/parts.js";
import { arrangeMatch } from "../insights.js";
import { duelList } from "../match/duels.js";
import { deathList, moments } from "../match/moments.js";
import { roundStory } from "../match/rounds.js";
import { scoreboard } from "../match/scoreboard.js";
import { api, figure, h, mapName, resultClass, when } from "../ui.js";

const PREMIER = 11;
const readInsights = (id) => fetch(`/api/insights/${id}`).then((reply) => reply.json());

export async function matchPage(id) {
  const [report, first] = await Promise.all([api(`matches/${id}`), readInsights(id)]);
  const { stats } = report;
  document.title = `${mapName(report.map)} ${stats.roundsFor}:${stats.roundsAgainst} · omarCS`;
  const about = h("div", {});
  const duels = h("div", {}, h("p", { class: "soft" }, "Reading the demo…"));
  const rank = h("span", { class: "soft" });
  let timer = 0;

  function show(insights) {
    if (!insights.rounds) {
      const waiting = !insights.missing && insights.progress?.working;
      about.replaceChildren(
        h("p", { class: "problem" }, waiting ? "Working out this match. The rounds and the scoreboard will show up here in a moment."
          : insights.missing === "gone" ? "The demo of this match is no longer on disk, so only its summary is left."
            : "This demo could not be analysed, so only its summary is shown."),
        h("div", { class: "figures" },
          figure(stats.rating.toFixed(2), "rating"),
          figure(stats.kills, "kills"),
          figure(stats.deaths, "deaths"),
          figure(stats.assists, "assists"),
          figure(stats.adr.toFixed(0), "damage per round")));
      if (waiting) timer = setTimeout(async () => show(await readInsights(id).catch(() => insights)), 2000);
      return;
    }
    const match = arrangeMatch(insights, report);
    if (match.rank?.kind === PREMIER && match.rank.after) {
      const moved = match.rank.after - match.rank.before;
      rank.replaceChildren(`Premier ${match.rank.after.toLocaleString("en")}`, match.rank.before > 0 && h("b", { class: `num ${moved < 0 ? "lost" : "won"}` }, ` ${moved < 0 ? "−" : "+"}${Math.abs(moved)}`) || "");
    }
    about.replaceChildren(
      section("Scoreboard", "Pick a number to see the rounds behind it.", scoreboard(match)),
      section("Round by round", "Dots are your kills, a cross is your death. Below them, what your team and the enemies had bought.", roundStory(match)),
      section("Your key rounds", "How far your own kills and deaths moved your team's chance to win.", moments(match)),
      section("Your deaths", null, deathList(match)));
  }
  show(first);
  api(`matches/${id}/duels`).then(
    (data) => duels.replaceChildren(...duelList(id, data).filter(Boolean)),
    () => duels.replaceChildren(h("p", { class: "soft" }, "There is no demo on disk to read them from.")));

  const page = h("main", { class: "page" },
    h("nav", { class: "crumbs" }, h("a", { href: "#/" }, "Matches"), h("span", {}, mapName(report.map))),
    h("div", { class: "top" },
      h("h1", {}, mapName(report.map)),
      h("span", { class: `num ${resultClass(stats.result)}` }, `${{ W: "Won", L: "Lost" }[stats.result] ?? "Tied"} ${stats.roundsFor}:${stats.roundsAgainst}`),
      h("span", { class: "soft" }, when(report.playedAt)), rank),
    about,
    section("Duels", null, duels));
  page.mounted = () => {
    closeEvidence();
    returnEvidence();
    return () => {
      clearTimeout(timer);
      leaveEvidence();
    };
  };
  return page;
}
