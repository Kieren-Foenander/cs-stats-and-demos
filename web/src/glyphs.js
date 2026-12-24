// Line drawings for buttons. The game's own icons, in items.js, stand for
// things in the match; these stand for things the page can do.
const SVG = "http://www.w3.org/2000/svg";

/** Paths on a 24 by 24 grid: `d` is drawn as a line, `fill` as a shape. */
const PATHS = {
  play: { fill: "M7 4.5v15l12.5-7.5z" },
  pause: { fill: "M6 4.5h4.2v15H6zM13.8 4.5H18v15h-4.2z" },
  again: { d: "M5 12a7 7 0 1 0 2.2-5.1M5 4v4h4" },
  back: { d: "M15 5l-7 7 7 7" },
  next: { d: "M9 5l7 7-7 7" },
  previousRound: { fill: "M5 5h2.4v14H5zM19 5v14L8.6 12z" },
  nextRound: { fill: "M16.6 5H19v14h-2.4zM5 5v14l10.4-7z" },
  previousKill: { d: "M11 6l-6 6 6 6M19 6l-6 6 6 6" },
  nextKill: { d: "M13 6l6 6-6 6M5 6l6 6-6 6" },
  eyes: { d: "M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z", circle: [12, 12, 3] },
  behind: { d: "M5.5 20c.6-3.8 3.2-6 6.5-6s5.9 2.2 6.5 6", circle: [12, 8, 3.6] },
  free: { d: "M12 3v18M3 12h18M12 3L9.5 5.5M12 3l2.5 2.5M12 21l-2.5-2.5M12 21l2.5-2.5M3 12l2.5-2.5M3 12l2.5 2.5M21 12l-2.5-2.5M21 12l-2.5 2.5" },
  map: { d: "M3.5 6.5l5.5-2 6 2 5.5-2v13l-5.5 2-6-2-5.5 2zM9 4.5v13M15 6.5v13" },
  names: { d: "M4 6.5h16v9H13l-4 4v-4H4z" },
  keys: { d: "M3 6.5h18v11H3zM6.5 10h.01M10 10h.01M14 10h.01M17.5 10h.01M7.5 14h9" },
  full: { d: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" },
  unfull: { d: "M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" },
  loud: { d: "M4 9.5v5h3.5L12 19V5L7.5 9.5zM15.5 9a4.5 4.5 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11" },
  muted: { d: "M4 9.5v5h3.5L12 19V5L7.5 9.5zM16 9.5l5 5M21 9.5l-5 5" },
  close: { d: "M6 6l12 12M18 6L6 18" },
  film: { d: "M3.5 5h17v14h-17zM8 5v14M16 5v14M3.5 9.5H8M3.5 14.5H8M16 9.5h4.5M16 14.5h4.5" },
  phone: { d: "M7 3h10v18H7zM11 18h2" },
  down: { d: "M12 4v11M7 10.5l5 5 5-5M5 20h14" },
  check: { d: "M5 12.5l4.5 4.5L19 7.5" },
};

export function glyph(name) {
  const { d, fill, circle } = PATHS[name];
  const make = (tag, attributes) => {
    const node = document.createElementNS(SVG, tag);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    return node;
  };
  const line = { fill: "none", stroke: "currentColor", "stroke-width": 1.8, "stroke-linecap": "square" };
  const svg = make("svg", { viewBox: "0 0 24 24", class: "glyph", "aria-hidden": "true" });
  if (fill) svg.append(make("path", { d: fill, fill: "currentColor" }));
  if (d) svg.append(make("path", { d, ...line }));
  if (circle) svg.append(make("circle", { cx: circle[0], cy: circle[1], r: circle[2], ...line }));
  return svg;
}
