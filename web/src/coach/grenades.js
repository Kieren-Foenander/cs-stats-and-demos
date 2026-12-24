// What the player's grenades did, and the throws they keep coming back to.
import { configName, group, has, lineups, mean, practiceConfig, rate, setpos, sum } from "../insights.js";
import { placeName } from "../reasons.js";
import { figure, h, mapName, plural } from "../ui.js";
import { bar, count, counted, fightRow, half, openEvidence, percent, replayLink, score, section, table } from "./parts.js";
import { picture } from "./picture.js";

const NAMES = { smoke: "Smoke", flash: "Flash", he: "HE grenade", molotov: "Molotov", incendiary: "Incendiary", decoy: "Decoy" };
const PRICES = { smoke: 300, flash: 200, he: 300, molotov: 400, incendiary: 500, decoy: 50 };
const COLORS = { smoke: "#abb9ba", flash: "#f3f1ea", he: "#ee6a5f", molotov: "#e3a63f", incendiary: "#e3a63f", decoy: "#82959a" };
const STANCES = { standing: "standing", crouching: "crouching", walking: "walking", running: "running", jumping: "jump throw" };
const CLICKS = { left: "", right: ", right click", both: ", both buttons" };
/** Blindness shorter than this rarely decides anything. */
const GOOD_FLASH = 1.5;

const enemies = ({ blinded }) => blinded.filter((hit) => hit.enemy && hit.seconds >= GOOD_FLASH);
const friends = ({ blinded, match }) => blinded.filter((hit) => !hit.enemy && hit.seat !== match.owner && hit.seconds >= GOOD_FLASH);
const words = (thrown) => {
  const name = (hit) => (hit.seat === thrown.match.owner ? "you" : thrown.match.players[hit.seat].name);
  const blinded = thrown.blinded.filter((hit) => hit.seconds >= 0.5).map((hit) => `${name(hit)} ${hit.seconds.toFixed(1)} s${hit.enemy ? "" : hit.seat === thrown.match.owner ? "" : " (teammate)"}${hit.died ? ", killed while blind" : ""}`);
  return [thrown.damage && `${thrown.damage} damage`, thrown.teamDamage && `${thrown.teamDamage} to teammates`, blinded.length && `Blinded ${blinded.join("; ")}`].filter(Boolean).join(". ") || (thrown.kind === "smoke" ? "" : "Hit nobody");
};
const row = (thrown) => ({
  href: replayLink(thrown.match, thrown.round, thrown.tick),
  title: `${NAMES[thrown.kind]} from ${placeName(thrown.place)} to ${placeName(thrown.landPlace)}`,
  detail: `${mapName(thrown.match.map)} ${score(thrown.match)}, round ${thrown.round.number}, ${STANCES[thrown.stance]}${CLICKS[thrown.click]}`,
  more: words(thrown),
});

export function grenades(picked, filters) {
  const { throws, rounds, deaths } = picked;
  const played = rounds.filter((round) => round.me);
  const of = (...kinds) => throws.filter((thrown) => kinds.includes(thrown.kind) && thrown.popped);
  const [flashes, hes, fires, smokes] = [of("flash"), of("he"), of("molotov", "incendiary"), of("smoke")];
  const fought = deaths.filter((death) => death.foe);
  const left = fought.filter((death) => death.unused.length);
  const worth = (death) => sum(death.unused, (kind) => PRICES[kind]);
  const flashed = fought.filter(has("flashed"));
  const flashRow = (label, about, items, tone) => ({ open: () => openEvidence(label, items.map(row), about), cells: [label, about, count(items.length), bar(items.length / (flashes.length || 1), tone)] });
  const killed = (test) => (thrown) => thrown.blinded.some((hit) => hit.died && test(hit, thrown));
  return [
    h("div", { class: "figures" },
      figure((throws.length / (played.length || 1)).toFixed(1), "grenades thrown per round"),
      figure(counted(percent(left.length / (fought.length || 1)), "Deaths with grenades left", () => [...left].sort((a, b) => worth(b) - worth(a)).map(leftRow), "The most grenades first."), "of deaths with grenades unused"),
      figure((sum(hes, (thrown) => thrown.damage) / (hes.length || 1)).toFixed(0), "damage per HE grenade"),
      figure((sum(fires, (thrown) => thrown.damage) / (fires.length || 1)).toFixed(0), "damage per fire"),
      figure(mean(flashes, (thrown) => enemies(thrown).length).toFixed(1), "enemies properly blinded per flash")),
    section("Your flashes", `${count(flashes.length)} went off. Properly blinded means for 1.5 seconds or more.`,
      table([["What it did", "left"], ["", "left wide hide"], ["Flashes"], ["Share", "left"]], [
        flashRow("Blinded an enemy", "At least one enemy properly blinded.", flashes.filter((thrown) => enemies(thrown).length), "good"),
        flashRow("Led to a kill", "Your team killed an enemy while your flash still blinded them.", flashes.filter(killed((hit) => hit.enemy)), "good"),
        flashRow("Blinded no enemy", "No enemy for even half a second.", flashes.filter((thrown) => !thrown.blinded.some((hit) => hit.enemy && hit.seconds >= 0.5)), "bad"),
        flashRow("Blinded a teammate", "At least one teammate properly blinded.", flashes.filter((thrown) => friends(thrown).length), "bad"),
        flashRow("Blinded you", "You were properly blinded by your own flash.", flashes.filter((thrown) => thrown.blinded.some((hit) => hit.seat === thrown.match.owner && hit.seconds >= GOOD_FLASH)), "bad"),
        flashRow("Got a teammate killed", "An enemy killed you or a teammate while your flash still blinded them.", flashes.filter(killed((hit) => !hit.enemy)), "bad"),
      ]),
      flashed.length > 0 && h("p", {}, h("button", { class: "button", onclick: () => openEvidence("Deaths while flashed", flashed.map((death) => fightRow(death, "flashed"))) }, `Watch the ${plural(flashed.length, "time")} you died while flashed`))),
    half("Every kind", null, table([["Grenade", "left"], ["Thrown"], ["Per round"], ["Did damage", "left"], ["Most from one"]],
      [["Smoke", smokes], ["Flash", flashes], ["HE grenade", hes], ["Molotov or incendiary", fires]].map(([label, items]) => ({
        open: () => openEvidence(label, [...items].sort((a, b) => b.damage - a.damage).map(row), "The most damage first."),
        cells: [label, count(items.length), (items.length / (played.length || 1)).toFixed(2), items === hes || items === fires ? bar(rate(items, (thrown) => thrown.damage > 0)) : "", items === hes || items === fires ? String(Math.max(0, ...items.map((thrown) => thrown.damage))) : ""],
      })))),
    half("What you died with", "Grenades you still carried when an enemy killed you.",
      table([["Left over", "left"], ["Deaths"], ["Share", "left"], ["Worth each"]],
        [0, 1, 2, 3, 4].map((many) => [many, fought.filter((death) => death.unused.length === many)]).filter(([, items]) => items.length).map(([many, items]) => ({
          open: () => openEvidence(`Died with ${plural(many, "grenade")}`, items.map(leftRow)),
          cells: [many ? plural(many, "grenade") : "None", count(items.length), bar(items.length / fought.length), many ? `$${Math.round(mean(items, worth))}` : ""],
        })))),
    ownLineups(throws, filters),
  ];
}

