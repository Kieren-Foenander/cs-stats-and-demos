// Moments laid out on the game's own map picture.
import { loadRadar } from "../radar.js";
import { h, mapName } from "../ui.js";
import { hint } from "./parts.js";

const SVG = "http://www.w3.org/2000/svg";
/** Marks and lines are drawn in this many units, whatever size it is shown at. */
const SIZE = 1000;

export function shape(tag, attributes, ...children) {
  const node = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) if (value != null) node.setAttribute(name, value);
  node.append(...children);
  return node;
}

/**
 * `marks` are { at, color, label, open, from, group }: a dot, and with `from`
 * a line leading to it. `glow` is a colour to show how close together they
 * are. Maps with floors show one at a time.
 */
export function picture(map, marks, { glow = null } = {}) {
  const canvas = h("canvas", { width: SIZE, height: SIZE });
  const layer = shape("svg", { viewBox: `0 0 ${SIZE} ${SIZE}`, role: "group", "aria-label": `Marks on ${mapName(map)}` });
  const floors = h("div", { class: "segments", role: "group", "aria-label": "Floor" });
  const frame = h("div", { class: "picture" }, canvas, layer, floors);
  loadRadar(map).then((radar) => {
    const floorOf = (mark) => radar.floor(mark.at[2]);
    const busiest = radar.floors.map((_, floor) => marks.filter((mark) => floorOf(mark) === floor).length);
    const draw = (floor) => {
      const context = canvas.getContext("2d");
      context.clearRect(0, 0, SIZE, SIZE);
      context.globalAlpha = 0.75;
      const place = radar.draw(context, SIZE, floor);
      context.globalAlpha = 1;
      const shown = marks.filter((mark) => floorOf(mark) === floor).map((mark) => ({ ...mark, point: place(mark.at), start: mark.from && place(mark.from) }));
      if (glow) heat(context, shown, glow);
      layer.replaceChildren(
        ...shown.filter(({ start }) => start).map(({ start, point, color }) => shape("line", { x1: start[0], y1: start[1], x2: point[0], y2: point[1], stroke: color, "stroke-width": 2.5, opacity: 0.55 })),
        ...shown.map(({ point: [cx, cy], color, label, open }) => {
          const dot = shape("circle", { cx, cy, r: 8, fill: color, stroke: "#15171a", "stroke-width": 2, tabindex: open ? 0 : null, role: open ? "button" : null, "aria-label": label });
          if (open) {
            dot.addEventListener("click", open);
            dot.addEventListener("keydown", (event) => event.key === "Enter" && open());
          }
          return hint(dot, label);
        }));
      floors.replaceChildren(...(radar.floors.length < 2 ? [] : radar.floors.map((_, index) =>
        h("button", { "aria-pressed": String(index === floor), onclick: () => draw(index) }, `${index ? "Lower" : "Upper"} floor (${busiest[index]})`))));
    };
    draw(busiest.indexOf(Math.max(...busiest)));
  }).catch(() => frame.replaceChildren(h("p", { class: "soft" }, `Your CS2 install has no map picture for ${mapName(map)}.`)));
  return frame;
}

/** Adds a soft spot per mark; where they pile up it gets stronger. */
function heat(context, marks, color) {
  const strength = Math.min(0.3, 5 / Math.max(marks.length, 1) + 0.05);
  context.save();
  for (const { point: [x, y] } of marks) {
    const spot = context.createRadialGradient(x, y, 0, x, y, 55);
    spot.addColorStop(0, color + Math.round(strength * 255).toString(16).padStart(2, "0"));
    spot.addColorStop(1, `${color}00`);
    context.fillStyle = spot;
    context.fillRect(x - 55, y - 55, 110, 110);
  }
  context.restore();
}
