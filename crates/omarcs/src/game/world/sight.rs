//! Which groups can be seen from where, taken from the visibility CS2 works out
//! for every map.
//!
//! The layout follows ValveResourceFormat (MIT), see
//! web/src/cs2/LICENSE.ValveResourceFormat.

use std::collections::HashSet;

use anyhow::{Context, Result};
use serde::Serialize;

use super::super::bytes::slice;
use super::super::files::Files;
use super::build::Group;
use super::light::Lighting;

const INCH: f64 = 0.0254;
/// How far around a triangle to look for air it can be seen from: the size of
/// the game's own cells.
const REACH: f64 = 8.0;
/// Triangles are looked up by the blocks they touch, so that neighbours share
/// an answer.
const BLOCK: f64 = 16.0;
/// Light volumes larger than this cover everything instead of a place on the
/// map, in inches.
const PLACE: f32 = 4000.0;

#[derive(Serialize)]
pub struct Sight {
    low: [f32; 3],
    size: f32,
    nodes: usize,
    regions: usize,
    masks: usize,
    clusters: usize,
}

/// The tree of space, and which cluster of air each part of it is in.
pub struct Visibility {
    clusters: usize,
    row: usize,
    low: [f32; 3],
    high: [f32; 3],
    nodes: Vec<u32>,
    regions: Vec<u32>,
    masks: Vec<u32>,
    rows: Vec<u8>,
}

type Block = [i32; 6];

impl Visibility {
    pub fn read(files: &Files, map: &str) -> Result<Option<Self>> {
        let Some(file) = files.find(&format!("maps/{map}/world_visibility.vvis"))? else {
            return Ok(None);
        };
        let data = file.values(b"DATA")?;
        let clusters = data.get("m_nBaseClusterCount").index().unwrap_or(0);
        // Some maps come without any, or with a single cluster that sees itself.
        let Some(lists) = file.named(b"VXVS") else {
            return Ok(None);
        };
        if clusters < 2 || !data.has("m_NodeBlock") {
            return Ok(None);
        }
        let list = |name: &str, size: usize| {
            let number = |part| data.get(name).get(part).index().context("a lost list");
            slice(
                lists,
                number("m_nOffset")?,
                number("m_nElementCount")? * size,
            )
        };
        let pairs = |name: &str| -> Result<Vec<u32>> {
            let words = list(name, 8)?.chunks_exact(4);
            Ok(words
                .map(|word| u32::from_le_bytes([word[0], word[1], word[2], word[3]]))
                .collect())
        };
        Ok(Some(Self {
            clusters,
            row: data.get("m_nPVSBytesPerCluster").index().unwrap_or(0),
            low: data.get("m_vMinBounds").floats().unwrap_or_default(),
            high: data.get("m_vMaxBounds").floats().unwrap_or_default(),
            nodes: pairs("m_NodeBlock")?,
            regions: pairs("m_RegionBlock")?,
            masks: pairs("m_MasksBlock")?,
            rows: list("m_nVisBlocks", 1)?.to_vec(),
        }))
    }

    pub fn describe(&self) -> Sight {
        Sight {
            low: self.low,
            size: self.high[0] - self.low[0],
            nodes: self.nodes.len(),
            regions: self.regions.len(),
            masks: self.masks.len(),
            clusters: self.clusters,
        }
    }

    pub fn into_lists(self) -> [Vec<u8>; 3] {
        [self.nodes, self.regions, self.masks]
            .map(|list| list.into_iter().flat_map(u32::to_le_bytes).collect())
    }