const leftRow = (death) => ({ ...fightRow(death), more: death.unused.length ? `Still had: ${death.unused.map((kind) => NAMES[kind].toLowerCase()).join(", ")}` : "Nothing left" });

/** The player's repeated throws on one map, to copy or take into practice. */
function ownLineups(throws, filters) {
  const maps = group(throws, (thrown) => thrown.match.map).map(({ name }) => name);
  if (!maps.length) return null;
  const box = h("div", {});
  const describe = ({ best }) => `${NAMES[best.kind]}, ${placeName(best.place)} to ${placeName(best.landPlace)}, ${STANCES[best.stance]}${CLICKS[best.click]}`;
  const draw = (map, atLeast = 3) => {
    const here = throws.filter((thrown) => thrown.match.map === map);
    const often = lineups(here, { atLeast });
    const lines = often.length ? often : lineups(here);
    const twice = lineups(here).length - lines.length;
    const save = () => {
      const file = new Blob([practiceConfig(map, lines, describe)], { type: "text/plain" });
      const link = h("a", { href: URL.createObjectURL(file), download: `${configName(map)}.cfg` });
      link.click();
      URL.revokeObjectURL(link.href);
    };
    box.replaceChildren(...[
      !filters.map && h("div", { class: "segments", role: "group", "aria-label": "Map" }, maps.map((name) => h("button", { "aria-pressed": String(name === map), onclick: () => draw(name) }, mapName(name)))),
      !lines.length ? h("p", { class: "soft" }, "No throw was repeated here yet.") : h("div", { class: "beside" },
        h("div", {},
          picture(map, lines.map((line) => ({ at: line.best.land, from: line.best.from, color: COLORS[line.best.kind], label: `${describe(line)}, ${line.items.length} times`, open: () => openLine(line, describe) }))),
          h("ul", { class: "key" }, [["smoke", "Smoke"], ["flash", "Flash"], ["he", "HE"], ["molotov", "Fire"]].map(([kind, label]) => h("li", {}, h("i", { style: { background: COLORS[kind] } }), h("span", {}, label)))),
          h("p", {}, h("button", { class: "button", onclick: save }, "Save as a practice config")),
          h("p", { class: "note" }, `Put it in CS2's game/csgo/cfg folder, start a practice match on ${mapName(map)} and type "exec ${configName(map)}" in the console. Then N takes you to the next throw. This has not been tried in the game yet.`)),
        h("div", {}, table([["Throw", "left wide"], ["Times"], ["Lands within"], ["", "left"]], lines.map((line) => ({
          open: () => openLine(line, describe),
          cells: [
            h("span", { class: "stack" }, h("b", {}, `${NAMES[line.best.kind]} to ${placeName(line.best.landPlace)}`), h("span", { class: "soft" }, `From ${placeName(line.best.place)}, ${STANCES[line.best.stance]}${CLICKS[line.best.click]}`)),
            count(line.items.length), `${(line.spread * 0.0254).toFixed(1)} m`, copy(line),
          ],
        }))), twice > 0 && h("button", { class: "button", onclick: () => draw(map, 2) }, `Show ${twice} more you threw twice`)))].filter(Boolean));
  };
  draw(filters.map ?? maps[0]);
  return section("Throws you repeat", "The same grenade from the same spot to the same place. The command puts you where you stood and aims where you aimed: paste it into the console with cheats on. For running and jump throws it is where you let go or took off, and the movement is still yours to do.", box);
}

const openLine = (line, describe) => openEvidence(describe(line), line.items.map(row));

function copy(line) {
  const button = h("button", { class: "button", title: setpos(line.best), onclick: async () => {
    await navigator.clipboard.writeText(setpos(line.best));
    button.textContent = "Copied";
    setTimeout(() => (button.textContent = "Copy position"), 1500);
  } }, "Copy position");
  return button;
}
