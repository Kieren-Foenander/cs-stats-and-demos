// The target board: one player's bullets on the enemy, as the shooter saw them.
import { VERDICTS, capsules, facing } from "./body.js";

const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

export function drawBoard(canvas, shots, selected, fired = shots.length) {
  const ratio = devicePixelRatio || 1;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  canvas.width = width * ratio;
  canvas.height = height * ratio;
  const context = canvas.getContext("2d");
  context.scale(ratio, ratio);
  if (!shots.length) return [];
  // The numbers grow with the page, which grows with the screen.
  const unit = parseFloat(getComputedStyle(document.documentElement).fontSize) / 16;
  const pose = selected ?? shots.find((shot) => shot.hit?.kill) ?? shots[0];
  const points = shots.map((shot, index) => {
    const view = facing(shot);
    return { shot, number: index + 1, bullet: view.through(shot.bullet), aim: view.through(shot.aim) };
  });

  // Always show the whole body; grow to include near misses; wild ones sit hollow on the edge.
  const reach = Math.min(58, Math.max(38, ...points.map(({ bullet }) => Math.max(Math.abs(bullet[0]) + 6, bullet[1] - 34, 40 - bullet[1]))));
  const scale = Math.min(width / 2, height / 2) / reach;
  const toScreen = ([x, y]) => [width / 2 + x * scale, height / 2 - (y - 36) * scale];
  const pin = ([x, y]) => {
    const inset = 14 * unit;
    const px = Math.min(width - inset, Math.max(inset, x));
    const py = Math.min(height - inset, Math.max(inset, y));
    return { at: [px, py], pinned: px !== x || py !== y };
  };

  const view = facing(pose);
  context.lineCap = "round";
  const body = capsules(pose.targetOrigin, pose.targetYaw, pose.targetDuck);
  for (const [color, grow] of [["#4d6066", 1.2], ["#2b3c41", 0]]) {
    for (const part of body) {
      const [a, b] = [toScreen(view.project(part.a)), toScreen(view.project(part.b))];
      context.strokeStyle = grow ? color : part.group === 1 ? "#3f5359" : color;
      context.lineWidth = (part.radius * 2 + grow) * scale;
      context.beginPath();
      context.moveTo(...a);
      context.lineTo(a[0] === b[0] && a[1] === b[1] ? b[0] + 0.01 : b[0], b[1]);
      context.stroke();
    }
  }

  const targets = [];
  for (const { shot, number, bullet, aim } of points.slice(0, fired).sort((a, b) => (a.shot === selected) - (b.shot === selected))) {
    const { at, pinned } = pin(toScreen(bullet));
    const active = shot === selected;
    const color = VERDICTS[shot.verdict].color;
    context.globalAlpha = selected && !active ? 0.4 : 1;
    if (active) {
      const from = pin(toScreen(aim)).at;
      context.strokeStyle = css("--ink");
      context.lineWidth = 1.5;
      context.beginPath();
      context.moveTo(from[0] - 6, from[1]);
      context.lineTo(from[0] + 6, from[1]);
      context.moveTo(from[0], from[1] - 6);
      context.lineTo(from[0], from[1] + 6);
      context.moveTo(...from);
      context.lineTo(...at);
      context.stroke();
    }
    const radius = (active ? 12 : 9.5) * unit;
    context.beginPath();
    context.arc(...at, radius, 0, Math.PI * 2);
    context.fillStyle = pinned ? css("--ground") : color;
    context.fill();
    context.strokeStyle = pinned ? color : css("--ground");
    context.lineWidth = 1.5;
    context.stroke();
    context.fillStyle = pinned ? color : css("--ground");
    context.font = `750 ${(active ? 14 : 12) * unit}px ${css("--sans")}`;
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillText(String(number), at[0], at[1] + 0.5);
    context.globalAlpha = 1;
    targets.push({ shot, at });
  }
  return targets;
}
