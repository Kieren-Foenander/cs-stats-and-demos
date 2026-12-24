// The radar of a round: everyone, their nades and the bomb, seen from above.
import { SECOND } from "./round.js";

export const COLORS = { 2: "#e3a63f", 3: "#6ea8e8" };
const FLOWN = { smoke: "#d9d9d9", flash: "#ffffff", he: "#ff7a5c", molotov: "#ff9a3c", incendiary: "#ff9a3c", decoy: "#9adf7a" };
/** Metres a smoke covers, in the game's inches. */
const SMOKE = 144;

export class Minimap {
  constructor(canvas, radar) {
    Object.assign(this, { canvas, radar, floor: 0 });
    this.context = canvas.getContext("2d");
    this.backdrops = new Map();
  }

  /** The map does not change, so it is only drawn once per size. */
  backdrop(size, floor) {
    const key = `${size},${floor}`;
    if (!this.backdrops.has(key)) {
      this.backdrops.clear();
      const canvas = Object.assign(document.createElement("canvas"), { width: size, height: size });
      const at = this.radar.draw(canvas.getContext("2d"), size, floor);
      this.backdrops.set(key, { canvas, at });
    }
    return this.backdrops.get(key);
  }

  draw(round, tick, { watched, me, big }) {
    const { canvas, context } = this;
    const dots = Math.min(devicePixelRatio, 2);
    const size = Math.round(canvas.clientWidth * dots);
    if (!size) return;
    if (canvas.width !== size) canvas.width = canvas.height = size;
    const eyes = watched === null ? null : round.ticks.at(watched, tick);
    if (eyes) this.floor = this.radar.floor(eyes.origin[2]);
    const { floor } = this;
    const { canvas: map, at } = this.backdrop(size, floor);
    const unit = Math.hypot(...[0, 1].map((axis) => at([100, 0])[axis] - at([0, 0])[axis])) / 100;
    context.clearRect(0, 0, size, size);
    context.drawImage(map, 0, 0);
    this.places = [];

    const circle = ([x, y], radius, fill) => {
      context.beginPath();
      context.arc(x, y, radius, 0, Math.PI * 2);
      context.fillStyle = fill;
      context.fill();
    };
    const body = size * (big ? 0.0105 : 0.02);
    for (const fire of round.detail.fires) {
      if (tick < fire.from || tick > fire.to) continue;
      for (const flame of fire.flames) if (tick >= flame.from && tick <= flame.to) circle(at(flame.at), 38 * unit, "#ff7a2c99");
    }
    for (const grenade of round.detail.grenades) this.grenade(grenade, tick, at, unit, circle, body, dots);
    const bomb = round.bomb(tick);
    if (bomb) {
      const [x, y] = at(bomb.at);
      context.fillStyle = bomb.planted && Math.floor(tick / 20) % 2 ? "#ff5040" : "#ffcf3f";
      context.fillRect(x - body * 0.7, y - body * 0.55, body * 1.4, body * 1.1);
      context.lineWidth = dots;
      context.strokeStyle = "#000c";
      context.strokeRect(x - body * 0.7, y - body * 0.55, body * 1.4, body * 1.1);
    }

    for (const drawDead of [true, false]) {
      for (let seat = 0; seat < round.ticks.players; seat++) {
        const side = round.sides[seat];
        if (!side || round.dead(seat, tick) !== drawDead) continue;
        const death = round.deaths.get(seat);
        const state = round.ticks.at(seat, drawDead ? death.tick - 1 : tick);
        if (!state || (!drawDead && !state.health)) continue;
        const [x, y] = at(state.origin);
        const other = this.radar.floor(state.origin[2]) !== floor;
        context.globalAlpha = drawDead ? 0.55 : other ? 0.4 : 1;
        if (drawDead) {
          context.strokeStyle = COLORS[side];
          context.lineWidth = body * 0.32;
          context.beginPath();
          for (const turn of [-1, 1]) {
            context.moveTo(x - body * 0.5, y - body * 0.5 * turn);
            context.lineTo(x + body * 0.5, y + body * 0.5 * turn);
          }
          context.stroke();
        } else {
          const angle = (-state.yaw * Math.PI) / 180;
          context.save();
          context.translate(x, y);
          context.rotate(angle);
          if (seat === watched) {
            const reach = body * 9;
            const light = context.createRadialGradient(0, 0, body, 0, 0, reach);
            light.addColorStop(0, "#ffffff66");
            light.addColorStop(1, "#ffffff00");
            context.fillStyle = light;
            context.beginPath();
            context.moveTo(0, 0);
            context.arc(0, 0, reach, -0.78, 0.78);
            context.fill();
          }
          context.beginPath();
          context.moveTo(body * 1.75, 0);
          context.arc(0, 0, body, 0.62, Math.PI * 2 - 0.62);
          context.closePath();
          context.fillStyle = COLORS[side];
          context.fill();
          context.lineWidth = seat === watched ? body * 0.3 : dots;
          context.strokeStyle = seat === watched ? "#fff" : "#000c";
          context.stroke();
          context.restore();
          const since = round.fired(seat, tick);
          if (since < 6) {
            const reach = at([state.origin[0] + Math.cos((state.yaw * Math.PI) / 180) * 1400, state.origin[1] + Math.sin((state.yaw * Math.PI) / 180) * 1400]);
            context.strokeStyle = `rgba(255,236,170,${0.7 * (1 - since / 6)})`;
            context.lineWidth = dots;
            context.beginPath();
            context.moveTo(x, y);
            context.lineTo(...reach);
            context.stroke();
          }
          const blind = round.blind(seat, tick);
          if (blind > 0.05) circle([x, y], body * 0.95, `rgba(255,255,255,${blind})`);
          this.places.push({ seat, at: [x / dots, y / dots] });
        }
        if (big && !drawDead) this.name(round.match.players[seat].name + (seat === me ? " (you)" : ""), x, y + body * 2.6, dots);
        context.globalAlpha = 1;
      }
    }
  }

