// What lies over the picture of a replay, laid out like the game's own broadcast:
// score and clock on top, a team on either side, the kills, and who is watched.
import { icon, iconOf } from "../items.js";
import { SECOND, scoreBefore, tally } from "../round.js";
import { h } from "../ui.js";

const FEED = 8 * SECOND;
const [T, CT] = [2, 3];
const LETTER = { [T]: "T", [CT]: "CT" };
const SIDE = { [T]: "Terrorists", [CT]: "Counter-Terrorists" };
export const clockText = (seconds) => `${Math.floor(Math.ceil(seconds) / 60)}:${String(Math.ceil(seconds) % 60).padStart(2, "0")}`;
export const REASONS = {
  bomb_exploded: "The bomb exploded", bomb_defused: "The bomb was defused",
  t_killed: "All Terrorists died", ct_killed: "All Counter-Terrorists died", time_ran_out: "Time ran out",
};
const money = (value) => `$${value.toLocaleString("en")}`;
/** The game writes places as "BombsiteA" and "TopofMid". */
const placeName = (place) => place.replace(/^Bombsite(.)$/, "Bombsite $1").replace(/^(CT|T|A|B)(?=[A-Z][a-z])/, "$1 ").replace(/([a-z])([A-Z])/g, "$1 $2");

/** Only touches the page when what a part shows has changed. */
function changing(node, draw) {
  let last = null;
  return (key, ...rest) => {
    if (key === last) return;
    last = key;
    node.replaceChildren(...[draw(...rest)].flat().filter(Boolean));
  };
}

