// Matches as a row of marks: bars from a middle line, or dots, with a line of
// averages through them. Drawn in percentages, so charts fit any width.
import { h, hint } from "./ui.js";

const SVG = "http://www.w3.org/2000/svg";

/**
 * `items` are { value, tone, href, words }, `line` a value or null for each of
 * them, `marks` are [value, label] for the lines across. `base` turns dots
 * into bars that grow up or down from it. Values outside `low` and `high` sit
 * on the edge. With `keys`, every mark can be reached with the keyboard.
 */
export function plot({ items, line = null, low, high, marks = [], base = null, label, keys = false, kind = "" }) {
  const across = (index) => ((index + 0.5) / items.length) * 100;
  const up = (value) => ((Math.min(high, Math.max(low, value)) - low) / (high - low || 1)) * 100;
  const mark = (item, index) => {
    const node = h(item.href ? "a" : "span", { href: item.href, class: `mark-${base === null ? "dot" : "bar"} ${item.tone ?? ""}`, tabindex: item.href && !keys ? "-1" : null, "aria-label": item.words });
    node.style.left = `${across(index)}%`;
    if (base === null) node.style.bottom = `${up(item.value)}%`;
    else {
      const [from, to] = [up(base), up(item.value)].sort((a, b) => a - b);
      Object.assign(node.style, { bottom: `${from}%`, height: `max(3px, ${to - from}%)`, width: `${100 / items.length}%`, transformOrigin: item.value < base ? "top" : "bottom" });
    }
    return item.words ? hint(node, item.words) : node;
  };
  return h("div", { class: `plot ${kind}`, role: keys ? "group" : "img", "aria-label": label },
    marks.map(([value, text]) => h("div", { class: `rule ${value === base ? "base" : ""}`, style: { bottom: `${up(value)}%` } }, h("span", {}, text))),
    h("div", { class: "marks" }, line && trace(line, across, up), items.map(mark)));
}

function trace(values, across, up) {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 100 100");
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("aria-hidden", "true");
  const points = values.map((value, index) => (value === null ? null : [across(index), 100 - up(value)])).filter(Boolean);
  const path = document.createElementNS(SVG, "polyline");
  path.setAttribute("class", "line");
  path.setAttribute("points", points.map((point) => point.map((value) => value.toFixed(2)).join()).join(" "));
  svg.append(path);
  return svg;
}

/** The average of each value and the ones before it, `span` in all. */
export const running = (values, span = 10) => values.map((_, index) => {
  const recent = values.slice(Math.max(0, index - span + 1), index + 1);
  return recent.reduce((sum, value) => sum + value, 0) / recent.length;
});