  name(text, x, y, dots) {
    const { context } = this;
    context.font = `650 ${13 * dots}px Archivo, system-ui, sans-serif`;
    context.textAlign = "center";
    context.lineWidth = 3 * dots;
    context.strokeStyle = "#000c";
    context.strokeText(text, x, y);
    context.fillStyle = "#fff";
    context.fillText(text, x, y);
  }

  grenade({ kind, path, popped, thrown, ended, position, thrower }, tick, at, unit, circle, body, dots) {
    const { context } = this;
    if (kind === "smoke" && popped && tick >= popped && tick <= ended) {
      const left = Math.min(1, (ended - tick) / (2 * SECOND), (tick - popped) / (0.4 * SECOND) + 0.3);
      circle(at(position), SMOKE * unit, `rgba(205,208,212,${0.75 * left})`);
      return;
    }
    if (tick < thrown || tick > (popped ?? ended) + 0.4 * SECOND) return;
    if (popped && tick >= popped) {
      if (kind === "flash" || kind === "he") circle(at(position), body * (1 + (tick - popped) / 6), kind === "flash" ? "#ffffffaa" : "#ff7a5caa");
      return;
    }
    context.strokeStyle = `${FLOWN[kind]}cc`;
    context.lineWidth = dots * 1.4;
    context.beginPath();
    let last = null;
    for (const [when, x, y] of path) {
      if (when > tick) break;
      last = at([x, y]);
      context.lineTo(...last);
    }
    context.stroke();
    if (last) circle(last, body * 0.45, FLOWN[kind]);
  }

  /** Who is under the pointer. */
  pick(x, y) {
    return this.places?.map(({ seat, at }) => ({ seat, gap: Math.hypot(at[0] - x, at[1] - y) })).filter(({ gap }) => gap < 18).sort((a, b) => a.gap - b.gap)[0]?.seat ?? null;
  }
}
