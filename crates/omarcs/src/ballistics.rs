//! Reconstructs where a bullet actually went.
//!
//! `fire_bullets` records the direction the gun pointed (view angles plus
//! recoil) and the seed, inaccuracy and spread the server rolled. Replaying
//! that roll gives the real bullet direction for every shot, including misses.
//! On real Demos the result matches the server's own `bullet_damage` direction
//! to a median of about 0.025 degrees.

use std::f64::consts::TAU;

use crate::match_facts::BulletFact;

pub type Vec3 = [f64; 3];

/// Weapons that fire several pellets per message. Their pellet pattern is not
/// reproduced, so they have no single bullet direction.
const PELLET_WEAPONS: [i32; 4] = [25, 27, 29, 35];

const NTAB: usize = 32;

/// Source's `CUniformRandomStream`: Park-Miller with a Bays-Durham shuffle.
struct RandomStream {
    idum: i32,
    iy: i32,
    iv: [i32; NTAB],
}

impl RandomStream {
    fn new(seed: u32) -> Self {
        let seed = seed as i32;
        Self {
            idum: if seed < 0 { seed } else { -seed },
            iy: 0,
            iv: [0; NTAB],
        }
    }

    fn step(&mut self) {
        const IA: i32 = 16_807;
        const IM: i32 = i32::MAX;
        const IQ: i32 = 127_773;
        const IR: i32 = 2_836;
        let k = self.idum / IQ;
        self.idum = IA
            .wrapping_mul(self.idum.wrapping_sub(k.wrapping_mul(IQ)))
            .wrapping_sub(IR.wrapping_mul(k));
        if self.idum < 0 {
            self.idum = self.idum.wrapping_add(IM);
        }
    }

    fn next(&mut self) -> i32 {
        if self.idum <= 0 || self.iy == 0 {
            self.idum = self.idum.wrapping_neg().max(1);
            for index in (0..NTAB + 8).rev() {
                self.step();
                if index < NTAB {
                    self.iv[index] = self.idum;
                }
            }
            self.iy = self.iv[0];
        }
        self.step();
        let slot = (self.iy / (1 + (i32::MAX - 1) / NTAB as i32)) as usize % NTAB;
        self.iy = self.iv[slot];
        self.iv[slot] = self.idum;
        self.iy
    }

    fn unit(&mut self) -> f64 {
        (f64::from(self.next()) / f64::from(i32::MAX)).min(1.0 - 1.2e-7)
    }
}

/// Offset of the bullet from the aim line, as tangents to the right and up.
fn spread_offset(seed: u32, inaccuracy: f32, spread: f32) -> (f64, f64) {
    let mut random = RandomStream::new(seed.wrapping_add(1));
    let inaccuracy_radius = random.unit() * f64::from(inaccuracy);
    let inaccuracy_angle = random.unit() * TAU;
    let spread_radius = random.unit() * f64::from(spread);
    let spread_angle = random.unit() * TAU;
    (
        inaccuracy_angle.cos() * inaccuracy_radius + spread_angle.cos() * spread_radius,
        inaccuracy_angle.sin() * inaccuracy_radius + spread_angle.sin() * spread_radius,
    )
}

/// Forward, right and up for Source pitch and yaw in degrees.
pub fn basis(pitch: f64, yaw: f64) -> [Vec3; 3] {
    let (sp, cp) = pitch.to_radians().sin_cos();
    let (sy, cy) = yaw.to_radians().sin_cos();
    [
        [cp * cy, cp * sy, -sp],
        [sy, -cy, 0.0],
        [sp * cy, sp * sy, cp],
    ]
}

/// Where the gun pointed when the shot left, recoil included.
pub fn aim_direction(shot: &BulletFact) -> Vec3 {
    basis(f64::from(shot.angles[0]), f64::from(shot.angles[1]))[0]
}

/// Where the bullet went after the server's spread roll.
pub fn bullet_direction(shot: &BulletFact) -> Option<Vec3> {
    if shot
        .item_definition
        .is_none_or(|item| PELLET_WEAPONS.contains(&item))
    {
        return None;
    }
    let (x, y) = spread_offset(shot.seed?, shot.inaccuracy, shot.spread);
    let [forward, right, up] = basis(f64::from(shot.angles[0]), f64::from(shot.angles[1]));
    let direction = [0, 1, 2].map(|axis| forward[axis] + right[axis] * x + up[axis] * y);
    let length = dot(direction, direction).sqrt();
    Some(direction.map(|value| value / length))
}

pub fn dot(a: Vec3, b: Vec3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Randomly picked rifle hits from a real Demo: the server's roll, then the tangents of the
    /// direction it reported for the same bullet.
    #[test]
    fn reproduces_server_bullet_directions() {
        for (seed, inaccuracy, spread, x, y) in [
            (
                3852496080_u32,
                0.018584158_f32,
                0.0006_f32,
                0.00488,
                -0.00267,
            ),
            (
                1151341551_u32,
                0.019997545_f32,
                0.0006_f32,
                0.00773,
                -0.00286,
            ),
            (
                2160347181_u32,
                0.03042955_f32,
                0.0006_f32,
                0.00055,
                -0.00239,
            ),
            (323038626_u32, 0.008778876_f32, 0.0005_f32, 0.00001, 0.00027),
            (
                4282494102_u32,
                0.0020004455_f32,
                0.0002_f32,
                0.00043,
                -0.00134,
            ),
            (1493360866_u32, 0.14671493_f32, 0.0006_f32, 0.00128, 0.01603),
        ] {
            let (right, up) = spread_offset(seed, inaccuracy, spread);
            let error = (right - x).hypot(up - y).atan().to_degrees();
            assert!(error < 0.06, "seed {seed}: {error} degrees");
        }
    }

    #[test]
    fn pellet_weapons_have_no_single_direction() {
        let shot = BulletFact {
            item_definition: Some(35),
            seed: Some(1),
            ..BulletFact::default()
        };
        assert!(bullet_direction(&shot).is_none());
    }
}
