//! The place and the people a movie is shot with.

use std::path::Path;

use anyhow::{Context, Result, anyhow};

use super::script::HERO;
use crate::duels::Timeline;
use crate::geometry::Mesh;
use crate::match_facts::{MatchFacts, PlayerId};
use crate::replay::GrenadeKind;

pub type Vec3 = [f32; 3];

/// Game units, which are inches, in a metre.
pub const METRE: f32 = 39.37;
pub const RATE: f32 = 64.0;
/// How far a smoke reaches, a little less than it does in the open.
const CLOUD: f32 = 135.0;

pub fn add(a: Vec3, b: Vec3, share: f32) -> Vec3 {
    [0, 1, 2].map(|axis| a[axis] + b[axis] * share)
}

pub fn between(a: Vec3, b: Vec3, share: f32) -> Vec3 {
    [0, 1, 2].map(|axis| a[axis] + (b[axis] - a[axis]) * share)
}

pub fn length(a: Vec3) -> f32 {
    a.iter().map(|value| value * value).sum::<f32>().sqrt()
}

pub fn apart(a: Vec3, b: Vec3) -> f32 {
    length(add(b, a, -1.0))
}

/// The pitch and yaw to look along `way`, as the game counts them.
pub fn angles(way: Vec3) -> [f32; 2] {
    let flat = way[0].hypot(way[1]);
    [
        (-way[2]).atan2(flat).to_degrees(),
        way[1].atan2(way[0]).to_degrees(),
    ]
}

/// Along the ground, `yaw` degrees round.
pub fn heading(yaw: f32) -> Vec3 {
    let (sin, cos) = yaw.to_radians().sin_cos();
    [cos, sin, 0.0]
}

/// The shortest way round from one angle to another.
pub fn turn(from: f32, to: f32) -> f32 {
    (to - from + 540.0).rem_euclid(360.0) - 180.0
}

#[derive(Clone, Copy, Debug)]
pub struct Stance {
    pub origin: Vec3,
    pub pitch: f32,
    pub yaw: f32,
    pub duck: f32,
}

impl Stance {
    pub fn eyes(&self) -> Vec3 {
        add(self.origin, [0.0, 0.0, 64.0 - 18.0 * self.duck], 1.0)
    }

    pub fn chest(&self) -> Vec3 {
        add(self.origin, [0.0, 0.0, 48.0 - 14.0 * self.duck], 1.0)
    }
}

pub struct Set<'a> {
    pub facts: &'a MatchFacts,
    pub hero: PlayerId,
    mesh: Option<&'a Mesh>,
    timeline: Timeline<'a>,
}

impl<'a> Set<'a> {
    pub fn new(facts: &'a MatchFacts, hero: PlayerId, mesh: Option<&'a Mesh>) -> Self {
        Self {
            facts,
            hero,
            mesh,
            timeline: Timeline::new(&facts.ticks),
        }
    }

    pub fn player(&self, who: &str) -> Result<PlayerId> {
        if who == HERO {
            return Ok(self.hero);
        }
        self.facts
            .players
            .iter()
            .find(|player| player.name == who || player.steam_id.0.to_string() == who)
            .map(|player| player.steam_id)
            .with_context(|| {
                let names = self.facts.players.iter().map(|player| player.name.as_str());
                format!(
                    "nobody called {who:?} played; there are {}",
                    names.collect::<Vec<_>>().join(", ")
                )
            })
    }

    pub fn seat(&self, player: PlayerId) -> Result<usize> {
        self.facts
            .players
            .iter()
            .position(|fact| fact.steam_id == player)
            .ok_or_else(|| anyhow!("player {} is not in the match", player.0))
    }

    pub fn name(&self, player: Option<PlayerId>) -> &str {
        self.facts
            .players
            .iter()
            .find(|fact| Some(fact.steam_id) == player)
            .map_or("someone", |fact| &fact.name)
    }

