// How Duels and their bullets are put into words.
import { GROUPS, VERDICTS } from "./body.js";
import { h, metres } from "./ui.js";

export const played = (duel) => duel.mine.shots + duel.theirs.shots > 0;
/** Knives have a name per side and skin in Demos. */
export const weapon = (name) => (!name ? "nothing" : /knife|bayonet|karambit|daggers/i.test(name) ? "knife" : name);
export const matchup = (duel) => `Your ${weapon(duel.weapon)} vs ${weapon(duel.enemyWeapon)}`;
export const headline = (duel, enemy) => ({ won: `You killed ${enemy}`, lost: `${enemy} killed you`, open: `You and ${enemy}, no kill` })[duel.outcome];

/** Explains the colours; only lists the ones on screen. */
export function verdictKey(shots, counts = false) {
  return h("ul", { class: "key" }, Object.entries(VERDICTS).map(([key, { color, label, detail }]) => {
    const count = shots.filter((shot) => shot.verdict === key).length;
    return count > 0 && h("li", {}, h("i", { style: { background: color } }), h("b", {}, counts ? `${label} ${count}` : label), h("span", {}, detail));
  }));
}

/** Every bullet in order as a mark in the colour of what became of it; hits stand taller, and the one that killed tallest. */
export const bullets = (shots) => h("span", { class: "bullets", role: "img", "aria-label": `${shots.filter((shot) => shot.hit).length} of ${shots.length} hit` },
  shots.map((shot) => h("i", { class: shot.hit?.kill ? "kill" : shot.hit ? "hit" : "", style: { background: VERDICTS[shot.verdict].color } })));

/** CS2 units are inches. */
export const inches = (units) => (units * 2.54 >= 100 ? `${((units * 2.54) / 100).toFixed(1)} m` : `${(units * 2.54).toFixed(0)} cm`);

export function outcome(shot) {
  if (shot.hit) return `${VERDICTS[shot.verdict].label}, ${GROUPS[shot.hit.group] ?? "body"}, ${shot.hit.damage} damage${shot.hit.kill ? ", kill" : ""}`;
  return { spreadMiss: "Unlucky miss, spread", aimMiss: `Missed by ${inches(shot.miss)}`, blocked: "Blocked by something" }[shot.verdict];
}

/** The same in pieces, for a list: what became of it, where, and how much it did. */
export function landed(shot) {
  const { label } = VERDICTS[shot.verdict];
  if (shot.hit) return { label, detail: GROUPS[shot.hit.group] ?? "body", damage: String(shot.hit.damage) };
  return { label, detail: { spreadMiss: "spread pulled it off", aimMiss: `by ${inches(shot.miss)}`, blocked: "something was in the way" }[shot.verdict], damage: "" };
}

/** One sentence on why a bullet did what it did. */
export function explain(shot, enemy) {
  const gun = shot.mine ? "Your gun" : "Their gun";
  const target = shot.mine ? enemy : "you";
  const part = shot.hit && (GROUPS[shot.hit.group] ?? "body");
  const text = {
    hit: `${gun} was on ${target}, and the bullet hit the ${part}.`,
    luckyHit: `${gun} pointed just off ${target}, but random spread carried the bullet into the ${part}.`,
    spreadMiss: `${gun} was on ${target}, but random spread carried the bullet wide.`,
    aimMiss: `${gun} pointed ${inches(shot.aimMiss)} off ${target}, so the bullet missed.`,
    blocked: `${gun} was on ${target}, but the bullet did no damage. Something was probably in the way.`,
  }[shot.verdict];
  return `Bullet ${shot.number}. ${text}${shot.speed > 80 ? ` ${shot.mine ? "You were" : "They were"} moving, which adds spread.` : ""}`;
}
