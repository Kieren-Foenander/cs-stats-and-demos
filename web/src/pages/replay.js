// A whole match, round by round, in 3D.
import { crosshair, fromCode } from "../crosshair.js";
import { icon, iconOf } from "../items.js";
import { COLORS, Minimap } from "../minimap.js";
import { loadRadar } from "../radar.js";
import { ReplayStage } from "../replay3d.js";
import { ReplaySound } from "../replay-sound.js";
import { SECOND, loadMatch, loadRound, scoreBefore, tally } from "../round.js";
import { api, h, mapName, prepare } from "../ui.js";

const REASONS = {
  bomb_exploded: ["bomb_c4", "The bomb exploded"], bomb_defused: ["defuser", "The bomb was defused"],
  t_killed: ["elimination", "All Terrorists died"], ct_killed: ["elimination", "All Counter-Terrorists died"], time_ran_out: ["timer", "Time ran out"],
};
const SPEEDS = [[0.25, "¼×"], [0.5, "½×"], [1, "1×"], [2, "2×"], [4, "4×"]];
const FEED = 8 * SECOND;
const clockText = (seconds) => `${Math.floor(Math.ceil(seconds) / 60)}:${String(Math.ceil(seconds) % 60).padStart(2, "0")}`;

export async function replayPage(id, number, startTick, startPlayer) {
  const [report, match] = await Promise.all([api(`matches/${id}`), loadMatch(id)]);
  const rounds = new Map();
  const fetchRound = (which) => {
    if (!rounds.has(which)) {
      const loading = loadRound(id, match, which);
      loading.catch(() => rounds.delete(which));
      rounds.set(which, loading);
      // A round is a few megabytes; the ones around this one are enough.
      if (rounds.size > 4) rounds.delete([...rounds.keys()].find((key) => key !== state?.round.number && key !== which));
    }
    return rounds.get(which);
  };
  let state = null;
  const first = await fetchRound(Number(number));
  const me = first.seats.get(match.player) ?? 0;
  const wanted = first.seats.get(startPlayer) ?? me;
  state = { round: first, tick: first.from, playing: false, speed: 1, chosen: wanted, mode: "eyes", big: false };
  if (startTick) state.tick = Math.min(first.to, Math.max(first.from, Number(startTick)));
  let viewer = null;
  let minimap = null;
  let own = {};
  let gone = false;
  let last = 0;
  document.title = `${mapName(match.map)} replay · omarCS`;

  // The picture and what lies over it.
  const cover = h("div", { class: "cover" }, h("p", {}, `Loading ${mapName(match.map)}…`));
  const cross = h("div", { class: "cross" });
  const scope = h("div", { class: "scope", hidden: true }, h("i"), h("i"));
  const white = h("div", { class: "white" });
  const map = h("canvas", { class: "minimap", role: "img", "aria-label": "Radar", title: "Click for a bigger map (R)", onclick: pickOnMap });
  const score = h("div", { class: "scoreline" });
  const feed = h("ol", { class: "feed", "aria-label": "Kills" });
  const teams = { 3: h("ol", { class: "team ct" }), 2: h("ol", { class: "team t" }) };
  const watching = h("div", { class: "watching" });
  const stage = h("div", { class: "stage replay-stage" }, scope, cross, white, map, score, feed, teams[3], teams[2], watching, cover);

  // The bar under it.
  const sound = new ReplaySound();
  const strip = h("div", { class: "rounds", role: "group", "aria-label": "Rounds" });
  const play = h("button", { class: "primary", onclick: togglePlay }, "Play");
  const cams = h("div", { class: "segments", role: "group", "aria-label": "Camera" });
  const speeds = h("div", { class: "segments", role: "group", "aria-label": "Speed" });
  const events = h("div", { class: "events" });
  const head = h("b", {});
  const track = h("div", { class: "track moments", role: "slider", tabindex: "0", "aria-label": "Time in the round", "aria-valuemin": "0", onpointerdown: scrub }, events, head);
  const title = h("h1", {});
  const page = h("div", { class: "viewer whole" },
    h("header", { class: "head" },
      h("nav", { class: "crumbs" }, h("a", { href: "#/" }, "Matches"), h("a", { href: `#/match/${id}` }, `${mapName(match.map)} ${report.stats?.roundsFor ?? ""}:${report.stats?.roundsAgainst ?? ""}`)),
      title,
      h("p", { class: "hint soft" }, "Drag the picture to look around, WASD to fly")),
    stage,
    h("div", { class: "bar" },
      strip,
      h("div", { class: "row" }, track),
      h("div", { class: "row" }, play,
        h("button", { onclick: () => jump(-1) }, "Previous kill"),
        h("button", { onclick: () => jump(1) }, "Next kill"),
        sound.node,
        h("span", { class: "gap" }),
        h("span", { class: "soft hide" }, "Speed"), speeds,
        h("span", { class: "soft hide" }, "Camera"), cams)));

  const segment = (options, current, choose) => options.map(([value, label]) =>
    h("button", { "aria-pressed": String(value === current), onclick: () => choose(value) }, label));
  const share = (tick) => (tick - state.round.from) / (state.round.to - state.round.from);

  /** Everything that only changes with a click or a new round. */
  function render() {
    const { round } = state;
    cams.replaceChildren(...segment([["eyes", "Through their eyes"], ["behind", "Behind them"], ["free", "Free"]], state.mode, setCamera));
    speeds.replaceChildren(...segment(SPEEDS, state.speed, (speed) => { state.speed = speed; render(); }));
    play.textContent = state.playing ? "Pause" : "Play";
    const [, told] = REASONS[round.about.reason] ?? [];
    title.textContent = `Round ${round.number}: ${told ?? "Unfinished"}`;
    strip.replaceChildren(...match.rounds.map(({ number: which, winner, reason }) => {
      const [picture, words] = REASONS[reason] ?? ["timer", "Unfinished"];
      return h("button", {
        class: winner === "T" ? "t" : winner === "CT" ? "ct" : "", "aria-pressed": String(which === round.number), "aria-label": `Round ${which}`,
        title: `Round ${which}: ${words}`, onclick: () => openRound(which),
      }, icon(picture, "", "ui"), h("span", {}, String(which)));
    }));
    const mark = (tick, kind, label, content, color) => h("button", {
      class: kind, tabindex: "-1", title: label, style: { left: `${share(tick) * 100}%`, color: color ?? "" },
      onpointerdown: (event) => { event.stopPropagation(); seek(Math.max(round.from, tick - 2 * SECOND)); },
    }, content);
    const name = (steamId) => match.players.find((player) => player.steamId === steamId)?.name ?? "someone";
    const nades = round.detail.grenades.filter(({ popped }) => popped).map(({ kind, popped, thrower }) => mark(popped, `nade ${kind}`, `${name(thrower)}: ${kind}`));
    const kills = round.about.kills.map((kill) => mark(kill.tick, "kill", kill.attacker ? `${name(kill.attacker)} killed ${name(kill.victim)}` : `${name(kill.victim)} died`, icon("kill", "", "ui"), COLORS[kill.attackerSide === "T" ? 2 : 3]));
    const plant = round.about.plant && mark(round.about.plant.tick, "plant", `Bomb planted on ${round.about.plant.site}`, icon("bomb_c4", "", "ui"));
    events.replaceChildren(h("i", { class: "frozen", style: { width: `${Math.max(0, share(round.about.live)) * 100}%` } }), h("i", { class: "after", style: { left: `${share(round.about.end) * 100}%` } }), ...nades, ...kills, ...(plant ? [plant] : []));
    track.setAttribute("aria-valuemax", String(Math.round((round.to - round.from) / SECOND)));
    for (const side of [2, 3]) teams[side].replaceChildren(...round.sides.map((own, seat) => own === side && row(seat)).filter(Boolean));
    hud.last = "";
    follow();
  }

  /** One player's line at the side of the picture; `hud` keeps it current. */
  function row(seat) {
    const key = state.round.sides.slice(0, seat + 1).filter(Boolean).length % 10;
    const line = h("li", {}, h("button", { "data-seat": seat, onclick: () => choose(seat), title: `Watch ${match.players[seat].name} (${key})` },
      h("i", { class: "health" }), h("b", {}, match.players[seat].name), h("span", { class: "kit" }), h("span", { class: "hp num" }), h("span", { class: "kda num" }), h("span", { class: "gear" })));
    return line;
  }

  /** Things that change now and then while playing. */
  function hud() {
    const { round, tick } = state;
    const watched = viewer && state.mode !== "free" ? viewer.watching() : null;
    const { left, phase } = round.clock(tick);
    const before = scoreBefore(match, round.number);
    if (phase === "over" && round.about.winner) before[round.about.winner]++;
    const text = phase === "over" ? (round.about.winner === "T" ? "Terrorists win" : round.about.winner ? "Counter-Terrorists win" : "Over") : clockText(left);
    const people = round.sides.map((side, seat) => side && round.player(seat, tick));
    const alive = (side) => people.filter((person) => person?.side === side && person.alive).length;
    const now = `${before.CT}|${text}|${before.T}|${phase}|${alive(2)}${alive(3)}`;
    if (hud.last !== now) {
      hud.last = now;
      const pips = (side) => h("span", { class: "pips", "aria-label": `${alive(side)} alive` }, Array.from({ length: people.filter((person) => person?.side === side).length }, (_, place) => h("i", { class: place < alive(side) ? "" : "dead" })));
      score.replaceChildren(h("span", { class: "ct" }, pips(3), h("b", {}, String(before.CT))), h("time", { class: phase }, phase === "bomb" && icon("bomb_c4", "Bomb planted", "ui"), text), h("span", { class: "t" }, h("b", {}, String(before.T)), pips(2)));
    }
    for (const button of [...teams[2].querySelectorAll("button"), ...teams[3].querySelectorAll("button")]) {
      const seat = Number(button.dataset.seat);
      const person = people[seat];
      if (!person) continue;
      const count = tally(match, match.players[seat].steamId, tick);
      const look = [person.health, person.armor, person.helmet, person.kit, person.money, person.gun?.definition, person.held?.definition, person.grenades.map(({ definition }) => definition), person.bomb, count.kills, count.deaths, seat === watched, seat === me].join();
      if (button.dataset.look === look) continue;
      button.dataset.look = look;
      button.classList.toggle("dead", !person.alive);
      button.setAttribute("aria-pressed", String(seat === watched));
      const [health, , kit, hp, kda, gear] = button.children;
      health.style.transform = `scaleX(${person.health / 100})`;
      hp.textContent = person.alive ? String(person.health) : "";
      kit.replaceChildren(...[person.alive && person.armor > 0 && icon(person.helmet ? "armor_helmet" : "armor", `${person.armor} armor`), person.alive && person.kit && icon("defuser", "Defuse kit"), person.alive && person.bomb && icon("c4", "Bomb")].filter(Boolean));
      gear.replaceChildren(...(person.alive ? [...person.grenades.map((item) => h("i", { class: person.held === item ? "held" : "" }, icon(iconOf(item), item.name))), person.gun && h("i", { class: `gun ${person.held === person.gun ? "held" : ""}` }, icon(iconOf(person.gun), person.gun.name))].filter(Boolean) : []));
      kda.replaceChildren(h("span", { title: "Kills and deaths" }, `${count.kills}/${count.deaths}`), h("span", { title: "Money" }, `$${person.money}`));
    }
    drawFeed();
    const shown = watched === null ? "Free camera" : `${match.players[watched].name}${watched === me ? " (you)" : ""}`;
    if (watching.dataset.look !== `${shown}${watched}${state.chosen}`) {
      watching.dataset.look = `${shown}${watched}${state.chosen}`;
      watching.replaceChildren(h("b", { class: round.sides[watched] === 2 ? "t" : round.sides[watched] === 3 ? "ct" : "" }, shown), watched !== null && watched !== state.chosen ? h("span", { class: "soft" }, `${match.players[state.chosen].name} is dead`) : "");
    }
  }

  function drawFeed() {
    const { round, tick } = state;
    const recent = round.about.kills.filter((kill) => kill.tick <= tick && kill.tick > tick - FEED);
    const key = recent.map(({ tick }) => tick).join();
    if (feed.dataset.look === key) return;
    feed.dataset.look = key;
    const who = (steamId, side) => h("b", { class: side === "T" ? "t" : "ct" }, match.players.find((player) => player.steamId === steamId)?.name ?? "");
    feed.replaceChildren(...recent.map((kill) => h("li", { class: [kill.attacker, kill.victim].includes(match.player) ? "mine" : "" },
      kill.attackerBlind && icon("blind_kill", "While blind", "kill"),
      kill.attacker && kill.attacker !== kill.victim && who(kill.attacker, kill.attackerSide),
      kill.assister && h("span", { class: "soft" }, "+"),
      kill.assister && (kill.flashAssist ? [icon("flashbang_assist", "Flash assist"), who(kill.assister, kill.attackerSide)] : who(kill.assister, kill.attackerSide)),
      icon(kill.weapon === "world" ? "customplayer" : kill.weapon, kill.weapon),
      kill.noScope && icon("noscope", "No scope", "kill"),
      kill.throughSmoke && icon("smoke_kill", "Through smoke", "kill"),
      kill.throughWall && icon("penetrate", "Through a wall", "kill"),
      kill.headshot && icon("icon_headshot", "Headshot", "kill"),
      who(kill.victim, kill.victimSide))));
  }

  /** What changes on every frame. */
  function follow(now = 0) {
    const { round, tick } = state;
    head.style.transform = `translateX(${share(tick) * 100}%)`;
    const watched = viewer && state.mode !== "free" ? viewer.watching() : null;
    if (!state.playing || now - (follow.hud ?? 0) > 100) {
      follow.hud = now;
      hud();
      const second = String(Math.round((tick - round.from) / SECOND));
      if (track.getAttribute("aria-valuenow") !== second) track.setAttribute("aria-valuenow", second);
    }
    minimap?.draw(round, tick, { watched, me, big: state.big });
    const eyes = viewer?.viewpoint() ?? null;
    const scoped = eyes !== null && !round.dead(eyes, tick) && round.track(eyes, "scoped", tick) && round.track(eyes, "zoom", tick) <= 40;
    scope.hidden = !scoped;
    const sniper = eyes !== null && ["awp", "ssg08", "scar20", "g3sg1"].includes(viewer.gunOf(round.ticks.row(eyes, Math.floor(tick)), eyes, tick)?.model);
    cross.hidden = eyes === null || Boolean(scoped) || sniper || round.dead(eyes, tick);
    const look = `${eyes}|${stage.clientHeight}`;
    if (!cross.hidden && follow.cross !== look) {
      follow.cross = look;
      cross.replaceChildren(crosshair((eyes !== me && fromCode(match.players[eyes].look.crosshair)) || (eyes === me ? own : {}), stage.clientHeight));
    }
    const blind = eyes === null ? 0 : round.blind(eyes, tick);
    white.style.opacity = blind;
  }

  function choose(seat) {
    state.chosen = seat;
    viewer?.follow(seat);
    if (state.mode === "free") state.mode = "eyes";
    render();
  }

  function setCamera(mode) {
    state.mode = mode;
    viewer?.setMode(mode);
    render();
  }

  function seek(tick) {
    state.tick = Math.min(state.round.to, Math.max(state.round.from, tick));
    if (viewer) viewer.tick = state.tick;
    follow();
  }

  function jump(direction) {
    const { round, tick } = state;
    // A kill is watched from two seconds before it.
    const starts = round.about.kills.map((kill) => kill.tick - 2 * SECOND);
    const next = direction > 0 ? starts.find((start) => start > tick + 8) : starts.findLast((start) => start < tick - 0.75 * SECOND);
    if (next !== undefined) return seek(next);
    if (direction < 0) return seek(round.from);
    if (round.number < match.rounds.length) openRound(round.number + 1);
  }

  /** Another one asked for while waiting plays on if the one before would have. */
  async function openRound(which, playing = openRound.asked?.playing || state.playing) {
    if (which < 1 || which > match.rounds.length) return;
    const asked = (openRound.asked = { playing });
    state.playing = false;
    stage.classList.add("waiting");
    try {
      const round = await fetchRound(which);
      if (gone || openRound.asked !== asked) return;
      Object.assign(state, { round, tick: round.from });
      const shown = viewer?.setRound(round);
      history.replaceState(null, "", `#/match/${id}/round/${which}`);
      render();
      await shown;
      if (gone || openRound.asked !== asked) return;
      state.playing ||= playing;
      render();
    } catch (problem) {
      if (!gone) watching.replaceChildren(h("b", {}, problem.message));
    } finally {
      if (openRound.asked === asked) {
        openRound.asked = null;
        stage.classList.remove("waiting");
      }
    }
  }

  function togglePlay() {
    if (!viewer) return;
    if (!state.playing && state.tick >= state.round.to - 1) seek(state.round.from);
    state.playing = !state.playing;
    render();
  }

  function scrub(event) {
    const move = ({ clientX }) => {
      const box = track.getBoundingClientRect();
      seek(state.round.from + ((clientX - box.left) / box.width) * (state.round.to - state.round.from));
    };
    const was = state.playing;
    state.playing = false;
    track.setPointerCapture(event.pointerId);
    move(event);
    track.addEventListener("pointermove", move);
    track.addEventListener("pointerup", () => {
      track.removeEventListener("pointermove", move);
      state.playing = was;
      render();
    }, { once: true });
  }

  function pickOnMap(event) {
    const box = map.getBoundingClientRect();
    const seat = state.big ? minimap?.pick(event.clientX - box.left, event.clientY - box.top) ?? null : null;
    if (seat !== null) return choose(seat);
    setBig(!state.big);
  }

  function setBig(big) {
    state.big = big;
    stage.classList.toggle("mapped", big);
    follow();
  }

  function onKey(event) {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const { round } = state;
    const seated = round.sides.map((side, seat) => (side ? seat : null)).filter((seat) => seat !== null);
    const digit = /^\d$/.test(event.key) ? (Number(event.key) + 9) % 10 : -1;
    const action = digit >= 0 ? seated[digit] !== undefined && (() => choose(seated[digit])) : {
      " ": togglePlay,
      ArrowRight: () => seek(state.tick + 5 * SECOND), ArrowLeft: () => seek(state.tick - 5 * SECOND),
      ArrowUp: () => jump(-1), ArrowDown: () => jump(1),
      ".": () => seek(state.tick + 1), ",": () => seek(state.tick - 1),
      "]": () => openRound(round.number + 1), "[": () => openRound(round.number - 1),
      f: () => setCamera(state.mode === "free" ? "eyes" : "free"), v: () => setCamera(state.mode === "behind" ? "eyes" : "behind"),
      r: () => setBig(!state.big), m: () => sound.toggle(), n: () => viewer && (viewer.names = { true: "all", all: false, false: true }[viewer.names]),
      Escape: () => (state.big ? setBig(false) : (location.hash = `#/match/${id}`)),
    }[event.key];
    if (action) {
      event.preventDefault();
      action();
    } else if (viewer && state.mode !== "free" && /^[wasd]$/i.test(event.key)) setCamera("free");
  }

  async function start() {
    loadRadar(match.map).then((radar) => (minimap = new Minimap(map, radar)), () => (map.hidden = true)).then(() => !gone && follow());
    await prepare(match.map, cover, () => gone);
    if (gone) return;
    // Without a CS2 install to read, the game's defaults do.
    own = await api("settings").catch(() => ({}));
    if (gone) return;
    const [fov, x, y, z] = match.players[state.chosen].look.viewmodel ?? [];
    viewer = new ReplayStage(stage, {
      map: match.map, round: state.round, player: state.chosen, weapons: match.weapons, viewmodel: { fov, x, y, z },
      progress: (part) => cover.replaceChildren(h("p", {}, `Loading ${mapName(match.map)}… ${Math.round(part * 100)}%`)),
    });
    viewer.onTakeOff = () => setCamera("free");
    viewer.tick = state.tick;
    window.omarcs = { viewer, state, seek, choose, setCamera, openRound };
    viewer.onFrame = (now) => {
      const elapsed = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (state.playing) {
        state.tick = Math.min(state.round.to, state.tick + elapsed * SECOND * state.speed);
        // Have the next round here before this one is over.
        if (state.tick > state.round.about.end - 10 * SECOND && state.round.number < match.rounds.length) fetchRound(state.round.number + 1).catch(() => {});
        if (state.tick >= state.round.to) {
          if (state.round.number < match.rounds.length) openRound(state.round.number + 1, true);
          else state.playing = false;
        }
      }
      viewer.tick = state.tick;
      follow(now);
      sound.follow(viewer, state);
    };
    const problems = await viewer.ready;
    if (gone) return;
    if (problems.length) throw new Error(`${problems.join(" ")} Restart omarcs serve, then reload this page.`);
    cover.remove();
    state.playing = true;
    render();
  }

  page.mounted = () => {
    addEventListener("keydown", onKey);
    render();
    start().catch((problem) => {
      if (gone) return;
      stage.append(cover);
      cover.replaceChildren(h("p", {}, "The 3D view could not start."), h("p", { class: "soft" }, problem.message));
    });
    return () => {
      gone = true;
      removeEventListener("keydown", onKey);
      sound.dispose();
      viewer?.dispose();
    };
  };
  return page;
}
