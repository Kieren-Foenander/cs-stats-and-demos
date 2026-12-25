import { closeEvidence, leaveEvidence, replayLink, returnEvidence, section } from "../coach/parts.js";
import { momentCard, momentLink, momentName, strip } from "../films.js";
import { movieFor } from "../movies.js";
import { arrangeMatch } from "../insights.js";
import { duelList } from "../match/duels.js";
import { deathList, moments } from "../match/moments.js";
import { roundStory } from "../match/rounds.js";
import { scoreboard } from "../match/scoreboard.js";
import { api, art, badge, day, figure, h, mapName, premier, premierOf, resultClass, signed, tone, viewOf, word } from "../ui.js";

const readInsights = (id) => fetch(`/api/insights/${id}`).then((reply) => reply.json());

export async function matchPage(id) {
  const [report, first] = await Promise.all([api(`matches/${id}`), readInsights(id)]);
  const { stats } = report;
  document.title = `${mapName(report.map)} ${stats.roundsFor}:${stats.roundsAgainst} · CS Stats & Demos`;
  const about = h("div", {});
  const duels = h("div", {}, h("p", { class: "soft" }, "Reading the demo…"));
  const halves = h("div", { class: "halves" });
  const actions = h("div", { class: "actions" });
  let timer = 0;

  function show(insights) {
    if (!insights.rounds) {
      const waiting = !insights.missing && insights.progress?.working;
      about.replaceChildren(
        h("p", { class: "problem" }, waiting ? "Working out this match. The rounds and the scoreboard will show up here in a moment."
          : insights.missing === "gone" ? "The demo of this match is no longer on disk, so only its summary is left."
            : "This demo could not be analysed, so only its summary is shown."),
        h("div", { class: "figures" },
          figure(`${stats.kast.toFixed(0)}%`, "KAST"),
          figure(`${stats.headshotPercent.toFixed(0)}%`, "headshot kills"),
          figure(stats.tradeKills, "trade kills"),
          figure(stats.utilityDamage, "grenade damage"),
          figure(stats.enemiesFlashed, "enemies flashed")));
      if (waiting) timer = setTimeout(async () => show(await readInsights(id).catch(() => insights)), 2000);
      return;
    }
    const match = arrangeMatch(insights, report);
    halves.replaceChildren(...halfScores(match));
    const rank = premierOf(match.rank);
    const best = [...(report.highlights ?? [])].sort((a, b) => b.score - a.score);
    const opening = match.rounds.find(({ me }) => me);
    actions.replaceChildren(...[
      opening && h("a", { class: "button main", href: replayLink(match, opening, opening.live + 3 * 64) }, "Watch from the start"),
      best[0] && h("a", { class: "button", href: momentLink(report, best[0]) }, `${momentName(best[0])} in round ${best[0].round}`),
      rank && h("span", { class: "rank" }, premier(rank.after), rank.moved !== null && h("b", { class: tone(rank.moved) }, signed(rank.moved))),
    ].filter(Boolean));
    about.replaceChildren(...[
      section("Round by round", null, roundStory(match)),
      section("Scoreboard", "Pick a number to see the rounds behind it.", scoreboard(match)),
      best.length > 0 && section("Your best moments", null, strip(best.map((moment) => momentCard(report, moment, { movie: movieFor(report, moment) })), "Your best moments")),
      section("Rounds you decided", "How far your own kills and deaths moved your team's chance to win.", moments(match)),
      section("Why you died", null, deathList(match)),
    ].filter(Boolean));
  }
  show(first);
  api(`matches/${id}/duels`).then(
    (data) => duels.replaceChildren(...duelList(id, data).filter(Boolean)),
    () => duels.replaceChildren(h("p", { class: "soft" }, "There is no demo on disk to read them from.")));

  const page = h("main", { class: "match" },
    h("section", { class: "hero" },
      art(report.map, { view: viewOf(id), eager: true }),
      h("div", { class: "wrap hero-split" },
        h("div", {},
          h("div", { class: "over with-badge" }, badge(report.map), h("span", {}, `${word(stats.result)}, ${day(report.playedAt)}`)),
          h("h1", { class: "versus" }, h("span", {}, mapName(report.map)), h("span", { class: `score ${resultClass(stats.result)}` }, `${stats.roundsFor}:${stats.roundsAgainst}`)),
          halves,
          h("dl", { class: "line-up" }, [["Kills", stats.kills], ["Deaths", stats.deaths], ["Assists", stats.assists], ["Rating", stats.rating.toFixed(2)], ["Damage a round", stats.adr.toFixed(0)]].map(([label, value]) => h("div", {}, h("dt", {}, label), h("dd", {}, value)))),
          actions),
        report.insights?.length > 0 && h("div", { class: "coach-notes" }, h("h2", {}, "Coach's notes"), h("ul", {}, report.insights.map((note) => h("li", {}, plain(note)))), h("a", { class: "link", href: `#/coach?map=${report.map}` }, `Your habits on ${mapName(report.map)}`)))),
    h("div", { class: "wrap" }, about, section("Duels", null, duels)));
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

/** Stored notes come with dashes and semicolons; short sentences read faster. */
const plain = (note) => note.replace(/\s*[—;]\s*(\w)/g, (_, letter) => `. ${letter.toUpperCase()}`);

/** What each half ended as, with the side the player was on. */
function halfScores(match) {
  const halves = [];
  for (const { side, won } of match.rounds) {
    if (won === null) continue;
    if (halves.at(-1)?.side !== side) halves.push({ side, us: 0, them: 0 });
    halves.at(-1)[won ? "us" : "them"]++;
  }
  return halves.map(({ side, us, them }) => h("span", { class: side.toLowerCase() }, h("b", {}, `${us}:${them}`), h("span", {}, `as ${side}`)));
}
