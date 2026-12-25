// A whole match, round by round, in 3D. The picture fills the window; what lies
// over it is in ../replay: the game-like HUD, the player bar and the key card.
import { crosshair, fromCode } from "../crosshair.js";
import { glyph } from "../glyphs.js";
import { Minimap } from "../minimap.js";
import { loadRadar } from "../radar.js";
import { makeBar } from "../replay/bar.js";
import { FlatStage } from "../replay/flat.js";
import { makeHud } from "../replay/hud.js";
import { keyCard } from "../replay/keys.js";
import { ReplaySound } from "../replay/sound.js";
import { ReplayStage } from "../replay3d.js";
import { SECOND, loadMatch, loadRound } from "../round.js";
import { api, curtain, h, mapName, prepare } from "../ui.js";

/** The bar leaves the picture alone after this long without a move, in milliseconds. */
const REST = 2800;
const CAMERAS = ["eyes", "behind", "free"];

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
  document.title = `${mapName(match.map)} replay · CS Stats & Demos`;

  // The picture, and what belongs to the eye it is seen with.
  const cover = curtain(match.map);
  const cross = h("div", { class: "cross" });
  const scope = h("div", { class: "scope", hidden: true }, h("i"), h("i"));
  const white = h("div", { class: "white" });
  const stage = h("div", { class: "stage" }, scope, cross, white);

  const map = h("canvas", { class: "minimap", role: "img", "aria-label": "Radar", title: "Click for a bigger map (R)", onclick: pickOnMap });
  const hud = makeHud({ match, me, choose });
  const sound = new ReplaySound();
  const bar = makeBar({ match, me, sound: sound.node, act: { togglePlay, setSpeed, setCamera, nextNames, openRound, jump, seek, hold, toggleMap: () => setBig(!state.big), toggleFull, toggleKeys: () => keys.toggle() } });
  const keys = keyCard();
  const back = h("a", { class: "back", href: `#/match/${id}`, title: "Back to the match (Esc)" }, glyph("back"), h("b", {}, mapName(match.map)), h("span", {}, `${report.stats?.roundsFor ?? ""}–${report.stats?.roundsAgainst ?? ""}`));
  const page = h("main", { class: "viewer replay", onpointermove: (event) => !event.buttons && !document.pointerLockElement && wake(), onpointerdown: wake, onfocusin: (event) => event.target.matches(":focus-visible") && wake() },
    h("h1", { class: "unseen" }, `${mapName(match.map)} replay`),
    stage, h("div", { class: "hud" }, map, hud.nodes), bar.node, cover, back, keys);

  /** Shows the bar again, until nothing has moved for a while. */
  function wake() {
    page.classList.remove("resting");
    clearTimeout(wake.timer);
    wake.timer = setTimeout(rest, REST);
  }
  function rest() {
    const wanted = !state.playing || keys.open || bar.node.matches(":hover") || bar.node.querySelector(":focus-visible");
    if (wanted) wake.timer = setTimeout(rest, REST);
    else page.classList.add("resting");
  }

  /** Everything that only changes with a click or a new round. */
  function render() {
    if (render.round !== state.round) {
      render.round = state.round;
      hud.setRound(state.round);
    }
    bar.render(state, { names: viewer?.names ?? true });
    if (!state.playing) wake();
    follow();
  }

  /** What changes on every frame. */
  function follow(now = 0) {
    const { round, tick } = state;
    if (!page.classList.contains("resting")) bar.follow();
    const watched = viewer && state.mode !== "free" ? viewer.watching() : null;
    if (!state.playing || now - (follow.told ?? 0) > 100) {
      follow.told = now;
      hud.update({ round, tick, watched: viewer ? watched : state.chosen, chosen: state.chosen });
      bar.tell();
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
    white.style.opacity = eyes === null ? 0 : round.blind(eyes, tick);
  }

  function choose(seat) {
    state.chosen = seat;
    viewer?.follow(seat);
    if (state.mode === "free") state.mode = "eyes";
    render();
  }

  function setCamera(mode) {
    if (viewer?.flat) return;
    state.mode = mode;
    viewer?.setMode(mode);
    render();
  }

  function seek(tick) {
    state.tick = Math.min(state.round.to, Math.max(state.round.from, tick));
    if (viewer) viewer.tick = state.tick;
    wake();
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
      if (!gone) hud.say(problem.message);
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

  /** Keeps the replay where it is until what it returns is called. */
  function hold() {
    const was = state.playing;
    state.playing = false;
    return () => {
      state.playing = was;
      render();
    };
  }

  function setSpeed(speed) {
    state.speed = speed;
    render();
  }

  function nextNames() {
    if (viewer) viewer.names = { true: "all", all: false, false: true }[viewer.names];
    render();
  }

  function toggleFull() {
    if (document.fullscreenElement) document.exitFullscreen();
    // The whole document, so what is hung on the page itself stays visible.
    else document.documentElement.requestFullscreen().catch(() => {});
  }

  function pickOnMap(event) {
    const box = map.getBoundingClientRect();
    const seat = state.big ? minimap?.pick(event.clientX - box.left, event.clientY - box.top) ?? null : null;
    if (seat !== null) return choose(seat);
    setBig(!state.big);
  }

  function setBig(big) {
    state.big = big || Boolean(viewer?.flat);
    page.classList.toggle("mapped", big);
    render();
  }

  function onKey(event) {
    // The card of keys has keys of its own: Esc and Tab.
    if (event.ctrlKey || event.metaKey || event.altKey || (keys.open && event.key !== "?")) return;
    const { round } = state;
    const seated = round.sides.map((side, seat) => (side ? seat : null)).filter((seat) => seat !== null);
    const digit = /^\d$/.test(event.key) ? (Number(event.key) + 9) % 10 : -1;
    const action = digit >= 0 ? seated[digit] !== undefined && (() => choose(seated[digit])) : {
      " ": togglePlay,
      ArrowRight: () => seek(state.tick + 5 * SECOND), ArrowLeft: () => seek(state.tick - 5 * SECOND),
      ArrowUp: () => jump(-1), ArrowDown: () => jump(1),
      ".": () => seek(state.tick + 1), ",": () => seek(state.tick - 1),
      "]": () => openRound(round.number + 1), "[": () => openRound(round.number - 1),
      f: toggleFull, c: () => setCamera(CAMERAS[(CAMERAS.indexOf(state.mode) + 1) % CAMERAS.length]), v: () => setCamera(state.mode === "behind" ? "eyes" : "behind"),
      r: () => setBig(!state.big), m: () => sound.toggle(), n: nextNames, h: () => page.classList.toggle("bare"), "?": () => keys.toggle(),
      Escape: () => (state.big && !viewer?.flat ? setBig(false) : (location.hash = `#/match/${id}`)),
    }[event.key];
    if (action) {
      event.preventDefault();
      action();
    } else if (viewer && state.mode !== "free" && /^[wasd]$/i.test(event.key)) setCamera("free");
  }

  async function start() {
    loadRadar(match.map).then((radar) => (minimap = new Minimap(map, radar)), () => (map.hidden = true)).then(() => !gone && follow());
    const flat = (await prepare(match.map, cover, () => gone)) === "flat";
    if (gone) return;
    // Without a CS2 install to read, the game's defaults do.
    own = await api("settings").catch(() => ({}));
    if (gone) return;
    const [fov, x, y, z] = match.players[state.chosen].look.viewmodel ?? [];
    viewer = flat ? new FlatStage({ round: state.round, player: state.chosen }) : new ReplayStage(stage, {
      map: match.map, round: state.round, player: state.chosen, weapons: match.weapons, viewmodel: { fov, x, y, z },
      progress: (part) => cover.say(mapName(match.map), `Round ${state.round.number}`, part),
    });
    if (flat) {
      page.classList.add("flat");
      page.append(h("a", { class: "flat-note", href: "#/" }, "Connect CS2 to watch this in 3D"));
      setBig(true);
    }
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
      if (!flat) sound.follow(viewer, state);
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
    document.addEventListener("fullscreenchange", render);
    render();
    start().catch((problem) => {
      if (gone) return;
      page.append(cover);
      cover.say("The 3D view could not start", problem.message);
    });
    return () => {
      gone = true;
      removeEventListener("keydown", onKey);
      document.removeEventListener("fullscreenchange", render);
      clearTimeout(wake.timer);
      if (document.fullscreenElement) document.exitFullscreen();
      sound.dispose();
      viewer?.dispose();
    };
  };
  return page;
}
