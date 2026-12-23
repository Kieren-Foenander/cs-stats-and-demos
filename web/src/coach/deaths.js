// Every death with a reason, and what was against the player in every fight.
import { FEW, TRADE_REACH, group, habit, mean, rate, sum } from "../insights.js";
import { REASONS } from "../reasons.js";
import { figure, h } from "../ui.js";
import { bar, count, counted, few, fightRow, openEvidence, percent, points, reasonName, section, table } from "./parts.js";

const rows = (fights, sign) => [...fights].sort((a, b) => b.cost - a.cost).map((fight) => fightRow(fight, sign));

export function deaths(picked) {
  const { deaths, fights } = picked;
  if (!deaths.length) return [h("p", {}, "No deaths with these filters.")];
  const total = sum(deaths, (death) => death.cost);
  const byEnemy = deaths.filter((death) => death.foe);
  const traded = byEnemy.filter((death) => death.traded);
  const quiet = byEnemy.filter((death) => death.me.shots === 0);
  const signs = Object.keys(REASONS).filter((sign) => !["missed", "outaimed", "alone", "grenade", "fire", "bomb", "ownGoal", "hidden"].includes(sign));
  return [
    h("div", { class: "figures" },
      figure(counted(count(deaths.length), "Your deaths", () => rows(deaths)), "deaths"),
      figure(`−${points(mean(deaths.filter((death) => !death.decided), (death) => death.cost))}%`, "chance to win the round, per death"),
      figure(counted(percent(rate(byEnemy, (death) => death.traded)), "Deaths a teammate traded", () => rows(traded)), "traded by a teammate"),
      figure(counted(percent(rate(byEnemy, (death) => death.me.shots === 0)), "Deaths without firing a bullet", () => rows(quiet)), "without firing back")),
    section("Why you died", "Each death counts once, under the plainest reason. The cost is how much your team's chance to win the round fell, less what a trade won back.",
      table([["Reason", "left"], ["What it means", "left wide hide"], ["Deaths"], ["Share", "left"], ["Cost each"], ["Of all cost"]],
        group(deaths, (death) => death.me.signs[0]).map(({ name, items }) => ({
          open: () => openEvidence(reasonName(name), rows(items, name), REASONS[name].about),
          cells: [
            reasonName(name), REASONS[name].about, count(items.length), bar(items.length / deaths.length),
            `${points(mean(items.filter((death) => !death.decided), (death) => death.cost))}%`,
            percent(sum(items, (death) => death.cost) / (total || 1)),
          ],
        })))),
    section("What was against you", `How often you fight at a disadvantage, and what it does to your chance. A fight can have several. ${picked.side ? "" : "The others are the nine players in your matches."}`,
      table([["In the fight", "left"], ["Your fights"], ["Others'"], ["Won with it", "left"], ["Won without", "left"], [""]],
        signs.map((sign) => habit(sign, picked)).filter(({ items }) => items.length).sort((a, b) => b.items.length - a.items.length).map((item) => ({
          open: () => openEvidence(reasonName(item.sign), rows(item.items, item.sign), `${REASONS[item.sign].about} You won ${item.wins} of these ${item.items.length}.`),
          cells: [reasonName(item.sign), percent(item.share), item.others == null ? "" : percent(item.others), bar(item.winRate, "bad"), bar(item.usual, "good"), few(item.items.length, FEW)],
        })))),
    section("How far your nearest teammate was", "When you died, and how often someone then killed the enemy who got you within 5 seconds.",
      table([["Nearest teammate", "left"], ["Deaths"], ["Traded", "left"], [""]],
        [["Less than 10 m", 0, 400], ["10 to 20 m", 400, TRADE_REACH], ["20 to 33 m", TRADE_REACH, 1300], ["Further away", 1300, Infinity]].map(([label, from, to]) => {
          const items = byEnemy.filter(({ me }) => me.nearestMate != null && me.nearestMate >= from && me.nearestMate < to);
          return { open: () => openEvidence(label, rows(items)), cells: [label, count(items.length), bar(rate(items, (death) => death.traded), "good"), few(items.length, FEW)] };
        }))),
    section("Where your crosshair was", "Degrees between your crosshair and the enemy as they came into view, for fights that began right then. 5° is about the width of a player 9 metres away.",
      table([["Crosshair off by", "left"], ["Fights"], ["Won", "left"], [""]],
        [["Less than 3°", 0, 3], ["3 to 6°", 3, 6], ["6 to 10°", 6, 10], ["10 to 15°", 10, 15], ["15 to 25°", 15, 25], ["More than 25°", 25, 181]].map(([label, from, to]) => {
          const items = fights.filter((fight) => fight.sight != null && fight.fire - fight.sight <= 64 && fight.me.offAtSight != null && fight.me.offAtSight >= from && fight.me.offAtSight < to);
          return { open: () => openEvidence(`Crosshair off by ${label.toLowerCase()}`, rows(items)), cells: [label, count(items.length), bar(rate(items, (fight) => fight.won)), few(items.length, FEW)] };
        }))),
  ];
}
