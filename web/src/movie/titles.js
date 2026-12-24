// What is written over a movie: titles, the clock, the kills so far, the
// crosshair and the scope. Drawn at the size of the picture.
import { crosshair, fromCode } from "../crosshair.js";
import { iconOf } from "../items.js";
import { api } from "../ui.js";

const FACE = "Archivo, 'Inter', 'Helvetica Neue', sans-serif";
const SIDES = { T: "#e8b64c", CT: "#7fb2ff" };
const MINE = "#ff4d3d";
/** The colour of a side of the game, 2 or 3, as three numbers from 0 to 1. */
export const sideColor = (side) => [1, 3, 5].map((at) => parseInt(SIDES[side === 2 ? "T" : "CT"].slice(at, at + 2), 16) / 255);
const ROUND = 115;
const FUSE = 40;
/** From here on the clock warns, and counts tenths, in seconds. */
const LATE = 10;
const LAST = 5;
/** The size of the clock painted on a wall, in dots; the shape is that of `SHAPE` in wall.rs. */
const BOARD = [1280, 512];
const AMBER = "#ffb52e";
/** How long the clock stands still when the bomb is planted, and a kill is listed, in seconds. */
const HELD = 1.7;
const LISTED = 7;
/** How long a new kill of the hero is listed large, how much larger, and how long the mark on the crosshair stays, in seconds. */
const LOUD = 0.9;
const LARGER = 0.75;
const MARKED = 0.55;
/** Shots go back at most this many ticks to show a kill again. */
const AGAIN = 192;
/** How long titles take to come and go, in seconds. */
const COME = 0.28;
const GO = 0.22;
/** Weapons whose icon goes by another name. */
const NAMES = { m4a1_silencer_off: "m4a1_silencer", usp_silencer_off: "usp_silencer", inferno: "inferno", hegrenade: "hegrenade" };

const load = (address) => new Promise((done) => {
  const image = new Image();
  image.onload = () => done(image);
  image.onerror = () => done(null);
  image.src = address;
});

const out = (share) => 1 - (1 - Math.max(0, Math.min(1, share))) ** 3;

export class Titles {
  constructor(reel, match, rounds) {
    Object.assign(this, { reel, match, rounds });
    const [width, height] = reel.size;
    this.canvas = new OffscreenCanvas(width, height);
    this.draw = this.canvas.getContext("2d");
    /** A thousandth of the picture's height. */
    this.unit = height / 1000;
    const { bars } = reel.look;
    /** How much of the picture is behind a black bar at the top, and at the bottom. */
    this.bar = bars > width / height ? (height - width / bars) / 2 : 0;
    this.icons = new Map();
    this.sides = new Map();
  }

  async ready() {
    const weapons = new Set([...this.rounds.values()].flatMap(({ about }) => about.kills.map(({ weapon }) => NAMES[weapon] ?? weapon)));
    const wanted = [...[...weapons].map((name) => [name, `/api/icon/equipment/${name}.svg`]), ...["icon_headshot", "penetrate", "smoke_kill", "blind_kill", "noscope"].map((name) => [name, `/api/icon/kill/${name}.svg`])];
    await Promise.all(wanted.map(async ([name, address]) => this.icons.set(name, await load(address))));
    await Promise.all(["900 40px", "700 40px", "600 40px"].map((size) => document.fonts.load(`${size} ${FACE}`).catch(() => {})));
    if (!this.reel.look.crosshair) return;
    const mine = this.match.players[this.reel.hero];
    const settings = mine.steamId === this.match.player ? await api("settings") : fromCode(mine.look?.crosshair);
    const drawing = crosshair(settings ?? {}, this.reel.size[1]);
    drawing.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    this.cross = await load(`data:image/svg+xml,${encodeURIComponent(drawing.outerHTML)}`);
  }

  /** The words over `second` of a shot, and `eyes` if it is seen with someone's. */
  paint(shot, second, { stage, blind = 0, hero = 0.5 }) {
    const { draw, canvas, reel } = this;
    draw.reset();
    if (shot.seat !== null) this.view(shot, stage, blind);
    if (shot.seat === reel.hero && reel.look.hitMarker) this.mark(shot, second);
    if (reel.look.killFeed) this.feed(shot, stage.tick);
    if (shot.clock && shot.clock !== "wall") this.clock(shot, stage.tick, second, hero);
    if (shot.caption?.text && second >= shot.said) this.caption(shot, second, hero);
    return canvas;
  }

