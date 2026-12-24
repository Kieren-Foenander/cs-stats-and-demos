// The bar under a replay: rounds, the time line with what happened on it, and
// a button for everything the keys can do.
import { glyph } from "../glyphs.js";
import { COLORS } from "../minimap.js";
import { SECOND } from "../round.js";
import { h, hint } from "../ui.js";
import { icon } from "../items.js";
import { REASONS, clockText } from "./hud.js";

const SPEEDS = [[0.25, "¼"], [0.5, "½"], [1, "1×"], [2, "2×"], [4, "4×"]];
const CAMERAS = [["eyes", "Through their eyes", "eyes"], ["behind", "Behind them (V)", "behind"], ["free", "Fly freely (WASD)", "free"]];
const NAMES = { true: "Names: your team's (N)", all: "Names: everyone's (N)", false: "Names: hidden (N)" };
const KINDS = { smoke: "smoke", flash: "flashbang", he: "HE grenade", molotov: "molotov", incendiary: "incendiary", decoy: "decoy" };

/** A round button with a drawing in it, and its name and key beside the pointer. */
export function tool(name, label, onclick, extra = {}) {
  const button = h("button", { class: "tool", "aria-label": label.replace(/ \(.*\)$/, ""), onclick, ...extra }, glyph(name));
  button.label = label;
  hint(button, () => button.label);
  button.draw = (other, words) => {
    if (button.drawn === other + words) return;
    button.drawn = other + words;
    button.label = words;
    button.setAttribute("aria-label", words.replace(/ \(.*\)$/, ""));
    button.replaceChildren(glyph(other));
  };
  return button;
}

/**
 * `act` holds what the buttons do. `sound` is put beside the round buttons as
 * it is; it stays out of sight for as long as it is empty.
 */
