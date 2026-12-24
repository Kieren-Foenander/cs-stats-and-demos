// Why fights are lost, in words. Keys are the reasons in insights/fights.rs.
import { metres } from "./ui.js";

/**
 * `short` names a death's reason in a table, `about` explains the rule behind
 * it, `habit` is the problem said to the player and `drill` what to do about
 * it. `drill` gets the places where it happened most, already in words.
 */
export const REASONS = {
  flashed: {
    short: "Flashed", about: "At least a second of blindness was left when they started shooting.",
    habit: "You fight while flashed",
    drill: (places) => `Turn away as soon as you see or hear a flash, and step behind cover until your sight is back instead of shooting blind. It happened most ${places}.`,
  },
  handsFull: {
    short: "Gun not ready", about: "Reloading, or holding a knife, grenade or the bomb, when they started shooting.",
    habit: "You get caught without your gun ready",
    drill: (places) => `Get your gun out before the last corner, not after it. Reload and pull out grenades only behind cover. Watch the examples and stop each one at the moment you should have switched. It happened most ${places}.`,
  },
  hidden: { short: "Through smoke or wall", about: "The bullet that killed you came through a smoke or a wall." },
  unseen: {
    short: "From the side or behind", about: "They were off your screen when they appeared or first shot.",
    habit: "Enemies get you from the side or behind",
    drill: (places) => `Before you hold a spot, ask where else someone can come from and pick a place that leaves only one of those open. In a replay, look at what you had not cleared yet. It happened most ${places}.`,
  },
  secondTry: {
    short: "Went back for more", about: "They had hit you moments before. You got away and met them again.",
    habit: "You go back to an enemy who just hit you",
    drill: () => "After taking damage, change position or wait for a teammate. They still have their crosshair on the spot you left.",
  },
  hurt: {
    short: "Low on health", about: "40 health or less before the fight began.",
    habit: "You take fights while low on health",
    drill: (places) => `At 40 health or less let someone else go first: hold an angle, trade a teammate, or throw your grenades. It happened most ${places}.`,
  },
  outgunned: {
    short: "Pistol against a rifle", about: "You had a pistol and they had a rifle or a sniper rifle.",
    habit: "You meet rifles with a pistol",
    drill: (places) => `On rounds without a rifle, look for fights up close or two against one, and stay out of long angles. It happened most ${places}.`,
  },
  outnumbered: {
    short: "More than one enemy", about: "At least two enemies had a clear line to you and were turned your way.",
    habit: "You fight two enemies at once",
    drill: (places) => `Open up one angle at a time. Step out only as far as the first enemy, then move on. It happened most ${places}.`,
  },
  walkedIn: {
    short: "Ran into a held angle", about: "You were running when you came into view and they were standing still, waiting.",
    habit: "You run into enemies who are waiting",
    drill: (places) => `Slow down for the last corner, jiggle or shoulder peek to draw a shot, or flash first. It happened most ${places}.`,
  },
  moving: {
    short: "Shooting while moving", about: "From 18 metres or more, at least half your bullets left while you were too fast for your gun.",
    habit: "You shoot rifles on the move from far away",
    drill: (places) => `Tap the opposite key to stop, then shoot. On an empty map, strafe and fire one bullet at a wall each time you stop until every bullet lands on one spot. Up close it does not matter much. It happened most ${places}.`,
  },
  crosshairOff: {
    short: "Crosshair in the wrong place", about: "Your crosshair was more than 15° away when they came into view, but they were on your screen.",
    habit: "Your crosshair is not where the enemy appears",
    drill: (places) => `Walk your usual routes on an empty map and keep the crosshair at head height on the edge of the next corner. Start ${places}, where it happened most.`,
  },
  missed: { short: "Shot first, still lost", about: "Your first bullet came before theirs." },
  outaimed: { short: "Lost the shootout", about: "None of the other reasons applied: you saw each other and they won." },
  alone: {
    short: "Nobody near", about: "The nearest living teammate was 20 metres away or more, too far to trade.",
    habit: "You die too far from your teammates",
    drill: (places) => `Before you take a fight, check your radar for a teammate who can shoot back within a couple of seconds. If there is none, hold instead of peeking. It happened most ${places}.`,
  },
  grenade: { short: "Grenade", about: "A grenade finished you off." },
  fire: { short: "Fire", about: "You burned." },
  bomb: { short: "Bomb", about: "The bomb went off next to you." },
  ownGoal: { short: "Not the enemy", about: "A fall, a teammate or your own grenade." },
};

const HANDS = { reloading: "You were reloading or had no bullets left", knife: "You had your knife out", grenade: "You had a grenade in your hand", bomb: "You had the bomb in your hand" };
const BLIND_BY = { enemy: "an enemy", teammate: "a teammate", themselves: "your own flash" };

/** One reason with the numbers that prove it, said to the one who died. */
export function evidence(sign, fight, me = fight.me, foe = fight.foe) {
  const degrees = (value) => `${Math.round(value)}°`;
  switch (sign) {
    case "flashed": return `Blinded by ${BLIND_BY[me.blindBy]}, ${me.blind.toFixed(1)} s left`;
    case "handsFull": return HANDS[me.hands];
    case "hidden": return fight.throughSmoke ? "Shot through a smoke" : "Shot through a wall";
    case "unseen": return `They came from ${degrees(Math.max(me.offAtFire ?? 0, me.offAtSight ?? 0))} off your crosshair, outside your view`;
    case "secondTry": return "They had hit you moments before, and you met them again";
    case "hurt": return `You had ${me.health} health left`;
    case "outgunned": return `Your ${me.weapon} against their ${foe.weapon}`;
    case "outnumbered": return `${me.facing} enemies could shoot at you`;
    case "walkedIn": return "You ran into view, they were standing still";
    case "moving": return `${me.shots === 1 ? "Your only bullet" : `${me.movingShots} of your ${me.shots} bullets`} left while moving, ${metres(fight.distance)} away`;
    case "crosshairOff": return `Your crosshair was ${degrees(me.offAtSight)} off when they appeared`;
    case "missed": return `You shot first and hit ${me.hits} of ${me.shots}`;
    case "outaimed": return me.shots ? `They won the shootout. You hit ${me.hits} of ${me.shots}` : "You died before firing";
    case "alone": return `Your nearest teammate was ${metres(me.nearestMate)} away`;
    case "grenade": return "Killed by a grenade";
    case "fire": return "Burned";
    case "bomb": return "Caught by the bomb";
    default: return "A fall, a teammate or your own grenade";
  }
}

/** The game's names for spots, like `BombsiteA` and `TopofMid`, as people say them. */
export function placeName(place) {
  if (!place) return "somewhere unnamed";
  const site = /^Bombsite([AB])$/.exec(place);
  if (site) return `${site[1]} site`;
  const words = place.replace(/of(?=[A-Z])/g, " of ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/\b(CT|T|A|B)(?=[A-Z][a-z])/g, "$1 ").split(" ");
  return words.map((word, index) => (index && word.length > 2 ? word.toLowerCase() : word)).join(" ");
}
