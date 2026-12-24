//! Movements: where each bone of a skeleton is in every frame.
//!
//! The layout follows ValveResourceFormat (MIT), see
//! web/src/cs2/LICENSE.ValveResourceFormat.

use std::f32::consts::{FRAC_1_SQRT_2, PI};

use anyhow::{Context, Result, ensure};

use super::place::{Place, Turn};
use super::skeleton::placed;
use crate::game::kv3::Kv;

/// Where a number starts, and how far it goes.
type Range = [f32; 2];

struct Track {
    at: [Range; 3],
    size: Range,
    turn: Turn,
    turns: bool,
    moves: bool,
    grows: bool,
}

pub struct Clip {
    pub skeleton: String,
    pub frames: usize,
    pub seconds: f32,
    /// Holds a difference to add to another pose.
    pub adds: bool,
    tracks: Vec<Track>,
    data: Vec<u16>,
    starts: Vec<usize>,
    /// How far the whole body has gone and turned by each frame.
    pub journey: Vec<Place>,
    /// The same movement for what the body holds.
    pub others: Vec<Clip>,
}

impl Track {
    fn read(given: &Kv) -> Option<Self> {
        let range = |name| {
            let range = given.get(name);
            let part = |name| Some(range.get(name).float()? as f32);
            Some([part("m_flRangeStart")?, part("m_flRangeLength")?])
        };
        Some(Self {
            at: [
                range("m_translationRangeX")?,
                range("m_translationRangeY")?,
                range("m_translationRangeZ")?,
            ],
            size: range("m_scaleRange")?,
            turn: given.get("m_constantRotation").floats()?,
            turns: !given.get("m_bIsRotationStatic").yes(),
            moves: !given.get("m_bIsTranslationStatic").yes(),
            grows: !given.get("m_bIsScaleStatic").yes(),
        })
    }
}

impl Clip {
    pub fn read(data: &Kv) -> Result<Self> {
        let tracks = data.get("m_trackCompressionSettings").list().iter();
        let pose = data.get("m_compressedPoseData").blob();
        let starts = data.get("m_compressedPoseOffsets").list().iter();
        let journey = data.get("m_rootMotion").get("m_transforms").list().iter();
        let journey = journey
            .map(|place| placed(place).context("a step of a clip"))
            .collect::<Result<Vec<_>>>()?;
        let others = data.get("m_secondaryAnimations").list().iter();
        let clip = Self {
            skeleton: data.get("m_skeleton").text().to_owned(),
            frames: data.get("m_nNumFrames").index().context("no frames")?,
            seconds: data.get("m_flDuration").float().context("no duration")? as f32,
            adds: data.get("m_bIsAdditive").yes(),
            tracks: tracks
                .map(|track| Track::read(track).context("a track of a clip"))
                .collect::<Result<_>>()?,
            data: pose
                .chunks_exact(2)
                .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
                .collect(),
            starts: starts
                .map(|start| start.index().context("a lost frame"))
                .collect::<Result<_>>()?,
            // A single one only says that it goes nowhere.
            journey: if journey.len() > 1 {
                journey.into_iter().map(upright).collect()
            } else {
                Vec::new()
            },
            others: others.map(Self::read).collect::<Result<_>>()?,
        };
        ensure!(clip.starts.len() >= clip.frames, "a clip lacks frames");
        Ok(clip)
    }

    /// When a frame is shown, in seconds.
    pub fn time(&self, frame: usize) -> f32 {
        if self.frames > 1 && self.seconds > 0.0 {
            frame as f32 * self.seconds / (self.frames - 1) as f32
        } else {
            frame as f32
        }
    }

    /// The pose of a frame. Bones it says nothing about stay as in `rest`.
    pub fn pose(&self, frame: usize, mut rest: Vec<Place>) -> Result<Vec<Place>> {
        let start = *self.starts.get(frame).context("a lost frame")?;
        let mut data = self.data.get(start..).context("a lost frame")?;
        let mut next = || -> Result<u16> {
            let (first, others) = data.split_first().context("a clip is cut short")?;
            data = others;
            Ok(*first)
        };
        for (track, place) in self.tracks.iter().zip(&mut rest) {
            *place = Place {
                at: track.at.map(|[start, _]| start),
                turn: track.turn,
                size: track.size[0],
            };
            if track.turns {
                place.turn = unpack_turn([next()?, next()?, next()?]);
            }
            if track.moves {
                for (part, range) in place.at.iter_mut().zip(track.at) {
                    *part = within(range, next()?);
                }
            }
            if track.grows {
                place.size = within(track.size, next()?);
            }
        }
        Ok(rest)
    }
}

fn within([start, length]: Range, value: u16) -> f32 {
    start + f32::from(value) / 65535.0 * length
}

/// Three of its parts; the largest is left out as it follows from the others.
fn unpack_turn(data: [u16; 3]) -> Turn {
    let part = |value: u16| f32::from(value) * (2.0 * FRAC_1_SQRT_2 / 32767.0) - FRAC_1_SQRT_2;
    let [x, y, z] = [
        part(data[0] & 0x7fff),
        part(data[1] & 0x7fff),
        part(data[2]),
    ];
    let largest = (1.0 - (x * x + y * y + z * z)).max(0.0).sqrt();
    match (data[0] >> 14 & 2) | data[1] >> 15 {
        0 => [largest, x, y, z],
        1 => [x, largest, y, z],
        2 => [x, y, largest, z],
        _ => [x, y, z, largest],
    }
}

/// Bodies only turn around on their feet, whatever a clip says.
fn upright(place: Place) -> Place {
    let [x, y, z, w] = place.turn;
    let around = (2.0 * (w * z + x * y)).atan2(1.0 - 2.0 * (y * y + z * z)) % (2.0 * PI);
    let (sin, cos) = (around / 2.0).sin_cos();
    Place {
        turn: [0.0, 0.0, sin, cos],
        size: 1.0,
        ..place
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn turns_put_the_largest_part_back_where_it_was() {
        let small = |value: f32| ((value + FRAC_1_SQRT_2) / (2.0 * FRAC_1_SQRT_2) * 32767.0) as u16;
        let rest = [0.1, -0.2, 0.3].map(small);
        let largest = (1.0_f32 - 0.14).sqrt();
        for (index, whole) in [
            [largest, 0.1, -0.2, 0.3],
            [0.1, largest, -0.2, 0.3],
            [0.1, -0.2, largest, 0.3],
            [0.1, -0.2, 0.3, largest],
        ]
        .into_iter()
        .enumerate()
        {
            let index = index as u16;
            let packed = [
                rest[0] | (index >> 1) << 15,
                rest[1] | (index & 1) << 15,
                rest[2],
            ];
            for (part, expected) in unpack_turn(packed).into_iter().zip(whole) {
                assert!((part - expected).abs() < 1e-3, "{index}: {part} {expected}");
            }
        }
    }
}
