// What both teams could afford, and what the player did with theirs.
import { FEW, group, mean, rate, sum } from "../insights.js";
import { figure, h } from "../ui.js";
import { bar, count, counted, few, openEvidence, percent, roundRow, section, table } from "./parts.js";

const BUYS = { pistol: "Pistol round", eco: "Saving", force: "Half buy", full: "Full buy" };
const ORDER = ["full", "force", "eco"];
const dollars = (value) => `$${Math.round(value).toLocaleString("en")}`;
/** The same steps the server uses for a team's average, see rounds.rs. */
const personal = (worth) => (worth >= 3500 ? "full" : worth >= 1500 ? "force" : "eco");

export function money({ rounds }) {
  const known = rounds.filter((round) => round.me && round.ours && round.theirs);
  const bought = known.filter((round) => round.ours.buy !== "pistol");
  const more = ({ ours, theirs, me }) => `Your team ${dollars(ours.equipment)} each, they ${dollars(theirs.equipment)}. You ${dollars(me.equipment)} with ${dollars(me.money)} to spend`;
  const rows = (items) => items.map((round) => roundRow(round, more(round)));
  const apart = bought.filter(({ me, matesEquipment }) => Math.abs(me.equipment - matesEquipment) >= 1500 && personal(me.equipment) !== personal(matesEquipment));
  const richer = apart.filter(({ me, matesEquipment }) => me.equipment > matesEquipment);
  const poorer = apart.filter(({ me, matesEquipment }) => me.equipment < matesEquipment);
  const could = poorer.filter(({ me }) => me.money >= 3700);
  const died = known.filter(({ me }) => me.died);
  const saved = known.filter((round) => !round.won && round.me.kept >= 2500);
  const line = (label, items, about) => ({
    open: () => openEvidence(label, rows(items), about),
    cells: [label, about, count(items.length), bar(rate(items, (round) => round.won)), few(items.length, FEW)],
  });
  const odds = (items) => (items.length ? h("span", { class: "cell" }, counted(percent(rate(items, (round) => round.won)), "Rounds with these buys", () => rows(items)), h("span", { class: "soft" }, `${count(items.length)} rounds`), few(items.length, FEW)) : h("span", { class: "soft" }, "never"));
  const pistols = known.filter((round) => round.ours.buy === "pistol");
  return [
    h("div", { class: "figures" },
      figure(counted(percent(rate(pistols, (round) => round.won)), "Pistol rounds", () => rows(pistols)), `of ${count(pistols.length)} pistol rounds won`),
      figure(dollars(mean(known, ({ me }) => me.equipment)), "worth of gear on you, per round"),
      figure(dollars(sum(saved, ({ me }) => me.kept) / (saved.length || 1)), "worth saved when you lived through a lost round"),
      figure(counted(count(saved.length), "Lost rounds you saved your gear in", () => rows(saved)), "lost rounds with gun saved")),
    section("Rounds won by what both teams bought", "Judged by the average worth of what each player carried as the round began: a full buy is $3,500 or more, saving is less than $1,500.",
      h("div", { class: "scroll" }, h("table", { class: "facts grid" },
        h("thead", {}, h("tr", {}, h("th", { class: "left" }, "Your team"), ORDER.map((buy) => h("th", { class: "left" }, `They: ${BUYS[buy].toLowerCase()}`)))),
        h("tbody", {}, ORDER.map((ours) => h("tr", {}, h("td", { class: "left" }, BUYS[ours]), ORDER.map((theirs) =>
          h("td", { class: "left" }, odds(bought.filter((round) => round.ours.buy === ours && round.theirs.buy === theirs)))))))))),
    section("When you bought differently from your team", `Your gear was at least $1,500 away from your teammates' average in ${percent(apart.length / (bought.length || 1))} of rounds after the pistol round.`,
      table([["", "left"], ["", "left wide hide"], ["Rounds"], ["Won", "left"], [""]], [
        line("You had more", richer, "Your team saved or bought less, and you bought up."),
        line("You had less", poorer, "Your team bought and you had less."),
        line("You could have bought", could, "Your team bought, and you had $3,700 or more to spend but did not match them."),
        line("In step", bought.filter((round) => !apart.includes(round)), "The rest, to compare with."),
      ])),
    section("What you died with", null,
      table([["You had", "left"], ["Deaths"], ["Worth each"], ["Round won", "left"]],
        group(died, ({ me }) => personal(me.equipment)).map(({ name, items }) => ({ open: () => openEvidence(`Died with: ${BUYS[name].toLowerCase()}`, rows(items)), cells: [{ full: "$3,500 or more", force: "$1,500 to $3,500", eco: "Less than $1,500" }[name], count(items.length), dollars(mean(items, ({ me }) => me.equipment)), bar(rate(items, (round) => round.won))] })))),
  ];
}