    /// For every cluster of air, one bit for each group that is seen from it.
    pub fn groups(
        &self,
        groups: &[Group],
        lighting: &Lighting,
        position: &[f32],
        corners: &[u32],
    ) -> Vec<u8> {
        let width = groups.len().div_ceil(8);
        let words = self.clusters.div_ceil(32);
        let visible = (0..self.clusters)
            .map(|cluster| {
                let row = self.rows.get(cluster * self.row..).unwrap_or_default();
                let row = &row[..row.len().min(words * 4)];
                let words = row.chunks_exact(4);
                words
                    .map(|word| u32::from_le_bytes([word[0], word[1], word[2], word[3]]))
                    .collect::<Vec<_>>()
            })
            .collect::<Vec<_>>();
        let mut seen = vec![0; self.clusters * width];
        for (index, group) in groups.iter().enumerate() {
            let mut touched = vec![0_u32; words];
            let mut known = HashSet::<Block>::new();
            for corners in corners[group.start..group.start + group.count].chunks_exact(3) {
                let block = std::array::from_fn(|place| {
                    let values = corners.iter().map(|corner| {
                        // The game's x, y and z are the website's z, x and y.
                        f64::from(position[*corner as usize * 3 + (place % 3 + 2) % 3]) / INCH
                    });
                    if place < 3 {
                        ((values.fold(f64::INFINITY, f64::min) - REACH) / BLOCK).floor() as i32
                    } else {
                        ((values.fold(f64::NEG_INFINITY, f64::max) + REACH) / BLOCK).ceil() as i32
                    }
                });
                if known.insert(block) {
                    let [a, b, c, d, e, f] = block.map(|value| f64::from(value) * BLOCK);
                    let size = f64::from(self.high[0] - self.low[0]);
                    let from = self.low.map(f64::from);
                    self.touch(0, from, size, [a, b, c], [d, e, f], &mut touched);
                }
            }
            let always = touched.iter().all(|word| *word == 0) || is_scenery(group, lighting);
            let used = touched.iter().enumerate();
            let used = used.filter(|(_, word)| **word != 0).collect::<Vec<_>>();
            for (cluster, row) in visible.iter().enumerate() {
                let sees = |(word, bits): &(usize, &u32)| {
                    row.get(*word).is_some_and(|row| row & *bits != 0)
                };
                if always || used.iter().any(sees) {
                    seen[cluster * width + index / 8] |= 1 << (index % 8);
                }
            }
        }
        seen
    }

    /// Marks the clusters of air that reach into a box.
    fn touch(
        &self,
        node: usize,
        at: [f64; 3],
        size: f64,
        from: [f64; 3],
        to: [f64; 3],
        touched: &mut [u32],
    ) {
        let Some(&[first, second]) = self.nodes.get(node * 2..node * 2 + 2) else {
            return;
        };
        let next = (first >> 1) as usize;
        let reaches = |at: [f64; 3], size: f64| {
            (0..3).all(|axis| at[axis] < to[axis] && from[axis] < at[axis] + size)
        };
        if first & 1 == 0 {
            let half = size / 2.0;
            for part in 0..8 {
                let at = std::array::from_fn(|axis| {
                    at[axis] + if part >> axis & 1 == 1 { half } else { 0.0 }
                });
                if reaches(at, half) {
                    self.touch(next + part, at, half, from, to, touched);
                }
            }
            return;
        }
        let count = (second & 255) as usize;
        if count == 0 {
            return;
        }
        // A leaf has 4×4×4 cells, in two halves of 32 bits.
        let mut cells = [0_u32; 2];
        let cell = size / 4.0;
        for bit in 0..64_usize {
            let place = [bit & 3, bit >> 2 & 3, bit >> 4];
            let at = std::array::from_fn(|axis| at[axis] + place[axis] as f64 * cell);
            if reaches(at, cell) {
                cells[bit / 32] |= 1 << (bit % 32);
            }
        }
        for region in next..next + count {
            let Some(&[cluster, mask]) = self.regions.get(region * 2..region * 2 + 2) else {
                continue;
            };
            let mask = (mask >> 8) as usize * 2;
            let Some(mask) = self.masks.get(mask..mask + 2) else {
                continue;
            };
            if mask[0] & cells[0] | mask[1] & cells[1] == 0 {
                continue;
            }
            let cluster = (cluster & 0x7fff) as usize;
            if let Some(word) = touched.get_mut(cluster / 32) {
                *word |= 1 << (cluster % 32);
            }
        }
    }
}

/// Buildings around the map show above its walls, though by the game's data
/// nothing sees them. No light volume was placed that far out.
fn is_scenery(group: &Group, lighting: &Lighting) -> bool {
    let middle = |axis: usize| (group.low[axis] + group.high[axis]) / 2.0 / INCH;
    let point = [middle(2), middle(0), 0.0];
    let volumes = lighting.probes.iter().map(|probe| &probe.volume);
    let mut places = volumes
        .filter(|volume| (0..2).all(|axis| volume.high[axis] - volume.low[axis] < PLACE))
        .peekable();
    places.peek().is_some()
        && !places.any(|volume| {
            let local = volume.local(point);
            (0..2).all(|axis| {
                local[axis] >= f64::from(volume.low[axis])
                    && local[axis] <= f64::from(volume.high[axis])
            })
        })
}