  text(words, x, y, size, { weight = 700, align = "left", color = "#fff", wide = 100, space = 0, shadow = 0.5 } = {}) {
    const { draw, unit } = this;
    draw.font = `${weight} ${size * unit}px ${FACE}`;
    draw.fontStretch = wide > 110 ? "expanded" : wide < 90 ? "condensed" : "normal";
    draw.letterSpacing = `${space * unit}px`;
    draw.textAlign = align;
    draw.textBaseline = "alphabetic";
    draw.shadowColor = `rgba(0,0,0,${shadow})`;
    draw.shadowBlur = size * 0.35 * unit;
    draw.fillStyle = color;
    draw.fillText(words, x, y);
    draw.shadowBlur = 0;
    return draw.measureText(words).width;
  }

  /** How wide big words come out. */
  wide(words, size) {
    const { draw, unit } = this;
    draw.save();
    draw.font = `900 ${size * unit}px ${FACE}`;
    draw.fontStretch = "expanded";
    draw.letterSpacing = `${-2 * unit}px`;
    const { width } = draw.measureText(words);
    draw.restore();
    return width;
  }

  /** A word that lands `since` seconds ago: too big at first, its colors apart, the last one out of blue. */
  slam(word, x, size, since, last) {
    const { draw, unit } = this;
    const far = Math.exp(-since / 0.07);
    const scale = 1 + (last ? 2.4 : 1.5) * Math.exp(-since / 0.045) + 0.07 * Math.exp(-since / 0.2);
    draw.save();
    draw.translate(x, -size * 0.36 * unit);
    draw.scale(scale, scale);
    draw.translate(0, size * 0.36 * unit);
    const look = { weight: 900, align: "center", wide: 125, space: -2 };
    const alpha = draw.globalAlpha * Math.min(1, since / 0.05);
    if (far > 0.02) {
      draw.globalCompositeOperation = "lighter";
      for (const [way, color] of [[-1, "#ff2a6d"], [1, "#19e3ff"]]) {
        draw.globalAlpha = alpha * Math.min(1, far * 1.6);
        this.text(word, way * (6 + 34 * far) * unit, 0, size, { ...look, color, shadow: 0 });
      }
      draw.globalCompositeOperation = "source-over";
    }
    draw.globalAlpha = alpha;
    const cold = last ? Math.exp(-since / 0.16) : 0;
    const color = `rgb(${[30, 120, 255].map((part) => Math.round(255 + (part - 255) * cold)).join(",")})`;
    this.text(word, 0, 0, size, { ...look, color, shadow: 0.6 });
    draw.restore();
  }

  caption(shot, now, hero) {
    const { caption: { text, small, style }, seconds: all, said, start } = shot;
    const { draw, unit } = this;
    const [width, height] = this.reel.size;
    const [second, seconds] = [now - said, all - said];
    const here = out(second / COME) * out((seconds - second) / GO);
    draw.save();
    draw.globalAlpha = here;
    if (style === "corner") {
      const x = 48 * unit;
      const y = height - this.bar - 62 * unit;
      draw.fillStyle = MINE;
      draw.fillRect(x, y - 30 * unit, 5 * unit, 38 * unit * here);
      this.text(text, x + 18 * unit, y, 34, { weight: 800 });
    } else if (style === "title") {
      // Letters settle into place while the camera comes down.
      const spread = 6 + 26 * (1 - out(second / 1.4));
      const y = this.bar + (height - 2 * this.bar) * 0.23;
      this.text(text.toUpperCase(), width / 2 + (spread / 2) * unit, y, 132, { weight: 900, align: "center", space: spread, wide: 125 });
      if (small) {
        draw.globalAlpha = here * out((second - 0.35) / 0.5);
        this.text(small.toUpperCase(), width / 2 + 5 * unit, y + 62 * unit, 32, { weight: 600, align: "center", space: 10 });
      }
    } else {
      // Beside the hero, on the side with more room.
      const words = text.toUpperCase();
      const parts = words.split(" ");
      // Above the crosshair where a kill is marked on it.
      const marked = this.reel.look.hitMarker && shot.seat === this.reel.hero && shot.kills.length > 0;
      const most = marked ? 170 : 210;
      const size = Math.min(most, (most * width * 0.62) / this.wide(words, most));
      const all = this.wide(words, size);
      const half = all / 2 + 60 * unit;
      // They stay on the side they landed on, whoever moves.
      if (!this.sides.has(start)) this.sides.set(start, marked || (Math.abs(hero - 0.5) < 0.06 && parts.length > 1) ? 0.5 : hero > 0.5 ? 0.34 : 0.66);
      const middle = width * this.sides.get(start);
      draw.translate(Math.max(half, Math.min(width - half, middle)), height * (marked ? 0.33 : 0.58));
      const steady = 1 + 0.06 * (second / seconds);
      draw.scale(steady, steady);
      // One word with every beat, each landing hard.
      const beats = (this.reel.music?.beats ?? []).filter((beat) => beat > start + said + 0.2).map((beat) => beat - start - said);
      const gap = this.wide(`${parts[0]} ${parts[0]}`, size) - 2 * this.wide(parts[0], size);
      let x = -all / 2;
      parts.forEach((part, index) => {
        const room = this.wide(part, size);
        const since = second - (index ? beats[index - 1] ?? index * 0.3 : 0);
        if (since >= 0) this.slam(part, x + room / 2, size, since, index > 0 && index === parts.length - 1);
        x += room + gap;
      });
      if (small) this.text(small, 0, 62 * unit, 34, { weight: 600, align: "center" });
    }
    draw.restore();
  }

