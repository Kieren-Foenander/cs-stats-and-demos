//! Finds where on the map the clock can be painted: a flat piece of wall or
//! floor that the camera sees, behind whoever it is about.

use serde::Serialize;

use super::rig::View;
use super::set::{Set, Vec3, add, apart, heading, length};

/// Width over height of the clock.
pub const SHAPE: f32 = 2.5;
const WIDE: f32 = 16.0 / 9.0;
/// How high it may be, in units.
const HEIGHTS: [f32; 8] = [28.0, 40.0, 56.0, 78.0, 108.0, 150.0, 210.0, 290.0];
const FAR: f32 = 3000.0;
/// How far off flat the surface may be, in units.
const ROUGH: f32 = 5.0;
/// How far around the middle of someone they hide what is behind them.
const BODY: f32 = 15.0;
/// How much of the picture's height the clock should fill.
const FILL: f32 = 0.34;

/// A picture painted on the map, in the game's own units.
#[derive(Clone, Copy, Debug, Serialize)]
pub struct Wall {
    pub at: Vec3,
    pub normal: Vec3,
    pub up: Vec3,
    /// Width, height, and how far to either side of the surface it reaches.
    pub size: Vec3,
    #[serde(skip)]
    pub score: f32,
}

fn dot(a: Vec3, b: Vec3) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn cross(a: Vec3, b: Vec3) -> Vec3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn unit(a: Vec3) -> Vec3 {
    let size = length(a).max(1e-6);
    a.map(|part| part / size)
}

/// What a camera has in its picture.
struct Frame {
    at: Vec3,
    ahead: Vec3,
    right: Vec3,
    up: Vec3,
    /// The tangent of half the picture, from bottom to top.
    half: f32,
    /// Whether it is what someone sees, gun and all.
    eyes: bool,
    /// Feet and head of everyone who may stand in the way.
    people: Vec<[Vec3; 2]>,
}

impl Frame {
    fn new(set: &Set, view: &View, tick: f32, eyes: Option<usize>) -> Self {
        let pitch = view.pitch.to_radians();
        let level = heading(view.yaw);
        let ahead = [level[0] * pitch.cos(), level[1] * pitch.cos(), -pitch.sin()];
        let right = unit(cross(ahead, [0.0, 0.0, 1.0]));
        let people = set
            .facts
            .players
            .iter()
            .enumerate()
            .filter(|(seat, fact)| Some(*seat) != eyes && set.alive(fact.steam_id, tick as i32))
            .filter_map(|(_, fact)| set.stance(fact.steam_id, tick))
            .map(|stance| [stance.origin, add(stance.eyes(), [0.0, 0.0, 8.0], 1.0)])
            .collect();
        Self {
            at: view.at,
            ahead,
            right,
            up: cross(right, ahead),
            half: (view.fov / 2.0).to_radians().tan(),
            eyes: eyes.is_some(),
            people,
        }
    }

    /// The way through a point of the picture, from -1 to 1 across and up.
    fn way(&self, across: f32, up: f32) -> Vec3 {
        let side = add(self.ahead, self.right, across * self.half * WIDE);
        unit(add(side, self.up, up * self.half))
    }

    /// Where a place is in the picture, or nothing behind the camera.
    fn spot(&self, place: Vec3) -> Option<[f32; 2]> {
        let there = add(place, self.at, -1.0);
        let deep = dot(there, self.ahead);
        (deep > 1.0).then(|| {
            [
                dot(there, self.right) / deep / self.half / WIDE,
                dot(there, self.up) / deep / self.half,
            ]
        })
    }

    /// Whether somebody stands in front of a place.
    fn covered(&self, place: Vec3) -> bool {
        let way = add(place, self.at, -1.0);
        self.people.iter().any(|[feet, head]| {
            (0..4).any(|step| {
                let part = add(*feet, add(*head, *feet, -1.0), step as f32 / 3.0);
                let there = add(part, self.at, -1.0);
                let share = dot(there, way) / dot(way, way);
                (0.02..0.98).contains(&share) && apart(part, add(self.at, way, share)) < BODY
            })
        })
    }
}

/// How many places `samples` looks at.
const SAMPLES: f32 = 27.0;

/// The places of a painted picture that say whether it can be read.
fn samples(wall: &Wall) -> impl Iterator<Item = Vec3> + '_ {
    let right = cross(wall.up, wall.normal);
    (0..9).flat_map(move |column| {
        (0..3).map(move |row| {
            let across = (column as f32 / 8.0 - 0.5) * 0.9 * wall.size[0];
            let up = (row as f32 / 2.0 - 0.5) * 0.76 * wall.size[1];
            add(add(wall.at, right, across), wall.up, up)
        })
    })
}

fn flat(set: &Set, wall: &Wall) -> bool {
    let mut rough = 0;
    samples(wall).all(|place| {
        let from = add(place, wall.normal, 12.0);
        let good = set
            .surface(from, wall.normal.map(|part| -part), 12.0 + ROUGH)
            .is_some_and(|(far, normal)| far > 12.0 - ROUGH && dot(normal, wall.normal) > 0.9);
        rough += i32::from(!good);
        rough <= 1
    })
}

