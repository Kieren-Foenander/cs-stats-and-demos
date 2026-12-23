// Player hitboxes and the maths shared by the board and the 3D viewer.
import poses from "../../crates/omarcs/src/player_poses.json";

export const GROUPS = { 0: "body", 1: "head", 2: "chest", 3: "stomach", 4: "left arm", 5: "right arm", 6: "left leg", 7: "right leg", 8: "neck" };

export const VERDICTS = {
  hit: { color: "#7fd15f", label: "Hit", detail: "aim was on" },
  luckyHit: { color: "#3fc4b4", label: "Lucky hit", detail: "aim was off, spread saved it" },
  spreadMiss: { color: "#f0b23e", label: "Unlucky miss", detail: "aim was on, spread pulled it off" },
  aimMiss: { color: "#ee6a58", label: "Miss", detail: "aim was off" },
  blocked: { color: "#8c939b", label: "Blocked", detail: "aim was on, but something was in the way" },
};

const mix = (a, b, t) => a.map((value, axis) => value + (b[axis] - value) * t);
export const add = (a, b, scale = 1) => a.map((value, axis) => value + b[axis] * scale);
export const sub = (a, b) => a.map((value, axis) => value - b[axis]);
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Hitbox capsules in Source world space, same pose as the Rust tracer. */
export function capsules(origin, yaw, duck) {
  const [sin, cos] = [Math.sin((yaw * Math.PI) / 180), Math.cos((yaw * Math.PI) / 180)];
  const place = ([x, y, z]) => [origin[0] + x * cos - y * sin, origin[1] + x * sin + y * cos, origin[2] + z];
  return poses.idle_rifle.map((stand, index) => {
    const crouch = poses.idle_crouch_rifle[index];
    return {
      group: stand.group,
      radius: stand.r,
      a: place(mix(stand.a, crouch.a, duck)),
      b: place(mix(stand.b, crouch.b, duck)),
    };
  });
}

/** Turns world points into units right of and above the target's feet. */
export function facing(shot) {
  const flat = sub(shot.targetOrigin, shot.origin);
  const length = Math.hypot(flat[0], flat[1]) || 1;
  const forward = [flat[0] / length, flat[1] / length, 0];
  const right = [forward[1], -forward[0], 0];
  const project = (point) => {
    const gap = sub(point, shot.targetOrigin);
    return [dot(gap, right), gap[2]];
  };
  const through = (direction) => {
    const along = length / (dot(direction, forward) || 1e-6);
    return project(add(shot.origin, direction, along));
  };
  return { project, through };
}