    /// How someone stands at a tick; the dead stay where they last were.
    pub fn stance(&self, player: PlayerId, tick: f32) -> Option<Stance> {
        let floor = tick.floor() as i32;
        let row = (0..64 * 8).find_map(|back| {
            self.timeline
                .row(player, floor - back)
                .filter(|row| self.facts.ticks.health(*row) > 0)
                .map(|row| (row, back))
        });
        let (from, back) = row?;
        let ticks = &self.facts.ticks;
        let to = self
            .timeline
            .row(player, floor + 1)
            .filter(|row| back == 0 && ticks.health(*row) > 0)
            .unwrap_or(from);
        let share = tick - tick.floor();
        Some(Stance {
            origin: between(ticks.origin(from), ticks.origin(to), share),
            pitch: ticks.pitch(from) + (ticks.pitch(to) - ticks.pitch(from)) * share,
            yaw: ticks.yaw(from) + turn(ticks.yaw(from), ticks.yaw(to)) * share,
            duck: ticks.duck_amount(from)
                + (ticks.duck_amount(to) - ticks.duck_amount(from)) * share,
        })
    }

    pub fn alive(&self, player: PlayerId, tick: i32) -> bool {
        self.timeline
            .row(player, tick)
            .is_some_and(|row| self.facts.ticks.health(row) > 0)
    }

    pub fn health(&self, player: PlayerId, tick: i32) -> Option<i32> {
        let row = self.timeline.row(player, tick)?;
        Some(self.facts.ticks.health(row))
    }

    /// How far it is free from one point towards another, 1 being all the way.
    pub fn free(&self, from: Vec3, to: Vec3) -> f32 {
        self.mesh
            .and_then(|mesh| mesh.closest_hit(from, add(to, from, -1.0), 1.0))
            .unwrap_or(1.0)
    }

    /// The first surface in a direction, how far it is and which way it faces.
    pub fn surface(&self, from: Vec3, way: Vec3, most: f32) -> Option<(f32, Vec3)> {
        self.mesh?.closest_surface(from, way, most)
    }

    /// Whether nothing is between two points.
    pub fn open(&self, from: Vec3, to: Vec3) -> bool {
        self.mesh
            .is_none_or(|mesh| !mesh.blocked(from, add(to, from, -1.0), 1.0))
    }

    pub fn sees(&self, from: Vec3, to: Vec3) -> bool {
        self.mesh
            .is_none_or(|mesh| !mesh.blocked(from, add(to, from, -1.0), 0.98))
    }

    /// Who lies dead in the round of a tick: since when, and where.
    pub fn fallen(&self, tick: f32) -> Vec<(f32, Vec3)> {
        let rounds = self.facts.rounds.iter();
        let Some(round) = rounds.rev().find(|round| round.start_tick as f32 <= tick) else {
            return Vec::new();
        };
        self.facts
            .kills
            .iter()
            .filter(|kill| (round.start_tick..=round.official_end_tick).contains(&kill.tick))
            .filter_map(|kill| {
                let at = self.stance(kill.victim?, kill.tick as f32)?.origin;
                Some((kill.tick as f32, add(at, [0.0, 0.0, 12.0], 1.0)))
            })
            .collect()
    }

    /// Whether a smoke is in the way at a tick, or around the first point.
    pub fn smoked(&self, from: Vec3, to: Vec3, tick: f32) -> bool {
        self.facts
            .replay
            .grenades
            .iter()
            .filter(|grenade| grenade.kind == GrenadeKind::Smoke)
            .filter(|grenade| {
                grenade
                    .popped
                    .is_some_and(|popped| (popped as f32..grenade.ended as f32).contains(&tick))
            })
            .any(|grenade| {
                let middle = add(grenade.position, [0.0, 0.0, 50.0], 1.0);
                let way = add(to, from, -1.0);
                let there = add(middle, from, -1.0);
                let dot = |a: Vec3, b: Vec3| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
                let share = (dot(there, way) / dot(way, way).max(1.0)).clamp(0.0, 1.0);
                apart(middle, between(from, to, share)) < CLOUD
            })
    }

    /// The distance to the nearest wall in a handful of directions, up to `most`.
    pub fn room(&self, at: Vec3, most: f32) -> f32 {
        const WAYS: [Vec3; 10] = [
            [1.0, 0.0, 0.0],
            [-1.0, 0.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.0, -1.0, 0.0],
            [0.0, 0.0, 1.0],
            [0.0, 0.0, -1.0],
            [0.7, 0.7, 0.0],
            [-0.7, 0.7, 0.0],
            [0.7, -0.7, 0.0],
            [-0.7, -0.7, 0.0],
        ];
        WAYS.iter()
            .map(|way| self.free(at, add(at, *way, most)) * most)
            .fold(most, f32::min)
    }
}

/// Where a movie's files are. An id never leads out of the folder.
pub fn safe_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 80
        && Path::new(id).file_name().is_some_and(|name| name == id)
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
}