  /** What the clock says at a tick: `{ words, color, beat }`. */
  time(round, tick) {
    const { live, bomb } = round.about;
    const when = (name) => bomb.find(({ moment }) => moment === name)?.tick ?? Infinity;
    const planted = when("planted");
    const now = Math.min(tick, when("defused"));
    const since = (now - planted) / 64;
    const stopped = since >= 0 && since < HELD;
    const fuse = since >= HELD;
    const left = Math.max(0, fuse ? FUSE - since : ROUND - (Math.min(now, planted) - live) / 64);
    const tenths = !fuse && left < LAST;
    // Rounded up, as the game does, until tenths matter.
    const whole = tenths ? Math.floor(left * 10) / 10 : Math.ceil(left);
    const words = tenths ? whole.toFixed(1) : `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
    const color = fuse || left < LAST ? MINE : left < LATE ? AMBER : "#fff";
    // Every second lands like a heartbeat once it is late.
    const beat = stopped ? Math.exp(-since / 0.14) : !fuse && left < LATE ? Math.exp(-((Math.ceil(left) - left) % 1) / 0.16) : 0;
    return { words, color, beat };
  }

  clock(shot, tick, second, hero) {
    const { draw, unit } = this;
    const [width, height] = this.reel.size;
    const round = this.rounds.get(shot.round);
    const { words, color, beat } = this.time(round, tick);
    const big = shot.clock === "big";
    const size = big ? 330 : 62;
    draw.save();
    draw.font = `900 ${size * unit}px ${FACE}`;
    draw.fontStretch = "normal";
    draw.letterSpacing = "0px";
    // Every digit gets the same room, so nothing jumps about.
    const cell = Math.max(...[..."0123456789"].map((digit) => draw.measureText(digit).width));
    const rooms = [...words].map((letter) => (/\d/.test(letter) ? cell : /[:.]/.test(letter) ? cell * 0.42 : draw.measureText(letter).width));
    const scale = 1 + (big ? 0.05 : 0.14) * beat;
    const y = big ? height * 0.62 : this.bar + 84 * unit;
    // On a plate, for the sky is as bright as it is.
    if (!big) this.sign(width / 2, y - 23 * unit, rooms.reduce((sum, room) => sum + room, 0) + 44 * unit, 62 * unit, "rgba(8,8,10,0.55)");
    // Big, it stands beside the hero and reaches behind them.
    const all = rooms.reduce((sum, room) => sum + room, 0);
    const beside = Math.abs(hero - 0.5) < 0.06 ? width / 2 : hero > 0.5 ? hero * width - all * 0.53 : hero * width + all * 0.53;
    draw.translate(big ? Math.max(all * 0.55, Math.min(width - all * 0.55, beside)) : width / 2, y - size * 0.36 * unit);
    draw.scale(scale, scale);
    draw.globalAlpha = big ? 0.94 * out(second / 0.2) : 1;
    let x = -all / 2;
    [...words].forEach((letter, index) => {
      this.text(letter, x + rooms[index] / 2, size * 0.36 * unit, size, { weight: 900, align: "center", color, shadow: 0.55 });
      x += rooms[index];
    });
    draw.restore();
  }

  /** The clock as it is painted on a wall, which keeps the time the bomb was planted at. */
  board(shot, tick) {
    const round = this.rounds.get(shot.round);
    const planted = round.about.bomb.find(({ moment }) => moment === "planted")?.tick ?? Infinity;
    const { words, color, beat } = this.time(round, Math.min(tick, planted));
    if (words !== this.painted) {
      this.painted = words;
      this.wall ??= new OffscreenCanvas(...BOARD);
      const [wide, high] = BOARD;
      const pen = this.wall.getContext("2d");
      pen.reset();
      const size = high * 1.12;
      pen.font = `900 ${size}px ${FACE}`;
      pen.textAlign = "center";
      pen.lineJoin = "round";
      const cell = Math.max(...[..."0123456789"].map((digit) => pen.measureText(digit).width));
      const rooms = [...words].map((letter) => (/\d/.test(letter) ? cell : cell * 0.46));
      const all = rooms.reduce((sum, room) => sum + room, 0);
      pen.translate(wide / 2, high / 2 + size * 0.35);
      pen.scale(Math.min(1, (wide * 0.94) / all), 1);
      // Dark around the edge, or it would be lost on a white wall.
      for (const ink of ["shade", "paint"]) {
        let x = -all / 2;
        [...words].forEach((letter, index) => {
          const middle = x + rooms[index] / 2;
          if (ink === "shade") {
            pen.shadowColor = pen.strokeStyle = "rgba(6,6,8,0.75)";
            pen.shadowBlur = 26;
            pen.lineWidth = 10;
            pen.strokeText(letter, middle, 0);
          } else {
            pen.shadowBlur = 0;
            pen.fillStyle = color;
            pen.fillText(letter, middle, 0);
          }
          x += rooms[index];
        });
      }
    }
    return { canvas: this.wall, words, beat };
  }

  sign(x, y, wide, high, color) {
    const { draw, unit } = this;
    draw.save();
    draw.beginPath();
    draw.roundRect(x - wide / 2, y - high / 2, wide, high, 6 * unit);
    draw.fillStyle = color;
    draw.fill();
    draw.restore();
  }

  /** The hero's kills of the round so far, piling up, and who was lost just now. */
  feed(shot, now) {
    // Seen once more from elsewhere, a kill is listed already.
    const { shots } = this.reel;
    const before = shots.slice(0, shots.indexOf(shot)).filter(({ round }) => round === shot.round).map(({ ticks }) => ticks.at(-1));
    const tick = Math.max(now, ...before.filter((end) => end - now < AGAIN));
    const { draw, unit, match, reel } = this;
    const round = this.rounds.get(shot.round);
    const mine = match.players[reel.hero].steamId;
    const ours = round.sides[reel.hero] === 2 ? "T" : "CT";
    const mineToo = (kill) => kill.attacker === mine && kill.victimSide !== kill.attackerSide;
    // With the last of them all of the hero's kills come back.
    const own = round.about.kills.filter(mineToo);
    const last = own.length > 2 ? own.at(-1).tick : Infinity;
    const age = (kill) => (tick >= last && mineToo(kill) ? tick - last : tick - kill.tick) / 64;
    const seen = round.about.kills.filter((kill) => kill.tick <= tick && (tick >= last ? mineToo(kill) : age(kill) < LISTED + 0.4 && (mineToo(kill) || (reel.look.losses && kill.victimSide === ours)))).slice(-7);
    const name = (steamId) => match.players.find((player) => player.steamId === steamId)?.name ?? "";
    const [high, gap, size] = [38, 7, 21];
    let y = this.bar + 40 * unit;
    // It has said what it had to once the round is over.
    const gone = tick >= last ? 1 : 1 - out((tick - round.about.end) / 64 / 0.6);
    for (const kill of seen) {
      const old = age(kill);
      const icons = [NAMES[kill.weapon] ?? kill.weapon, kill.noScope && "noscope", kill.throughSmoke && "smoke_kill", kill.throughWall && "penetrate", kill.attackerBlind && "blind_kill", kill.headshot && "icon_headshot"].filter(Boolean).map((icon) => this.icons.get(icon)).filter(Boolean);
      draw.font = `700 ${size * unit}px ${FACE}`;
      draw.letterSpacing = "0px";
      draw.fontStretch = "normal";
      const names = [kill.attacker, kill.victim].map(name);
      const [left, right] = names.map((text) => draw.measureText(text).width);
      const tall = 21 * unit;
      const pictures = icons.map((icon) => (icon.width / icon.height) * tall);
      const pad = 13 * unit;
      const width = left + right + pictures.reduce((sum, wide) => sum + wide + pad * 0.7, 0) + pad * 2.6;
      let x = reel.size[0] - 40 * unit - width;
      draw.save();
      draw.globalAlpha = out(old / 0.12) * gone * (tick >= last ? 1 : Math.min(1, Math.max(0, (LISTED + 0.4 - old) / 0.4)));
      x += (1 - out(old / 0.18)) * 40 * unit;
      // A new one of the hero's is large until it has been read.
      const large = tick < last && mineToo(kill) ? 1 + LARGER * (1 - out((old - LOUD) / 0.35)) : 1;
      const edge = reel.size[0] - 40 * unit;
      draw.translate(edge, y);
      draw.scale(large, large);
      draw.translate(-edge, -y);
      draw.beginPath();
      draw.roundRect(x, y, width, high * unit, 5 * unit);
      draw.fillStyle = "rgba(8,8,10,0.72)";
      draw.fill();
      if (mineToo(kill)) {
        draw.lineWidth = 2.4 * unit;
        draw.strokeStyle = MINE;
        draw.stroke();
      }
      const base = y + (high / 2 + size * 0.36) * unit;
      x += pad;
      this.text(names[0], x, base, size, { color: SIDES[kill.attackerSide], shadow: 0 });
      x += left + pad * 0.7;
      icons.forEach((icon, index) => {
        draw.drawImage(icon, x, y + (high * unit - tall) / 2, pictures[index], tall);
        x += pictures[index] + pad * 0.7;
      });
      this.text(names[1], x, base, size, { color: SIDES[kill.victimSide], shadow: 0 });
      draw.restore();
      y += (high * large + gap) * unit;
    }
  }

  /** Four strokes that snap in around the crosshair with a kill, for whoever dies may be too far away or hidden. */
  mark({ kills }, second) {
    const since = second - Math.max(-Infinity, ...kills.map(([at]) => at).filter((at) => at <= second));
    if (!(since < MARKED)) return;
    const { draw, unit } = this;
    const [width, height] = this.reel.size;
    const scale = 1 + 1.6 * Math.exp(-since / 0.04);
    draw.save();
    draw.translate(width / 2, height / 2);
    draw.scale(scale, scale);
    draw.globalAlpha = out((MARKED - since) / 0.2);
    draw.lineCap = "round";
    draw.beginPath();
    for (const [x, y] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      draw.moveTo(x * 13 * unit, y * 13 * unit);
      draw.lineTo(x * 30 * unit, y * 30 * unit);
    }
    for (const [wide, color] of [[9, "rgba(8,8,10,0.7)"], [5, MINE]]) {
      draw.lineWidth = wide * unit;
      draw.strokeStyle = color;
      draw.stroke();
    }
    draw.restore();
  }

  /** What only shows on someone's own screen. */
  view(shot, stage, blind) {
    const { draw, reel } = this;
    const [width, height] = reel.size;
    const round = this.rounds.get(shot.round);
    const { tick } = stage;
    const dead = round.dead(shot.seat, tick);
    const zoom = round.track(shot.seat, "zoom", tick);
    const scoped = !dead && round.track(shot.seat, "scoped", tick) && zoom <= 40;
    if (scoped) {
      const reach = height * 0.47;
      draw.fillStyle = "#000";
      draw.beginPath();
      draw.rect(0, 0, width, height);
      draw.moveTo(width / 2 + reach, height / 2);
      draw.arc(width / 2, height / 2, reach, 0, 2 * Math.PI, true);
      draw.fill();
      draw.fillRect(width / 2 - 1, height / 2 - reach, 2, reach * 2);
      draw.fillRect(width / 2 - reach, height / 2 - 1, reach * 2, 2);
    } else if (this.cross && shot.seat === reel.hero && !dead) {
      draw.drawImage(this.cross, Math.round((width - this.cross.width) / 2), Math.round((height - this.cross.height) / 2));
    }
    if (blind > 0) {
      draw.fillStyle = `rgba(255,255,255,${blind})`;
      draw.fillRect(0, 0, width, height);
    }
  }
}
