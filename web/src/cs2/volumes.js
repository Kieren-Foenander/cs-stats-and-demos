/** The reflection and light probes the game placed around a point. */
export function surroundings(point, { cubemaps, probes }) {
  const inside = (volumes) => {
    let best = -1;
    let [level, size] = [-Infinity, Infinity];
    volumes.forEach((volume, index) => {
      const local = intoBox(point, volume);
      if (local.some((value, axis) => value < volume.low[axis] || value > volume.high[axis])) return;
      if (volume.level < level || (volume.level === level && volume.size >= size)) return;
      [best, level, size] = [index, volume.level, volume.size];
    });
    if (best >= 0) return best;
    // Outside every box: the closest one.
    let nearest = Infinity;
    volumes.forEach((volume, index) => {
      const local = intoBox(point, volume);
      const away = Math.hypot(...local.map((value, axis) => Math.max(volume.low[axis] - value, value - volume.high[axis], 0)));
      if (away < nearest) [best, nearest] = [index, away];
    });
    return best;
  };
  return { cubemap: inside(cubemaps), probe: inside(probes) };
}

function intoBox(point, { origin, yaw }) {
  const [x, y, z] = point.map((value, axis) => value - origin[axis]);
  const [cos, sin] = [Math.cos(yaw), Math.sin(yaw)];
  return [x * cos + y * sin, -x * sin + y * cos, z];
}