/// How well it can be read from a camera: 0 not at all, 1 as well as could be.
/// Also 0 as soon as it is clear that it will not be as much as `least`.
fn legible(set: &Set, frame: &Frame, wall: &Wall, least: f32) -> f32 {
    let half = wall.up.map(|part| part * wall.size[1] / 2.0);
    let (Some(top), Some(bottom)) = (
        frame.spot(add(wall.at, half, 1.0)),
        frame.spot(add(wall.at, half, -1.0)),
    ) else {
        return 0.0;
    };
    let high = (top[1] - bottom[1]).abs() / 2.0;
    let facing = -dot(unit(add(wall.at, frame.at, -1.0)), wall.normal);
    if facing < 0.25 {
        return 0.0;
    }
    let most = (high / FILL).min(FILL / high.max(0.01)).min(1.0) * facing.sqrt();
    let mut lost = 0.0_f32;
    let mut hidden = 0.0_f32;
    let enough = |lost: f32| (1.0 - lost / SAMPLES).powi(3) * most >= least;
    if !enough(lost) {
        return 0.0;
    }
    // What is outside the picture costs nothing to find out, walls in the way
    // a lot.
    let mut inside = [([0.0; 3], [0.0; 2]); SAMPLES as usize];
    let mut count = 0;
    for place in samples(wall) {
        match frame.spot(place) {
            Some([x, y]) if x.abs() <= 0.95 && y.abs() <= 0.93 => {
                inside[count] = (place, [x, y]);
                count += 1;
            }
            _ => lost += 1.0,
        }
    }
    if !enough(lost) {
        return 0.0;
    }
    for (place, [x, y]) in &inside[..count] {
        if !set.sees(frame.at, add(*place, wall.normal, 3.0)) {
            lost += 1.0;
            if !enough(lost) {
                return 0.0;
            }
            continue;
        }
        // The gun in someone's hands, or the kills in the corner.
        let taken = if frame.eyes {
            *x > 0.05 && *y < -0.15
        } else {
            *x > 0.55 && *y > 0.7
        };
        if taken || frame.covered(*place) {
            hidden += 1.0;
        }
    }
    let shown = 1.0 - lost / SAMPLES;
    let hidden = hidden / SAMPLES;
    // Somebody in front of a digit is what makes it part of the place; in
    // front of all of them it is no clock.
    let clear = 1.0 - (hidden - 0.2).max(0.0) * 1.6;
    shown.powi(3) * clear.max(0.0) * most
}

/// The best place for the clock over a whole shot, by its camera places.
pub fn find(set: &Set, views: &[View], ticks: &[f32], eyes: Option<usize>) -> Option<Wall> {
    if views.is_empty() {
        return None;
    }
    let last = views.len().min(ticks.len()) - 1;
    let frames = [0.1, 0.3, 0.5, 0.7, 0.9].map(|share| {
        let place = (share * last as f32) as usize;
        Frame::new(set, &views[place], ticks[place], eyes)
    });
    let mut best: Option<Wall> = None;
    for frame in [&frames[2], &frames[0], &frames[4]] {
        for column in -7..=7 {
            for row in -4..=4 {
                let way = frame.way(column as f32 / 9.0, row as f32 / 6.0);
                let Some((far, normal)) = set.surface(frame.at, way, FAR) else {
                    continue;
                };
                let floor = normal[2] > 0.92;
                if !floor && normal[2].abs() > 0.3 {
                    continue;
                }
                let up = if floor {
                    let [x, y, _] = frame.ahead;
                    unit(cross(normal, cross([x, y, 0.0], normal)))
                } else {
                    unit(cross(normal, cross([0.0, 0.0, 1.0], normal)))
                };
                let at = add(frame.at, way, far);
                for high in HEIGHTS {
                    // Neither a speck nor bigger than the picture.
                    let fills = high / far / frame.half / 2.0;
                    if !(0.1..0.9).contains(&fills) {
                        continue;
                    }
                    let mut wall = Wall {
                        at,
                        normal,
                        up,
                        size: [high * SHAPE, high, 2.0 * ROUGH + 2.0],
                        score: 0.0,
                    };
                    // Most are ruled out by a single look.
                    let least = best.map_or(0.2, |best| best.score - 0.05).max(1e-6);
                    let once = legible(set, &frames[2], &wall, least);
                    let share = if floor { 0.7 } else { 1.0 } / frames.len() as f32;
                    let beaten = best.map_or(0.0, |best| best.score);
                    // Even if all the others show it perfectly.
                    let others = (frames.len() - 1) as f32;
                    if once < least || (once + others) * share < beaten || !flat(set, &wall) {
                        continue;
                    }
                    let mut sum = once;
                    let mut left = others;
                    for frame in [0, 1, 3, 4].map(|index| &frames[index]) {
                        left -= 1.0;
                        sum += legible(set, frame, &wall, beaten / share - sum - left);
                        if (sum + left) * share < beaten {
                            break;
                        }
                    }
                    wall.score = (sum + left) * share;
                    if left == 0.0 && best.is_none_or(|best| wall.score > best.score) {
                        best = Some(wall);
                    }
                }
            }
        }
    }
    best.filter(|wall| wall.score > 0.22)
}