/** `me` is the seat of whose match this is, `choose` gets the seat of a player clicked on. */
export function makeHud({ match, me, choose }) {
  const score = h("div", { class: "hud-score" });
  const verdict = h("div", { class: "hud-verdict", "aria-live": "polite" });
  const feed = h("ol", { class: "feed", "aria-label": "Kills" });
  const watching = h("div", { class: "watching" });
  const teams = { [CT]: h("section", { class: "team ct" }), [T]: h("section", { class: "team t" }) };
  const nameOf = (steamId) => match.players.find((player) => player.steamId === steamId)?.name ?? "";
  let rows = [];

  const drawScore = changing(score, (round, before, { left, phase }, teamsNow) => {
    const pips = (side) => h("span", { class: "pips", role: "img", "aria-label": `${teamsNow[side].filter(({ alive }) => alive).length} alive` },
      teamsNow[side].toSorted((a, b) => b.alive - a.alive).map(({ alive }) => h("i", { class: alive ? "" : "dead" })));
    return [
      h("span", { class: "score-side ct" }, pips(CT), h("b", {}, String(before.CT))),
      h("div", { class: `score-clock ${phase}` }, phase === "bomb" && icon("bomb_c4", "Bomb planted", "ui"), h("time", {}, clockText(left)), h("small", {}, `Round ${round.number}`)),
      h("span", { class: "score-side t" }, h("b", {}, String(before.T)), pips(T)),
    ];
  });

  const drawVerdict = changing(verdict, ({ winner, reason }, over) => over && winner && h("p", { class: winner === "T" ? "t" : "ct" }, h("b", {}, `${SIDE[winner === "T" ? T : CT]} win`), REASONS[reason]));

  const drawFeed = changing(feed, (kills) => kills.map((kill) => {
    const who = (steamId, side) => h("b", { class: side === "T" ? "t" : "ct" }, nameOf(steamId));
    return h("li", { class: [kill.attacker, kill.victim].includes(match.player) ? "mine" : "" }, [
      kill.attackerBlind && icon("blind_kill", "While blind", "kill"),
      kill.attacker && kill.attacker !== kill.victim && who(kill.attacker, kill.attackerSide),
      kill.assister && h("span", {}, "+"),
      kill.assister && kill.flashAssist && icon("flashbang_assist", "Flash assist"),
      kill.assister && who(kill.assister, kill.attackerSide),
      icon(kill.weapon === "world" ? "customplayer" : kill.weapon, kill.weapon),
      kill.noScope && icon("noscope", "No scope", "kill"),
      kill.throughSmoke && icon("smoke_kill", "Through smoke", "kill"),
      kill.throughWall && icon("penetrate", "Through a wall", "kill"),
      kill.headshot && icon("icon_headshot", "Headshot", "kill"),
      who(kill.victim, kill.victimSide),
    ].filter(Boolean));
  }));

  const drawWatching = changing(watching, (seat, person, chosen, count) => {
    if (seat === null) return h("p", { class: "flying" }, h("b", {}, "Flying"), "WASD to move, mouse to look, Shift for faster");
    const { name } = match.players[seat];
    return [
      h("div", { class: `watching-health ${LETTER[person.side].toLowerCase()} ${person.health <= 25 ? "low" : ""}` }, h("b", {}, String(person.health)), h("i", { style: { transform: `scaleX(${person.health / 100})` } })),
      h("div", { class: "watching-who" },
        h("b", {}, name, seat === me && h("span", { class: "you" }, "you")),
        h("span", {}, seat !== chosen ? `${match.players[chosen].name} is dead` : placeName(person.place) || SIDE[person.side])),
      person.gun && h("div", { class: "watching-gun" }, icon(iconOf(person.held ?? person.gun), (person.held ?? person.gun).name)),
      h("div", { class: "watching-count" }, [["K", count.kills], ["D", count.deaths], ["A", count.assists]].map(([label, value]) => h("span", {}, h("b", {}, String(value)), label))),
    ];
  });

  /** One player's lines at the side of the picture; `update` keeps them current. */
  function row(round, seat, side) {
    const key = round.sides.slice(0, seat + 1).filter(Boolean).length % 10;
    const { name } = match.players[seat];
    const parts = {
      fill: h("i", { class: "fill" }), key: h("span", { class: "seat" }, String(key)), hp: h("b", { class: "hp" }),
      name: h("span", { class: "name" }, name), kda: h("span", { class: "kda" }), gear: h("span", { class: "carries" }), money: h("span", { class: "money" }),
    };
    const button = h("button", { class: seat === me ? "me" : "", "aria-label": `Watch ${name}`, title: `Watch ${name} (${key})`, onclick: () => choose(seat) }, Object.values(parts));
    return { seat, side, button, parts, look: "" };
  }

  function drawRow(line, person, count, watched) {
    const { button, parts } = line;
    const look = [person.health, person.armor, person.helmet, person.kit, person.money, person.gun?.definition, person.held?.definition, person.grenades.map(({ definition }) => definition), person.bomb, count.kills, count.deaths, line.seat === watched].join();
    if (line.look === look) return;
    line.look = look;
    button.classList.toggle("dead", !person.alive);
    button.classList.toggle("low", person.alive && person.health <= 25);
    button.setAttribute("aria-pressed", String(line.seat === watched));
    parts.fill.style.transform = `scaleX(${person.health / 100})`;
    parts.hp.replaceChildren(person.alive ? String(person.health) : icon("kill", "Dead", "ui"));
    parts.kda.replaceChildren(h("b", {}, String(count.kills)), ` ${count.deaths}`);
    parts.kda.title = `${count.kills} kills, ${count.deaths} deaths`;
    parts.money.textContent = money(person.money);
    const held = (item) => (person.held === item ? "held" : "");
    parts.gear.replaceChildren(...(person.alive ? [
      person.gun && h("i", { class: `gun ${held(person.gun)}` }, icon(iconOf(person.gun), person.gun.name)),
      ...person.grenades.map((item) => h("i", { class: held(item) }, icon(iconOf(item), item.name))),
      person.armor > 0 && h("i", { class: "worn" }, icon(person.helmet ? "armor_helmet" : "armor", `${person.armor} armor`)),
      person.kit && h("i", { class: "worn" }, icon("defuser", "Defuse kit")),
      person.bomb && h("i", { class: "bomb" }, icon("c4", "Bomb")),
    ].filter(Boolean) : []));
  }

  function setRound(round) {
    rows = [];
    for (const side of [CT, T]) {
      const own = round.sides.flatMap((other, seat) => (other === side ? [row(round, seat, side)] : []));
      const worth = h("span", {});
      rows.push(...own);
      teams[side].worth = worth;
      teams[side].setAttribute("aria-label", SIDE[side]);
      teams[side].replaceChildren(h("header", {}, h("b", {}, round.sides[me] ? (round.sides[me] === side ? "Your team" : "Opponents") : SIDE[side]), worth), ...own.map(({ button }) => h("div", {}, button)));
    }
  }

  function update({ round, tick, watched, chosen }) {
    const people = round.sides.map((side, seat) => side && round.player(seat, tick));
    const counts = match.players.map(({ steamId }) => tally(match, steamId, tick));
    const clock = round.clock(tick);
    const over = clock.phase === "over";
    const before = scoreBefore(match, round.number);
    if (over && round.about.winner) before[round.about.winner]++;
    const teamsNow = { [T]: people.filter((person) => person?.side === T), [CT]: people.filter((person) => person?.side === CT) };
    const alive = [T, CT].map((side) => teamsNow[side].filter((person) => person.alive).length);
    drawScore([round.number, before.CT, before.T, clock.phase, clockText(clock.left), alive].join(), round, before, clock, teamsNow);
    drawVerdict(`${round.number}${over}`, round.about, over);
    for (const side of [T, CT]) {
      const worth = `${money(teamsNow[side].reduce((sum, person) => sum + (person.alive ? person.equipment : 0), 0))} in gear`;
      if (teams[side].worth && teams[side].worth.textContent !== worth) teams[side].worth.textContent = worth;
    }
    for (const line of rows) if (people[line.seat]) drawRow(line, people[line.seat], counts[line.seat], watched);
    const recent = round.about.kills.filter((kill) => kill.tick <= tick && kill.tick > tick - FEED);
    drawFeed(`${round.number}:${recent.map((kill) => kill.tick)}`, recent);
    const person = watched === null ? null : people[watched];
    if (watched === null || person) drawWatching(person ? [watched, chosen, person.health, person.place, person.gun?.definition, person.held?.definition, Object.values(counts[watched])].join() : "free", watched, person, chosen, counts[watched]);
  }

  return { nodes: [score, verdict, feed, teams[CT], teams[T], watching], setRound, update, say: (words) => watching.replaceChildren(h("p", { class: "flying" }, h("b", {}, words))) };
}
