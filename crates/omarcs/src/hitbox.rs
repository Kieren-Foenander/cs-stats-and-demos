//! CS2 player hitboxes, posed from the game's own rifle stances.
//!
//! `player_poses.json` holds the 19 hitbox capsules of the default CT model in
//! player space (x forward, y left, z up, Source units), exported from CS2's
//! `idle_rifle` and `idle_crouch_rifle` clips. Demos do not contain bone
//! positions, so running, leaning and head pitch are approximations.

use std::sync::LazyLock;

use serde::Deserialize;

use crate::ballistics::{Vec3, dot};

#[derive(Clone, Debug, Deserialize)]
pub struct Capsule {
    pub group: u8,
    a: Vec3,
    b: Vec3,
    r: f64,
}

#[derive(Deserialize)]
struct Poses {
    idle_rifle: Vec<Capsule>,
    idle_crouch_rifle: Vec<Capsule>,
}

static POSES: LazyLock<Poses> = LazyLock::new(|| {
    serde_json::from_str(include_str!("player_poses.json")).expect("bundled player poses")
});

#[derive(Clone, Copy, Debug)]
pub struct Pose {
    pub origin: Vec3,
    pub yaw: f64,
    pub duck: f64,
}

#[derive(Clone, Copy, Debug)]
pub struct Closest {
    /// Distance from the ray to the hitbox surface. Negative inside.
    pub miss: f64,
    pub group: u8,
    /// Distance along the ray to that closest point.
    pub along: f64,
}

pub fn capsules(pose: Pose) -> impl Iterator<Item = Capsule> {
    let (sin, cos) = pose.yaw.to_radians().sin_cos();
    let place = move |point: Vec3| {
        [
            pose.origin[0] + point[0] * cos - point[1] * sin,
            pose.origin[1] + point[0] * sin + point[1] * cos,
            pose.origin[2] + point[2],
        ]
    };
    let mix = move |stand: Vec3, crouch: Vec3| {
        [0, 1, 2].map(|axis| stand[axis] + (crouch[axis] - stand[axis]) * pose.duck)
    };
    POSES
        .idle_rifle
        .iter()
        .zip(&POSES.idle_crouch_rifle)
        .map(move |(stand, crouch)| Capsule {
            group: stand.group,
            a: place(mix(stand.a, crouch.a)),
            b: place(mix(stand.b, crouch.b)),
            r: stand.r,
        })
}

/// The hitbox a ray passes through first, or the nearest one when it misses.
pub fn closest(origin: Vec3, direction: Vec3, pose: Pose) -> Option<Closest> {
    let mut best: Option<Closest> = None;
    for capsule in capsules(pose) {
        let (distance, along) = ray_segment(origin, direction, capsule.a, capsule.b);
        let candidate = Closest {
            miss: distance - capsule.r,
            group: capsule.group,
            along,
        };
        let better = best.is_none_or(|best| match (candidate.miss <= 0.0, best.miss <= 0.0) {
            (true, true) => candidate.along < best.along,
            (true, false) => true,
            (false, true) => false,
            (false, false) => candidate.miss < best.miss,
        });
        if better {
            best = Some(candidate);
        }
    }
    best
}

/// Closest distance between a unit ray and a segment, and where on the ray.
fn ray_segment(origin: Vec3, direction: Vec3, a: Vec3, b: Vec3) -> (f64, f64) {
    let sub = |x: Vec3, y: Vec3| [x[0] - y[0], x[1] - y[1], x[2] - y[2]];
    let segment = sub(b, a);
    let offset = sub(origin, a);
    let length_squared = dot(segment, segment);
    let mixed = dot(direction, segment);
    let along_offset = dot(direction, offset);
    let segment_offset = dot(segment, offset);
    let denominator = length_squared - mixed * mixed;
    let mut on_segment = if denominator > 1e-9 {
        ((segment_offset - mixed * along_offset) / denominator).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let mut along = mixed * on_segment - along_offset;
    if along < 0.0 {
        along = 0.0;
        on_segment = if length_squared > 1e-9 {
            (segment_offset / length_squared).clamp(0.0, 1.0)
        } else {
            0.0
        };
    }
    let gap = [0, 1, 2]
        .map(|axis| origin[axis] + direction[axis] * along - a[axis] - segment[axis] * on_segment);
    (dot(gap, gap).sqrt(), along)
}

#[cfg(test)]
mod tests {
    use super::*;

    const POSE: Pose = Pose {
        origin: [100.0, 0.0, 0.0],
        yaw: 180.0,
        duck: 0.0,
    };

    #[test]
    fn head_height_ray_hits_the_head_and_crouching_ducks_it() {
        let forward = [1.0, 0.0, 0.0];
        let hit = closest([0.0, 0.0, 65.0], forward, POSE).unwrap();
        assert!(hit.miss < 0.0);
        assert_eq!(hit.group, 1);
        let ducked = Pose { duck: 1.0, ..POSE };
        assert!(closest([0.0, 0.0, 65.0], forward, ducked).unwrap().miss > 5.0);
    }

    #[test]
    fn rays_pointing_away_never_hit() {
        let away = closest([0.0, 0.0, 65.0], [-1.0, 0.0, 0.0], POSE).unwrap();
        assert!(away.miss > 50.0);
        assert_eq!(away.along, 0.0);
    }
}
