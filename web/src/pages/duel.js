import { VERDICTS } from "../body.js";
import { drawBoard } from "../board.js";
import { crosshair } from "../crosshair.js";
import { api, h, mapName, prepare } from "../ui.js";
import { loadLooks } from "../round.js";
import { Ticks } from "../stage.js";
import { Viewer } from "../viewer.js";
import { explain, headline, outcome, played, summary, verdictKey } from "../words.js";

export async function duelPage(id, index) {
  const [match, data] = await Promise.all([api(`matches/${id}`), api(`matches/${id}/duels`)]);
  const duel = data.duels[Number(index)];
  if (!duel) throw new Error("this duel does not exist");
  const names = new Map(data.players.map((player) => [player.steamId, player.name]));
  const seat = (steamId) => data.players.findIndex((player) => player.steamId === steamId);
  const shots = duel.shots.map((shot) => ({ ...shot, mine: shot.shooter === data.player }));
  const sides = { true: shots.filter((shot) => shot.mine), false: shots.filter((shot) => !shot.mine) };
  for (const side of Object.values(sides)) side.forEach((shot, place) => (shot.number = place + 1));
  const round = data.rounds.find((round) => round.number === duel.round);
  const from = Math.max(round.startTick, Math.floor(duel.startTick) - 80);
  const to = Math.min(round.officialEndTick, duel.endTick + 24);
  const response = await fetch(`/api/matches/${id}/ticks?from=${from}&to=${to}`);
  if (!response.ok) throw new Error((await response.json()).error);
  const ticks = new Ticks(await response.arrayBuffer(), data.players.length, from);
  const enemy = names.get(duel.enemy) ?? "Unknown";
  document.title = `${headline(duel, enemy)} · omarCS`;

  // `focus` is the bullet being looked at; without one the duel is replaying.
  const state = { tick: from, playing: false, speed: 0.5, focus: null, board: sides.true.length > 0, mode: "mine" };
  let viewer = null;
  let gone = false;
  let last = 0;
  let targets = [];

  const caption = h("div", { class: "caption", hidden: true, "aria-live": "polite" });
  const cross = h("div", { class: "cross", hidden: true });
  const cams = h("div", { class: "segments", role: "group", "aria-label": "Camera" });
  const cover = h("div", { class: "cover" }, h("p", {}, `Loading ${mapName(data.map)}…`));
  const stage = h("div", { class: "stage" }, cross, caption, cover);
  const board = h("canvas", { class: "board", role: "img", "aria-label": "Where the bullets went", onclick: pickShot });
  const boardTabs = h("div", { class: "segments wide", role: "group", "aria-label": "Whose bullets" });
  const boardNote = h("p", { class: "note" });
  const keyBox = h("div", {});
  const rows = h("ol", { class: "shots" });
  const play = h("button", { class: "primary", onclick: togglePlay }, "Play");
  const speeds = h("div", { class: "segments", role: "group", "aria-label": "Speed" });
  const head = h("b", {});
  const at = (tick) => `${((tick - from) / (to - from)) * 100}%`;
  const lane = (mine) => h("div", { class: "lane" }, sides[mine].map((shot) =>
    h("button", {
      tabindex: "-1", title: `${mine ? "Your" : "Their"} bullet ${shot.number}: ${outcome(shot)}`,
      style: { left: at(shot.tick), background: VERDICTS[shot.verdict].color },
      onpointerdown: (event) => { event.stopPropagation(); select(shot); },
    })));
  const track = h("div", { class: "track", role: "slider", tabindex: "0", "aria-label": "Time", "aria-valuemin": "0", "aria-valuemax": String(to - from), onpointerdown: startScrub }, lane(true), lane(false), head);

  const all = data.duels.filter(played);
  const position = all.indexOf(duel);
  const neighbour = (offset, label) => {
    const other = position < 0 ? null : all[position + offset];
    return h("a", { class: "button", href: other && `#/match/${id}/duel/${other.id}`, "aria-disabled": other ? null : "true" }, label);
  };

  const page = h("div", { class: "viewer" },
    h("header", { class: "head" },
      h("nav", { class: "crumbs" },
        h("a", { href: "#/" }, "Matches"),
        h("a", { href: `#/match/${id}` }, `${mapName(data.map)} ${match.stats.roundsFor}:${match.stats.roundsAgainst}`),
        h("span", {}, `Round ${duel.round}`)),
      h("h1", {}, headline(duel, enemy)),
      h("div", { class: "pair" }, neighbour(-1, "Previous duel"), neighbour(1, "Next duel"))),
    stage,
    h("aside", { class: "side" },
      h("p", { class: "summary" }, summary(duel)),
      boardTabs, boardNote, board, keyBox, rows),
    h("div", { class: "bar" },
      h("div", { class: "row" }, play,
        h("button", { onclick: () => step(-1) }, "Previous bullet"),
        h("button", { onclick: () => step(1) }, "Next bullet"),
        h("span", { class: "gap" }),
        h("span", { class: "soft hide" }, "Speed"), speeds,
        h("span", { class: "soft hide" }, "Camera"), cams),
      h("div", { class: "row" }, h("div", { class: "names" }, h("span", {}, "Your shots"), h("span", {}, "Their shots")), track)));

  const visible = () => sides[state.board];
  const firedBy = () => (state.focus || !state.playing ? visible().length : visible().filter((shot) => shot.tick <= state.tick).length);
  const segment = (options, current, choose) => options.map(([value, label]) =>
    h("button", { "aria-pressed": String(value === current), onclick: () => choose(value) }, label));

  function render() {
    cams.replaceChildren(...segment([["mine", "Your view"], ["theirs", "Their view"], ["free", "Free"]], state.mode, setCamera));
    speeds.replaceChildren(...segment([[0.1, "0.1×"], [0.25, "¼×"], [0.5, "½×"], [1, "1×"]], state.speed, (speed) => { state.speed = speed; render(); }));
    boardTabs.replaceChildren(...segment([[true, `Your bullets (${sides.true.length})`], [false, `Their bullets (${sides.false.length})`]], state.board, (mine) => {
      Object.assign(state, { board: mine, focus: null });
      viewer?.show(state.tick);
      render();
    }));
    const whose = state.board ? "you" : "they";
    boardNote.textContent = visible().length ? `Where each one passed ${state.board ? enemy : "you"}, seen from the gun. Click a number to zoom in.` : `No bullets from ${whose === "you" ? "you" : "them"} in this duel.`;
    keyBox.replaceChildren(verdictKey(visible()));
    rows.replaceChildren(...visible().map((shot) =>
      h("li", {}, h("button", { "aria-pressed": String(shot === state.focus), onclick: () => select(shot) },
        h("i", { style: { background: VERDICTS[shot.verdict].color } }, String(shot.number)), outcome(shot)))));
    board.hidden = !visible().length;
    play.textContent = state.playing ? "Pause" : state.ended ? "Watch again" : state.focus ? "Resume replay" : "Play";
    follow();
  }

  /** What changes on every frame of a replay. */
  function follow() {
    head.style.transform = `translateX(${at(state.tick)})`;
    // Whole seconds will do for a screen reader.
    const second = String(Math.round((state.tick - from) / 64) * 64);
    if (track.getAttribute("aria-valuenow") !== second) track.setAttribute("aria-valuenow", second);
    cross.hidden = !viewer || state.mode === "free" || Boolean(state.focus);
    const fired = firedBy();
    if (follow.fired !== fired || follow.focus !== state.focus || follow.board !== state.board) {
      Object.assign(follow, { fired, focus: state.focus, board: state.board });
      targets = drawBoard(board, visible(), state.focus, fired);
      [...rows.children].forEach((row, place) => row.classList.toggle("waiting", place >= fired));
    }
    const recent = state.focus ?? shots.findLast((shot) => shot.tick <= state.tick);
    const text = state.focus ? explain(state.focus, enemy) : recent ? `${recent.mine ? "Your" : "Their"} bullet ${recent.number}: ${outcome(recent).toLowerCase()}` : "";
    caption.hidden = !text;
    if (caption.textContent !== text) {
      caption.replaceChildren(h("i", { style: { background: recent ? VERDICTS[recent.verdict].color : "" } }), h("span", {}, text));
    }
  }

  function setCamera(mode) {
    state.mode = mode;
    // Someone's eyes only make sense in the replay; bullets have their own close-up.
    if (mode !== "free") state.focus = null;
    viewer?.show(state.tick, state.focus);
    viewer?.setMode(mode);
    render();
  }

  function select(shot, reveal = true) {
    Object.assign(state, { focus: shot, tick: shot.tick, playing: false, ended: false, board: shot.mine });
    viewer?.show(shot.tick, shot);
    render();
    // Scrolls the panel only; on a phone the panel is part of the page.
    const panel = page.querySelector(".side");
    const row = reveal && rows.children[shot.number - 1]?.getBoundingClientRect();
    if (!row) return;
    const box = panel.getBoundingClientRect();
    if (row.bottom > box.bottom) panel.scrollTop += row.bottom - box.bottom + 12;
    else if (row.top < box.top) panel.scrollTop -= box.top - row.top + 12;
  }

  function seek(tick) {
    state.tick = Math.min(to, Math.max(from, tick));
    state.ended = false;
    state.focus = null;
    viewer?.show(state.tick);
    render();
  }

  function step(direction) {
    const list = visible();
    if (!list.length) return;
    const next = state.focus ? list.indexOf(state.focus) + direction
      : direction > 0 ? list.findIndex((shot) => shot.tick >= state.tick) : list.findLastIndex((shot) => shot.tick <= state.tick);
    select(list[state.focus ? Math.min(list.length - 1, Math.max(0, next)) : next < 0 ? 0 : next]);
  }

  function togglePlay() {
    if (!viewer) return;
    state.playing = !state.playing;
    if (state.playing) {
      if (state.ended || state.tick >= to - 1) state.tick = from;
      state.ended = false;
      state.focus = null;
      viewer.show(state.tick);
    }
    render();
  }

  function pickShot(event) {
    const box = board.getBoundingClientRect();
    const near = targets
      .map(({ shot, at: [x, y] }) => ({ shot, gap: Math.hypot(x - event.clientX + box.left, y - event.clientY + box.top) }))
      .sort((a, b) => a.gap - b.gap)[0];
    if (near?.gap < 18) select(near.shot);
  }

  function startScrub(event) {
    const move = ({ clientX }) => {
      const box = track.getBoundingClientRect();
      seek(from + ((clientX - box.left) / box.width) * (to - from));
    };
    state.playing = false;
    track.setPointerCapture(event.pointerId);
    move(event);
    track.addEventListener("pointermove", move);
    track.addEventListener("pointerup", () => track.removeEventListener("pointermove", move), { once: true });
  }

  function onKey(event) {
    const action = {
      " ": togglePlay,
      ArrowRight: () => step(1),
      ArrowLeft: () => step(-1),
      ".": () => seek(state.tick + 1),
      ",": () => seek(state.tick - 1),
      1: () => setCamera("mine"),
      2: () => setCamera("theirs"),
      3: () => setCamera("free"),
      Escape: () => (state.focus ? seek(state.tick) : (location.hash = `#/match/${id}`)),
    }[event.key];
    if (!action || event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    action();
  }

  async function start() {
    await prepare(data.map, cover, () => gone);
    if (gone) return;
    // Without a CS2 install to read, the game's defaults do.
    const [own, looks] = await Promise.all([api("settings").catch(() => ({})), loadLooks(id, duel.round).catch(() => ({}))]);
    if (gone) return;
    const viewmodel = {};
    for (const [key, name] of Object.entries({ fov: "fov", x: "offset_x", y: "offset_y", z: "offset_z" })) {
      if (Number.isFinite(parseFloat(own[`viewmodel_${name}`]))) viewmodel[key] = Number(own[`viewmodel_${name}`]);
    }
    const aim = new ResizeObserver(() => cross.replaceChildren(crosshair(own, stage.clientHeight)));
    aim.observe(stage);
    cover.replaceChildren(h("p", {}, `Loading ${mapName(data.map)}…`));
    viewer = new Viewer(stage, {
      map: data.map, ticks, me: seat(data.player), enemy: seat(duel.enemy), shots, weapons: data.weapons, enemyName: enemy, viewmodel, ...looks,
      progress: (share) => cover.replaceChildren(h("p", {}, `Loading ${mapName(data.map)}… ${Math.round(share * 100)}%`)),
    });
    window.omarcs = { viewer, state, select, seek, shots };
    viewer.show(state.tick, state.focus);
    viewer.onFrame = (now) => {
      const elapsed = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (!state.playing) return;
      state.tick = Math.min(to, state.tick + elapsed * 64 * state.speed);
      viewer.show(state.tick);
      if (state.tick < to) return follow();
      // End on the bullet that decided it, not on wherever the camera drifted.
      const side = duel.outcome === "lost" ? sides.false : duel.outcome === "won" ? sides.true : visible();
      const deciding = side.find((shot) => shot.hit?.kill) ?? side.findLast((shot) => shot.hit) ?? side.at(-1) ?? visible().at(-1);
      if (deciding) select(deciding, false);
      state.playing = false;
      state.ended = true;
      render();
    };
    const problems = await viewer.ready;
    if (gone) return;
    if (problems.length) throw new Error(`${problems.join(" ")} Restart omarcs serve, then reload this page.`);
    cover.remove();
    if (!state.focus) state.playing = true;
    render();
  }

  page.mounted = () => {
    const resized = new ResizeObserver(() => (targets = drawBoard(board, visible(), state.focus, firedBy())));
    resized.observe(board);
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
      resized.disconnect();
      viewer?.dispose();
    };
  };
  return page;
}