export function makeBar({ match, me, act, sound }) {
  const rounds = h("div", { class: "round-strip", role: "group", "aria-label": "Rounds" });
  const events = h("div", { class: "events" });
  const played = h("i", { class: "played" });
  const head = h("b", {});
  const peek = h("span", { class: "peek", hidden: true });
  const track = h("div", { class: "track", role: "slider", tabindex: "0", "aria-label": "Time in the round", "aria-valuemin": "0", onpointerdown: scrub, onpointermove: look, onpointerleave: () => (peek.hidden = true) },
    h("div", { class: "rail" }, played), events, head, peek);
  const play = tool("play", "Play (Space)", act.togglePlay, { class: "tool play" });
  const time = h("span", { class: "time" });
  const speeds = h("div", { class: "segments", role: "group", "aria-label": "Speed" }, SPEEDS.map(([speed, text]) => h("button", { "data-speed": speed, "aria-label": `Speed ${text}`, onclick: () => act.setSpeed(speed) }, text)));
  const cameras = h("div", { class: "segments", role: "group", "aria-label": "Camera" }, CAMERAS.map(([mode, label, drawing]) => tool(drawing, label, () => act.setCamera(mode), { "data-mode": mode })));
  const names = tool("names", NAMES.true, act.nextNames);
  const map = tool("map", "Bigger map (M)", act.toggleMap);
  const full = tool("full", "Full screen (F)", act.toggleFull);
  const previousRound = tool("previousRound", "Previous round ([)", () => act.openRound(state.round.number - 1));
  const nextRound = tool("nextRound", "Next round (])", () => act.openRound(state.round.number + 1));
  let state = null;

  const node = h("div", { class: "bar" },
    rounds, track,
    h("div", { class: "tools" },
      h("div", {}, play, previousRound, nextRound,
        h("span", { class: "tool-gap" }),
        tool("previousKill", "Previous kill (Up)", () => act.jump(-1)), h("span", { class: "tools-word" }, icon("kill", "", "ui")), tool("nextKill", "Next kill (Down)", () => act.jump(1)),
        sound, time),
      h("div", {}, speeds, cameras, names, map, tool("keys", "All keys (?)", act.toggleKeys), full)));

  const share = (tick) => (tick - state.round.from) / (state.round.to - state.round.from);
  const tickAt = ({ clientX }) => {
    const box = track.getBoundingClientRect();
    return state.round.from + Math.min(1, Math.max(0, (clientX - box.left) / box.width)) * (state.round.to - state.round.from);
  };

  /** The time at the pointer, so a click lands where it is meant to. */
  function look(event) {
    const tick = tickAt(event);
    peek.hidden = false;
    peek.textContent = clockText((tick - state.round.from) / SECOND);
    peek.style.left = `${share(tick) * 100}%`;
  }

  function scrub(event) {
    const move = (at) => act.seek(tickAt(at));
    const done = act.hold();
    track.setPointerCapture(event.pointerId);
    move(event);
    track.addEventListener("pointermove", move);
    track.addEventListener("pointerup", () => {
      track.removeEventListener("pointermove", move);
      done();
    }, { once: true });
  }

  const nameOf = (steamId) => match.players.find((player) => player.steamId === steamId)?.name ?? "someone";
  const mark = (tick, kind, label, content, color) => hint(h("button", {
    class: kind, tabindex: "-1", "aria-label": label, style: { left: `${share(tick) * 100}%`, color: color ?? "" },
    onpointerdown: (event) => {
      event.stopPropagation();
      act.seek(tick - 2 * SECOND);
    },
  }, content), label);

  function drawEvents(round) {
    const nades = round.detail.grenades.filter(({ popped }) => popped).map(({ kind, popped, thrower }) => mark(popped, `nade ${kind}`, `${nameOf(thrower)}: ${KINDS[kind] ?? kind}`));
    const kills = round.about.kills.map((kill) => {
      const own = kill.attacker === match.player ? "mine" : kill.victim === match.player ? "own-death" : "";
      return mark(kill.tick, `kill ${own}`, kill.attacker ? `${nameOf(kill.attacker)} killed ${nameOf(kill.victim)}` : `${nameOf(kill.victim)} died`, h("i", { class: "skull" }), COLORS[kill.attackerSide === "T" ? 2 : 3]);
    });
    const { plant } = round.about;
    events.replaceChildren(
      h("i", { class: "frozen", style: { width: `${Math.max(0, share(round.about.live)) * 100}%` } }),
      h("i", { class: "after", style: { left: `${share(round.about.end) * 100}%` } }),
      ...nades, ...kills, ...(plant ? [mark(plant.tick, "plant", `Bomb planted on ${plant.site}`, h("i", { class: "skull bomb" }))] : []));
    track.setAttribute("aria-valuemax", String(Math.round((round.to - round.from) / SECOND)));
  }

  function drawRounds(round) {
    const steamId = match.players[me].steamId;
    rounds.replaceChildren(...match.rounds.flatMap(({ number, winner, reason, players }) => {
      const side = players.find((player) => player.steamId === steamId)?.side;
      const result = !winner || !side ? "" : side === winner ? "won" : "lost";
      const turned = number > 1 && side && match.rounds[number - 2].players.find((player) => player.steamId === steamId)?.side !== side;
      return [turned && h("span", { class: "turn" }), hint(h("button", {
        class: result, "aria-current": String(number === round.number), "aria-label": `Round ${number}${result ? `, ${result}` : ""}`, onclick: () => act.openRound(number),
      }, String(number)), `Round ${number}${result ? ` ${result}` : ""}: ${(REASONS[reason] ?? "unfinished").toLowerCase()}`)].filter(Boolean);
    }));
    // On a phone they do not all fit, so the one on screen goes to the middle.
    requestAnimationFrame(() => {
      const now = rounds.querySelector('[aria-current="true"]');
      if (now) rounds.scrollLeft = now.offsetLeft - (rounds.clientWidth - now.offsetWidth) / 2;
    });
    previousRound.disabled = round.number <= 1;
    nextRound.disabled = round.number >= match.rounds.length;
  }

  let drawn = null;
  /** Everything that only changes with a click or a new round. */
  function render(next, { names: shown }) {
    state = next;
    if (drawn !== state.round) {
      drawn = state.round;
      drawEvents(drawn);
      drawRounds(drawn);
    }
    play.draw(state.playing ? "pause" : "play", state.playing ? "Pause (Space)" : "Play (Space)");
    for (const button of speeds.children) button.setAttribute("aria-pressed", String(Number(button.dataset.speed) === state.speed));
    for (const button of cameras.children) button.setAttribute("aria-pressed", String(button.dataset.mode === state.mode));
    names.draw("names", NAMES[shown]);
    names.classList.toggle("off", shown === false);
    map.setAttribute("aria-pressed", String(state.big));
    const filled = Boolean(document.fullscreenElement);
    full.draw(filled ? "unfull" : "full", filled ? "Leave full screen (F)" : "Full screen (F)");
  }

  /** The part that moves with the picture. */
  function follow() {
    const at = share(state.tick);
    head.style.transform = `translateX(${at * 100}%)`;
    played.style.transform = `scaleX(${at})`;
  }

  /** The part that is read, so a few times a second will do. */
  function tell() {
    const second = Math.round((state.tick - state.round.from) / SECOND);
    if (track.getAttribute("aria-valuenow") === String(second)) return;
    track.setAttribute("aria-valuenow", String(second));
    const words = `${clockText(second)} / ${clockText((state.round.to - state.round.from) / SECOND)}`;
    track.setAttribute("aria-valuetext", words);
    time.textContent = words;
  }

  return { node, render, follow, tell };
}
