//! Who could see whom: the map and smokes between two players, and how far
//! the one's crosshair was from the other.

use crate::ballistics::{basis, dot};
use crate::duels::Timeline;
use crate::geometry::{Mesh, eye};
use crate::match_facts::{MatchFacts, PlayerId, Side};
use crate::replay::Grenade;
use crate::replay::smoke::Cloud;

/// Half of what fits on a 16:9 screen, less a little for the very edge.
pub const ON_SCREEN_DEGREES: f32 = 48.0;
/// The map model is a little rough, so a hit just before the target is ignored.
const TOLERANCE: f32 = 4.0;
/// A smoke takes about this long to fill out.
const SMOKE_GROWS_TICKS: i32 = 48;
/// No smoke reaches further than this from where it went off.
const SMOKE_REACH: f32 = 260.0;

pub struct Sight<'a> {
    pub facts: &'a MatchFacts,
    pub timeline: &'a Timeline<'a>,
    pub mesh: Option<&'a Mesh>,
    smokes: Vec<(&'a Grenade, &'a Cloud)>,
}

pub fn distance(a: [f32; 3], b: [f32; 3]) -> f32 {
    (0..3)
        .map(|axis| (a[axis] - b[axis]).powi(2))
        .sum::<f32>()
        .sqrt()
}

impl<'a> Sight<'a> {
    pub fn new(facts: &'a MatchFacts, timeline: &'a Timeline<'a>, mesh: Option<&'a Mesh>) -> Self {
        let smokes = facts
            .replay
            .grenades
            .iter()
            .filter_map(|grenade| Some((grenade, grenade.cloud.as_ref()?)))
            .collect();
        Self {
            facts,
            timeline,
            mesh,
            smokes,
        }
    }

    pub fn row(&self, player: PlayerId, tick: i32) -> Option<usize> {
        self.timeline.row(player, tick)
    }

    pub fn alive(&self, player: PlayerId, tick: i32) -> bool {
        self.row(player, tick)
            .is_some_and(|row| self.facts.ticks.health(row) > 0)
    }

    pub fn side(&self, player: PlayerId, tick: i32) -> Side {
        self.row(player, tick)
            .map_or(Side::Unknown, |row| self.facts.ticks.side(row))
    }

    pub fn origin(&self, player: PlayerId, tick: i32) -> Option<[f32; 3]> {
        self.row(player, tick)
            .map(|row| self.facts.ticks.origin(row))
    }

    /// Head and chest: seeing either is enough to shoot.
    fn body(&self, row: usize) -> [[f32; 3]; 2] {
        let [x, y, z] = self.facts.ticks.origin(row);
        let duck = self.facts.ticks.duck_amount(row);
        [
            [x, y, z + 64.0 - 18.0 * duck],
            [x, y, z + 48.0 - 12.0 * duck],
        ]
    }

    /// Whether nothing solid and no smoke is between one player's eyes and the
    /// other's head or chest. Which way they look does not matter. Without a
    /// map model this falls back on what the game's radar had spotted.
    pub fn clear(&self, viewer: PlayerId, target: PlayerId, tick: i32) -> bool {
        let (Some(from), Some(to)) = (self.row(viewer, tick), self.row(target, tick)) else {
            return false;
        };
        let ticks = &self.facts.ticks;
        let Some(mesh) = self.mesh else {
            return ticks.spotted_by(to).contains(&viewer);
        };
        let eyes = eye(ticks.origin(from), ticks.duck_amount(from));
        self.body(to).into_iter().any(|point| {
            let length = distance(eyes, point);
            if length < 1.0 {
                return true;
            }
            let direction = [0, 1, 2].map(|axis| (point[axis] - eyes[axis]) / length);
            mesh.closest_hit(eyes, direction, length)
                .is_none_or(|hit| hit > length - TOLERANCE)
                && !self.smoked(eyes, direction, length, tick)
        })
    }

    fn smoked(&self, from: [f32; 3], direction: [f32; 3], length: f32, tick: i32) -> bool {
        self.smokes
            .iter()
            .filter(|(smoke, _)| {
                smoke
                    .popped
                    .is_some_and(|popped| popped + SMOKE_GROWS_TICKS <= tick && tick < smoke.ended)
            })
            .any(|(smoke, cloud)| {
                let along = (0..3)
                    .map(|axis| (smoke.position[axis] - from[axis]) * direction[axis])
                    .sum::<f32>()
                    .clamp(0.0, length);
                let at = |along: f32| [0, 1, 2].map(|axis| from[axis] + direction[axis] * along);
                if distance(at(along), smoke.position) > SMOKE_REACH {
                    return false;
                }
                // One stray cell is a wisp at the edge, not a wall of smoke.
                let steps = (length.min(2.0 * SMOKE_REACH) / 10.0) as i32;
                let start = (along - SMOKE_REACH).max(0.0);
                (0..=steps)
                    .map(|step| start + step as f32 * 10.0)
                    .filter(|along| *along <= length)
                    .filter(|along| cloud.covers(smoke.position, at(*along)))
                    .count()
                    >= 4
            })
    }

    /// Degrees between a player's crosshair and the nearer of the other's head
    /// and chest.
    pub fn off_target(&self, viewer: PlayerId, target: PlayerId, tick: i32) -> Option<f32> {
        let from = self.row(viewer, tick)?;
        let to = self.row(target, tick)?;
        let ticks = &self.facts.ticks;
        let eyes = eye(ticks.origin(from), ticks.duck_amount(from));
        let view = basis(f64::from(ticks.pitch(from)), f64::from(ticks.yaw(from)))[0];
        self.body(to)
            .into_iter()
            .map(|point| degrees_between(view, eyes, point))
            .min_by(f32::total_cmp)
    }
}

/// The angle between a direction and the way from one point to another.
pub fn degrees_between(view: [f64; 3], from: [f32; 3], to: [f32; 3]) -> f32 {
    let way = [0, 1, 2].map(|axis| f64::from(to[axis] - from[axis]));
    let length = dot(way, way).sqrt().max(1e-6);
    (dot(view, way) / length)
        .clamp(-1.0, 1.0)
        .acos()
        .to_degrees() as f32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn angles_are_measured_from_the_crosshair() {
        let ahead = basis(0.0, 0.0)[0];
        assert!(degrees_between(ahead, [0.0; 3], [500.0, 0.0, 0.0]) < 0.01);
        let beside = degrees_between(ahead, [0.0; 3], [0.0, 300.0, 0.0]);
        assert!((beside - 90.0).abs() < 0.01);
        let behind = degrees_between(ahead, [0.0; 3], [-10.0, 0.0, 0.0]);
        assert!((behind - 180.0).abs() < 0.01);
    }
}
