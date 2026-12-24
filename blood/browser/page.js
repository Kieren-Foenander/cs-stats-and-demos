// A page to try the reader with, and to measure it with tools/chromium.mjs.
import { DemoReader } from "./demo.js";
import { columns } from "./facts.js";

const $ = (id) => document.getElementById(id);
const asked = new URLSearchParams(location.search);
const PIECE = 5_000_000;
const say = (words) => { $("state").textContent = words; };

/** Kills, deaths and headshots of everyone in rounds that count. */
function players(facts) {
  const all = new Map([...facts["players.steam_id"]].map((id, i) => [id, { name: facts["players.name"][i], kills: 0, deaths: 0, headshots: 0 }]));
  facts["kills.tick"].forEach((_, i) => {
    const [killer, victim] = [all.get(facts["kills.attacker"][i]), all.get(facts["kills.victim"][i])];
    if (killer && killer !== victim) {
      killer.kills += 1;
      killer.headshots += facts["kills.headshot"][i];
    }
    if (victim) victim.deaths += 1;
  });
  return [...all.values()].sort((a, b) => b.kills - a.kills);
}

function row(kind, cells) {
  const line = document.createElement("tr");
  line.append(...cells.map((words) => Object.assign(document.createElement(kind), { textContent: words })));
  return line;
}

/** Takes a file into memory, in pieces as unpacking would leave them. */
async function held(file) {
  const pieces = [];
  for (let at = 0; at < file.size; at += PIECE) pieces.push(new Uint8Array(await file.slice(at, at + PIECE).arrayBuffer()));
  return pieces;
}

async function show(reader, file) {
  say(`Reading ${file.name}…`);
  $("players").hidden = true;
  const demo = asked.has("held") ? await held(file) : file;
  const started = performance.now();
  const { pieces, parts } = await reader.read(demo);
  const ms = performance.now() - started;
  // Only for measuring: to compare them with the facts of the Rust parser.
  window.pieces = pieces;
  const facts = columns(pieces);
  const values = Object.values(facts).reduce((count, { length }) => count + length, 0);
  say(`${facts["match.map"][0]}, ${facts["rounds.number"].length} rounds. ${(file.size / 1e6).toFixed(0)} MB read in ${ms.toFixed(0)} ms: ${values.toLocaleString("en")} values in ${parts} parts.`);
  $("players").replaceChildren(row("th", ["Player", "Kills", "Deaths", "Headshots"]), ...players(facts).map((it) => row("td", [it.name, it.kills, it.deaths, it.headshots])));
  $("players").hidden = false;
  return { mb: Math.round(file.size / 1e6), ms: Math.round(ms * 10) / 10, parts, values, programMb: Math.round((await reader.memory()) / 1e6) };
}

const began = performance.now();
const workers = asked.has("workers") ? { workers: Number(asked.get("workers")) } : {};
const reader = await DemoReader.start(fetch("omarcs.wasm"), { ...workers, warm: !asked.has("cold") });
say(`Ready after ${(performance.now() - began).toFixed(0)} ms, with ${reader.helpers.length} workers.`);

const take = (file) => {
  if (!file) return;
  window.done = show(reader, file);
  window.done.catch(({ message }) => say(`That did not work: ${message}.`));
};
$("file").onchange = ({ target }) => {
  take(target.files[0]);
  target.value = "";
};
$("drop").ondragover = (event) => {
  event.preventDefault();
  $("drop").classList.add("over");
};
$("drop").ondragleave = () => $("drop").classList.remove("over");
$("drop").ondrop = (event) => {
  event.preventDefault();
  $("drop").classList.remove("over");
  take(event.dataTransfer.files[0]);
};
// Whoever measures starts after that, like a visitor who has to find the file first.
await reader.warmed;
window.warmedMs = performance.now() - began;
window.ready = true;
