// What is written over a movie: titles, the kills so far, who is who, the
// crosshair and the scope. Drawn at the size of the picture.
import { crosshair, fromCode } from "../crosshair.js";
import { iconOf } from "../items.js";
import { api } from "../ui.js";

const FACE = "Archivo, 'Inter', 'Helvetica Neue', sans-serif";
const SIDES = { T: "#e8b64c", CT: "#7fb2ff" };
const MINE = "#ff4d3d";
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
  }

  async ready() {
    const weapons = new Set([...this.rounds.values()].flatMap(({ about }) => about.kills.map(({ weapon }) => NAMES[weapon] ?? weapon)));
    const wanted = [...[...weapons].map((name) => [name, `/api/icon/equipment/${name}.svg`]), ...["headshot", "penetrate", "smoke_kill", "blind_kill", "noscope"].map((name) => [name, `/api/icon/kill/icon_${name}.svg`])];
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
    if (reel.look.killFeed) this.feed(shot, stage.tick);
    if (shot.seat === reel.hero) this.plate(shot, second, stage.tick);
    if (shot.caption?.text) this.caption(shot, second, hero);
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

  caption({ caption: { text, small, style }, seconds }, second, hero) {
    const { draw, unit } = this;
    const [width, height] = this.reel.size;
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
      // Lands big and stays, growing only a little.
      const scale = 1 + 1.6 * (1 - out(second / 0.16)) + 0.05 * (second / seconds);
      // Beside the hero, on the side with more room.
      const words = text.toUpperCase();
      const size = Math.min(190, (190 * width * 0.6) / this.wide(words, 190));
      const half = this.wide(words, size) / 2 + 60 * unit;
      const middle = width * (Math.abs(hero - 0.5) < 0.06 ? 0.5 : hero > 0.5 ? 0.36 : 0.64);
      draw.translate(Math.max(half, Math.min(width - half, middle)), height * 0.56);
      draw.scale(scale, scale);
      this.text(words, 0, 0, size, { weight: 900, align: "center", wide: 125, space: -2 });
      if (small) this.text(small, 0, 62 * unit, 34, { weight: 600, align: "center" });
    }
    draw.restore();
  }

  /** The hero's kills of the round so far, piling up. */
  feed(shot, tick) {
    const { draw, unit, match, reel } = this;
    const round = this.rounds.get(shot.round);
    const mine = match.players[reel.hero].steamId;
    const seen = round.about.kills.filter((kill) => kill.attacker === mine && kill.victimSide !== kill.attackerSide && kill.tick <= tick).slice(-5);
    const name = (steamId) => match.players.find((player) => player.steamId === steamId)?.name ?? "";
    const [high, gap, size] = [38, 7, 21];
    let y = this.bar + 40 * unit;
    for (const kill of seen) {
      const age = (tick - kill.tick) / 64;
      const icons = [NAMES[kill.weapon] ?? kill.weapon, kill.headshot && "headshot", kill.throughWall && "penetrate", kill.throughSmoke && "smoke_kill", kill.attackerBlind && "blind_kill", kill.noScope && "noscope"].filter(Boolean).map((icon) => this.icons.get(icon)).filter(Boolean);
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
      draw.globalAlpha = out(age / 0.12);
      x += (1 - out(age / 0.18)) * 40 * unit;
      draw.beginPath();
      draw.roundRect(x, y, width, high * unit, 5 * unit);
      draw.fillStyle = "rgba(8,8,10,0.72)";
      draw.fill();
      draw.lineWidth = 2.4 * unit;
      draw.strokeStyle = MINE;
      draw.stroke();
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
      y += (high + gap) * unit;
    }
  }

  /** Whose eyes these are, and a mark for every kill of the round. */
  plate(shot, second, tick) {
    const { draw, unit, match, reel } = this;
    const round = this.rounds.get(shot.round);
    const hero = match.players[reel.hero];
    const kills = round.about.kills.filter((kill) => kill.attacker === hero.steamId && kill.victimSide !== kill.attackerSide);
    const side = round.sides[reel.hero] === 2 ? "T" : "CT";
    const height = reel.size[1];
    const [x, y] = [48 * unit, height - this.bar - 60 * unit];
    draw.save();
    draw.fillStyle = SIDES[side];
    draw.fillRect(x, y - 27 * unit, 5 * unit, 34 * unit);
    const wide = this.text(hero.name, x + 18 * unit, y, 32, { weight: 800 });
    kills.forEach((kill, index) => {
      const since = (tick - kill.tick) / 64;
      const done = since >= 0;
      const pop = done ? 1 + 0.9 * Math.max(0, 1 - since / 0.3) : 1;
      const [cx, cy, size] = [x + 18 * unit + wide + (30 + index * 21) * unit, y - 11 * unit, 6 * unit * pop];
      draw.beginPath();
      draw.arc(cx, cy, size, 0, 7);
      draw.fillStyle = done ? MINE : "rgba(255,255,255,0.28)";
      draw.fill();
    });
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
      draw.arc(width / 2, height / 2, reach, 0, 7, true);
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
