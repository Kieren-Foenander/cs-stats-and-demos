import { GROUPS, VERDICTS } from "./body.js";
import { drawBoard } from "./board.js";
import { crosshair } from "./crosshair.js";
import { Ticks, Viewer } from "./viewer.js";

const app = document.querySelector("#app");
let cleanup = () => {};
const cache = new Map();

async function api(path) {
  if (!cache.has(path)) {
    const loading = fetch(`/api/${path}`).then(async (response) => {
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      return body;
    });
    loading.catch(() => cache.delete(path));
    cache.set(path, loading);
  }
  return cache.get(path);
}

/** Builds elements; text is always set as text, so Demo names stay inert. */
function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value == null || value === false) continue;
    if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key === "style") Object.assign(node.style, value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  node.append(...children.flat().filter((child) => child != null && child !== false));
  return node;
}

const mapName = (map) => map.replace(/^(de|cs|ar)_/, "").replace(/^\w/, (letter) => letter.toUpperCase());
const metres = (units) => `${(units * 0.0254).toFixed(0)} m`;
const when = (iso) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });
const plural = (count, noun) => `${count} ${noun}${count === 1 ? "" : "s"}`;
const resultClass = (result) => (result === "W" ? "won" : result === "L" ? "lost" : "soft");

const routes = [
  [/^#\/match\/(\w+)\/duel\/(\d+)$/, duelPage],
  [/^#\/match\/(\w+)$/, matchPage],
  [/^/, historyPage],
];

async function navigate() {
  cleanup();
  cleanup = () => {};
  const [pattern, page] = routes.find(([pattern]) => pattern.test(location.hash));
  const here = location.hash;
  app.replaceChildren(h("div", { class: "page soft" }, location.hash.startsWith("#/match") ? "Reading the demo…" : "Loading…"));
  try {
    const content = await page(...(location.hash.match(pattern) ?? []).slice(1));
    if (location.hash !== here) return;
    app.replaceChildren(content);
    content.mounted?.();
  } catch (problem) {
    app.replaceChildren(
      h("div", { class: "page" }, h("p", { class: "problem" }, `Could not load this page: ${problem.message}`), h("a", { href: "#/" }, "Back to matches")),
    );
  }
}

async function historyPage() {
  document.title = "omarCS";
  const { matches } = await api("matches");
  let map = null;
  const page = h("main", { class: "page" });
  const maps = [...new Set(matches.map((match) => match.map))].sort();
  const render = () => {
    const shown = matches.filter((match) => !map || match.map === map);
    const wins = shown.filter((match) => match.stats.result === "W").length;
    const average = (key) => shown.reduce((sum, match) => sum + match.stats[key], 0) / (shown.length || 1);
    page.replaceChildren(
      h("div", { class: "top" }, h("h1", {}, "Matches"), h("span", { class: "soft" }, `${shown.length} played, ${wins} won. Pick one to watch its duels.`)),
      h("div", { class: "figures" },
        figure(average("rating").toFixed(2), "average rating"),
        figure(average("adr").toFixed(0), "damage per round"),
        figure(`${average("headshotPercent").toFixed(0)}%`, "headshot kills"),
        figure(`${average("kast").toFixed(0)}%`, "KAST")),
      h("p", { class: "note" }, "Rating in each match, oldest to newest. Green is a win, red a loss, and the line is your ten-match average."),
      trend([...shown].reverse()),
      h("div", { class: "filters", role: "group", "aria-label": "Map" },
        [null, ...maps].map((name) =>
          h("button", { "aria-pressed": String(map === name), onclick: () => { map = name; render(); } }, name ? mapName(name) : "All maps"))),
      h("div", { class: "scroll" }, h("table", {},
        h("thead", {}, h("tr", {}, ["Map", "Score", "K", "D", "A", "Rating", "ADR", "HS", "Played"].map((label) => h("th", {}, label)))),
        h("tbody", {}, shown.map((match) => {
          const { stats } = match;
          const link = `#/match/${match.id}`;
          return h("tr", { onclick: () => (location.hash = link) },
            h("td", {}, h("a", { href: link }, mapName(match.map))),
            h("td", { class: `num ${resultClass(stats.result)}` }, `${stats.roundsFor}:${stats.roundsAgainst}`),
            [stats.kills, stats.deaths, stats.assists, stats.rating.toFixed(2), stats.adr.toFixed(0), `${stats.headshotPercent.toFixed(0)}%`]
              .map((value) => h("td", { class: "num" }, String(value))),
            h("td", { class: "soft" }, when(match.playedAt)));
        })))),
    );
  };
  render();
  return page;
}

const figure = (value, label) => h("div", {}, h("b", {}, value), h("span", {}, label));

/** Rating per match with its ten-match average. */
function trend(matches) {
  const [width, height, low, high] = [1072, 120, 0.3, 2];
  const x = (index) => 4 + (index / Math.max(1, matches.length - 1)) * (width - 8);
  const y = (rating) => height - 8 - ((Math.min(high, Math.max(low, rating)) - low) / (high - low)) * (height - 16);
  const smooth = matches.map((_, index) => {
    const recent = matches.slice(Math.max(0, index - 9), index + 1);
    return recent.reduce((sum, match) => sum + match.stats.rating, 0) / recent.length;
  });
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const shape = (tag, attributes) => {
    const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    svg.append(node);
    return node;
  };
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("class", "trend");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "Rating per match, with the ten-match average as a line");
  shape("line", { x1: 0, x2: width, y1: y(1), y2: y(1), stroke: "#31363c" });
  matches.forEach((match, index) => {
    const dot = shape("circle", { cx: x(index), cy: y(match.stats.rating), r: 3.5, fill: match.stats.result === "W" ? "#7fd15f" : match.stats.result === "L" ? "#ee6a58" : "#8c939b", opacity: 0.75 });
    const title = document.createElementNS("http://www.w3.org/2000/svg", "title");
    title.textContent = `${mapName(match.map)}, ${when(match.playedAt)}: ${match.stats.rating.toFixed(2)}`;
    dot.append(title);
  });
  if (matches.length > 1) shape("polyline", { points: smooth.map((rating, index) => `${x(index)},${y(rating)}`).join(" "), fill: "none", stroke: "#e9e7e1", "stroke-width": 2, "stroke-linejoin": "round" });
  return svg;
}

const played = (duel) => duel.mine.shots + duel.theirs.shots > 0;
/** Knives have a name per side and skin in Demos. */
const weapon = (name) => (!name ? "nothing" : /knife|bayonet|karambit|daggers/i.test(name) ? "knife" : name);
const matchup = (duel) => `Your ${weapon(duel.weapon)} vs ${weapon(duel.enemyWeapon)}`;
const headline = (duel, enemy) => ({ won: `You killed ${enemy}`, lost: `${enemy} killed you`, open: `You and ${enemy}, no kill` })[duel.outcome];

async function matchPage(id) {
  const [match, data] = await Promise.all([api(`matches/${id}`), api(`matches/${id}/duels`)]);
  const { stats } = match;
  document.title = `${mapName(match.map)} ${stats.roundsFor}:${stats.roundsAgainst} · omarCS`;
  const names = new Map(data.players.map((player) => [player.steamId, player.name]));
  const mine = data.duels.flatMap((duel) => duel.shots.filter((shot) => shot.shooter === data.player));
  const list = h("div", {});
  const filter = h("div", { class: "filters", role: "group", "aria-label": "Which duels" });
  let everything = false;

  function render() {
    const shown = data.duels.filter((duel) => played(duel) && (everything || duel.outcome !== "open"));
    filter.replaceChildren(...[[false, "Kills and deaths"], [true, "Every exchange of fire"]].map(([all, label]) =>
      h("button", { "aria-pressed": String(everything === all), onclick: () => { everything = all; render(); } }, label)));
    const rounds = [...new Set(shown.map((duel) => duel.round))];
    list.replaceChildren(...rounds.map((round) =>
      h("section", { class: "round" }, h("h3", {}, `Round ${round}`),
        h("div", {}, shown.filter((duel) => duel.round === round).map((duel) =>
          h("a", { class: "duel", href: `#/match/${id}/duel/${duel.id}` },
            h("b", { class: duel.outcome === "won" ? "won" : duel.outcome === "lost" ? "lost" : "soft" }, headline(duel, names.get(duel.enemy) ?? "Unknown")),
            h("span", { class: "soft hide" }, `${matchup(duel)}, ${metres(duel.distance)}`),
            h("span", { class: "soft hide" }, duel.mine.shots ? `You hit ${duel.mine.hits} of ${duel.mine.shots}` : "You didn't shoot"),
            h("span", { class: "watch" }, "Watch"))))))); 
  }
  render();

  return h("main", { class: "page" },
    h("nav", { class: "crumbs" }, h("a", { href: "#/" }, "Matches"), h("span", {}, mapName(match.map))),
    h("div", { class: "top" },
      h("h1", {}, mapName(match.map)),
      h("span", { class: `num ${resultClass(stats.result)}` }, `${{ W: "Won", L: "Lost" }[stats.result] ?? "Tied"} ${stats.roundsFor}:${stats.roundsAgainst}`),
      h("span", { class: "soft" }, when(match.playedAt))),
    h("div", { class: "figures" },
      figure(stats.rating.toFixed(2), "rating"),
      figure(stats.kills, "kills"),
      figure(stats.deaths, "deaths"),
      figure(stats.assists, "assists"),
      figure(stats.adr.toFixed(0), "damage per round")),
    h("h2", {}, "Duels"),
    h("p", { class: "note" }, "Pick one to watch it play back and see where every bullet went."),
    filter, list,
    mine.length > 0 && [
      h("h2", { class: "later" }, `All ${mine.length} bullets you fired at someone`),
      h("div", { class: "split" }, Object.entries(VERDICTS).map(([key, { color, label }]) => {
        const count = mine.filter((shot) => shot.verdict === key).length;
        return count > 0 && h("i", { title: label, style: { background: color, flexGrow: String(count) } });
      })),
      verdictKey(mine, true),
    ]);
}

/** Explains the colours; only lists the ones on screen. */
function verdictKey(shots, counts = false) {
  return h("ul", { class: "key" }, Object.entries(VERDICTS).map(([key, { color, label, detail }]) => {
    const count = shots.filter((shot) => shot.verdict === key).length;
    return count > 0 && h("li", {}, h("i", { style: { background: color } }), h("b", {}, counts ? `${label} ${count}` : label), h("span", {}, detail));
  }));
}

async function duelPage(id, index) {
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
    const own = await api("settings").catch(() => ({}));
    if (gone) return;
    const viewmodel = {};
    for (const [key, name] of Object.entries({ fov: "fov", x: "offset_x", y: "offset_y", z: "offset_z" })) {
      if (Number.isFinite(parseFloat(own[`viewmodel_${name}`]))) viewmodel[key] = Number(own[`viewmodel_${name}`]);
    }
    const aim = new ResizeObserver(() => cross.replaceChildren(crosshair(own, stage.clientHeight)));
    aim.observe(stage);
    cover.replaceChildren(h("p", {}, `Loading ${mapName(data.map)}…`));
    viewer = new Viewer(stage, {
      map: data.map, ticks, me: seat(data.player), enemy: seat(duel.enemy), shots, weapons: data.weapons, enemyName: enemy, settings: { viewmodel },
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
    cleanup = () => {
      gone = true;
      removeEventListener("keydown", onKey);
      resized.disconnect();
      viewer?.dispose();
    };
    render();
    start().catch((problem) => {
      if (gone) return;
      stage.append(cover);
      cover.replaceChildren(h("p", {}, "The 3D view could not start."), h("p", { class: "soft" }, problem.message));
    });
  };
  return page;
}

/** Waits until the server has exported a map, saying what is going on. */
async function prepare(map, cover, gone) {
  const started = Date.now();
  while (!gone()) {
    const response = await fetch(`/api/scene/${map}`);
    // A server started before this page was built exports nothing by itself.
    if (response.status === 404) return;
    const scene = await response.json();
    if (!response.ok) throw new Error(scene.error);
    if (scene.status === "ready") return;
    if (scene.status === "failed") throw new Error(scene.message);
    cover.replaceChildren(
      h("p", {}, `Getting ${mapName(map)} ready`),
      h("p", { class: "soft" }, `Copying the map and player models out of your CS2 install. This happens once per map and usually takes under a minute. ${Math.round((Date.now() - started) / 1000)} s so far.`));
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

/** CS2 units are inches. */
const inches = (units) => (units * 2.54 >= 100 ? `${((units * 2.54) / 100).toFixed(1)} m` : `${(units * 2.54).toFixed(0)} cm`);

function summary(duel) {
  const told = (who, whom, side) => (side.shots ? `${who} hit ${side.hits} of ${side.shots} bullets for ${side.damage} damage.` : `${who} didn't shoot at ${whom}.`);
  return `${matchup(duel)}, ${metres(duel.distance)} apart. ${told("You", "them", duel.mine)} ${told("They", "you", duel.theirs)}`;
}

function outcome(shot) {
  if (shot.hit) return `${VERDICTS[shot.verdict].label}, ${GROUPS[shot.hit.group] ?? "body"}, ${shot.hit.damage} damage${shot.hit.kill ? ", kill" : ""}`;
  return { spreadMiss: "Unlucky miss, spread", aimMiss: `Missed by ${inches(shot.miss)}`, blocked: "Blocked by something" }[shot.verdict];
}

/** One sentence on why a bullet did what it did. */
function explain(shot, enemy) {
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

addEventListener("hashchange", navigate);
navigate();
