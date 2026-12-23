// The player's own crosshair, from CS2's settings.
const NS = "http://www.w3.org/2000/svg";

/** `height` is the picture's height in CSS pixels. */
export function crosshair(settings, height) {
  const number = (name, otherwise) => (Number.isFinite(Number(settings[name] ?? NaN)) ? Number(settings[name]) : otherwise);
  const on = (name, otherwise = false) => (name in settings ? /^(true|1)$/.test(settings[name]) : otherwise);
  // Style 6 is set in pixels of a screen this tall, the older ones in 480ths.
  const pixels = number("cl_crosshairstyle", 4) === 6;
  const unit = pixels ? height / number("cl_crosshair_screen_height", 1080) : height / 480;
  const length = pixels ? number("cl_crosshair_length", 6) * unit : number("cl_crosshairsize", 3) * unit;
  const wide = Math.max(1, Math.round((pixels ? number("cl_crosshair_thickness", 2) : number("cl_crosshairthickness", 1)) * unit));
  const gap = pixels ? number("cl_crosshair_gap", 4) * unit : Math.max(0, number("cl_crosshairgap", 0) + 4) * unit * 0.5;
  const outline = on("cl_crosshair_drawoutline") ? Math.max(0.5, number("cl_crosshair_outlinethickness", 1)) : 0;
  const color = `rgba(${["r", "g", "b"].map((part) => number(`cl_crosshaircolor_${part}`, part === "g" ? 255 : 80)).join()},${number(pixels ? "cl_crosshaircolor_a" : "cl_crosshairalpha", 255) / 255})`;
  const [long, out] = [Math.max(1, Math.round(length)), Math.round(gap)];
  const half = wide / 2;
  const bars = [[out, -half, long, wide], [-out - long, -half, long, wide], [-half, out, wide, long]];
  if (!on("cl_crosshair_t")) bars.push([-half, -out - long, wide, long]);
  if (on("cl_crosshairdot")) bars.push([-half, -half, wide, wide]);
  const reach = Math.ceil(out + long + outline + 1);
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", `${-reach} ${-reach} ${reach * 2} ${reach * 2}`);
  svg.setAttribute("width", reach * 2);
  svg.setAttribute("height", reach * 2);
  const draw = (x, y, width, tall, fill) => {
    const bar = document.createElementNS(NS, "rect");
    for (const [name, value] of Object.entries({ x, y, width, height: tall, fill })) bar.setAttribute(name, value);
    svg.append(bar);
  };
  for (const [x, y, width, tall] of outline ? bars : []) draw(x - outline, y - outline, width + outline * 2, tall + outline * 2, "#000");
  for (const bar of bars) draw(...bar, color);
  return svg;
}

const LETTERS = "ABCDEFGHJKLMNOPQRSTUVWXYZabcdefhijkmnopqrstuvwxyz23456789";

/**
 * Settings out of the code other players' crosshairs come as in Demos, or null
 * for one that cannot be read. Dots and T shapes are not known in these yet.
 */
export function fromCode(code) {
  if (!/^CS\w{44}$/.test(code ?? "")) return null;
  let number = 0n;
  for (const letter of [...code.slice(2)].reverse()) {
    const value = LETTERS.indexOf(letter);
    if (value < 0) return null;
    number = number * 57n + BigInt(value);
  }
  const bytes = number.toString(16).padStart(64, "0").match(/../g).map((pair) => parseInt(pair, 16));
  const checksum = bytes.slice(1).reduce((sum, value) => sum + value, 0) & 255;
  if (bytes.length !== 32 || bytes[0] !== checksum || bytes[1] !== 1) return null;
  const [low, high, , red, green, blue, alpha, , , , , thickness, gap, , length] = bytes.slice(2);
  return {
    cl_crosshairstyle: 6, cl_crosshair_screen_height: high * 256 + low, cl_crosshaircolor_r: red, cl_crosshaircolor_g: green, cl_crosshaircolor_b: blue, cl_crosshaircolor_a: alpha,
    cl_crosshair_thickness: thickness & 63, cl_crosshair_drawoutline: thickness & 64 ? 1 : 0, cl_crosshair_gap: gap, cl_crosshair_length: length,
  };
}
