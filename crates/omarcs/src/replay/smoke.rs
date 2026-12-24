//! The shape of a smoke. The demo carries a grid of 32 cells a side around the
//! point where the grenade went off, with the walls the game found in it. The
//! cloud itself is not sent: it spreads from the centre through the free cells.

use std::cmp::Reverse;
use std::collections::BinaryHeap;

use serde::{Serialize, Serializer};

const SIDE: i32 = 32;
const CELLS: usize = (SIDE * SIDE * SIDE) as usize;
/// Cells a smoke has filled once grown, about half a ball of 144 units on flat ground.
const VOLUME: usize = 800;
/// No smoke gets further than this from its centre, in cells of 20 units.
const REACH: f32 = 11.0;

/// Which cells a smoke fills, one bit each, x first, then y, then z. After
/// those, in the same order, the walls it touches.
#[derive(Clone, Debug, PartialEq)]
pub struct Cloud(Vec<u8>);

impl Serialize for Cloud {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        base64(&self.0).serialize(serializer)
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Cell {
    /// Never sent, so the smoke never came near.
    Unknown,
    Free,
    Solid,
}

fn cell_index([x, y, z]: [i32; 3]) -> usize {
    (x + y * SIDE + z * SIDE * SIDE) as usize
}

/// Every third bit of a number, starting at `axis`: undoes the game's ordering.
fn unwoven(value: u32, axis: u32) -> i32 {
    (0..3)
        .map(|bit| (value >> (3 * bit + axis) & 1) << bit)
        .sum::<u32>() as i32
}

/// Reads the grid from the frames the game sends as the smoke grows.
fn read(frames: &[u8]) -> Option<Vec<Cell>> {
    let mut grid = vec![Cell::Unknown; CELLS];
    let mut rest = frames;
    while rest.len() >= 4 {
        let size = usize::from(u16::from_le_bytes([rest[2], rest[3]]));
        let frame = rest.get(4..4 + size)?;
        rest = &rest[4 + size..];
        let (flags, mut body) = (*frame.get(1)?, &frame[2..]);
        if flags & 1 != 0 {
            // The puffs it starts with, eight bytes each.
            let count = usize::from(*body.first()?);
            body = body.get(1 + count * 8..)?;
        }
        if flags & 2 != 0 {
            let count = usize::from(u16::from_le_bytes([*body.first()?, *body.get(1)?]));
            for block in body.get(2..2 + count * 10)?.chunks_exact(10) {
                let number = u32::from(u16::from_le_bytes([block[0], block[1]]));
                let corner = [0, 1, 2].map(|axis| unwoven(number, axis) * 4);
                for bit in 0..64 {
                    let solid = block[2 + bit as usize / 8] >> (bit % 8) & 1 == 1;
                    let at = [0, 1, 2].map(|axis| corner[axis as usize] + unwoven(bit, axis));
                    if at.iter().all(|value| *value < SIDE) {
                        grid[cell_index(at)] = if solid { Cell::Solid } else { Cell::Free };
                    }
                }
            }
        }
    }
    Some(grid)
}

impl Cloud {
    pub fn new(frames: &[u8]) -> Option<Self> {
        let grid = read(frames)?;
        // The centre is a corner between cells, on the floor more often than not.
        let start = [16, 17, 15, 18]
            .into_iter()
            .flat_map(|z| [[16, 16, z], [15, 16, z], [16, 15, z], [15, 15, z]])
            .find(|at| grid[cell_index(*at)] == Cell::Free)?;
        let mut filled = vec![0; CELLS / 8];
        let mut settled = vec![false; CELLS];
        // Distances are whole hundredths, since floats cannot be ordered.
        let mut frontier = BinaryHeap::from([(Reverse(0_u32), start)]);
        let mut volume = 0;
        while let Some((Reverse(distance), at)) = frontier.pop() {
            let index = cell_index(at);
            if std::mem::replace(&mut settled[index], true) {
                continue;
            }
            filled[index / 8] |= 1 << (index % 8);
            volume += 1;
            if volume == VOLUME {
                break;
            }
            for step in 0..27 {
                let step = [step % 3 - 1, step / 3 % 3 - 1, step / 9 - 1];
                let next = [0, 1, 2].map(|axis| at[axis] + step[axis]);
                if step == [0; 3] || next.iter().any(|value| !(0..SIDE).contains(value)) {
                    continue;
                }
                // A diagonal step may not squeeze between two walls.
                let open = [0, 1, 2].iter().all(|&axis| {
                    let mut beside = at;
                    beside[axis] = next[axis];
                    grid[cell_index(beside)] == Cell::Free
                });
                if !open || grid[cell_index(next)] != Cell::Free || settled[cell_index(next)] {
                    continue;
                }
                let length = (step.iter().map(|value| value * value).sum::<i32>() as f32).sqrt();
                let distance = distance + (length * 100.0) as u32;
                if distance as f32 <= REACH * 100.0 {
                    frontier.push((Reverse(distance), next));
                }
            }
        }
        let mut walls = vec![0; CELLS / 8];
        for index in (0..CELLS).filter(|index| filled[index / 8] >> (index % 8) & 1 == 1) {
            let side = SIDE as usize;
            let at = [index % side, index / side % side, index / side / side];
            for step in 0..27 {
                let beside = [step % 3, step / 3 % 3, step / 9];
                let next = [0, 1, 2].map(|axis| at[axis] as i32 + beside[axis] - 1);
                if next.iter().all(|value| (0..SIDE).contains(value))
                    && grid[cell_index(next)] == Cell::Solid
                {
                    walls[cell_index(next) / 8] |= 1 << (cell_index(next) % 8);
                }
            }
        }
        filled.extend(walls);
        Some(Self(filled))
    }

    /// The cloud that was written as this text.
    #[allow(dead_code)]
    pub fn from_text(text: &str) -> Option<Self> {
        let cells = from_base64(text)?;
        (cells.len() == CELLS / 4).then_some(Self(cells))
    }

    /// Whether the smoke covers a point, given where the grenade went off.
    pub fn covers(&self, center: [f32; 3], point: [f32; 3]) -> bool {
        let at = [0, 1, 2].map(|axis| ((point[axis] - center[axis]) / 20.0 + 16.0).floor() as i32);
        at.iter().all(|value| (0..SIDE).contains(value)) && {
            let index = cell_index(at);
            self.0[index / 8] >> (index % 8) & 1 == 1
        }
    }
}

const DIGITS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

fn base64(bytes: &[u8]) -> String {
    let mut text = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let value = (0..3).fold(0, |value, index| {
            value << 8 | u32::from(*chunk.get(index).unwrap_or(&0))
        });
        for index in 0..4 {
            let digit = DIGITS[(value >> (18 - 6 * index) & 63) as usize];
            text.push(if index <= chunk.len() {
                char::from(digit)
            } else {
                '='
            });
        }
    }
    text
}

#[allow(dead_code)]
fn from_base64(text: &str) -> Option<Vec<u8>> {
    let mut values = [None; 256];
    for (value, digit) in (0_u32..).zip(DIGITS) {
        values[usize::from(*digit)] = Some(value);
    }
    let text = text.trim_end_matches('=');
    let mut bytes = Vec::with_capacity(text.len() * 3 / 4);
    let (mut value, mut bits) = (0_u32, 0);
    for digit in text.bytes() {
        value = value << 6 | values[usize::from(digit)]?;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            bytes.push((value >> bits) as u8);
        }
    }
    Some(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frames(solid: impl Fn([i32; 3]) -> bool) -> Vec<u8> {
        let mut body = vec![0, 2, 0, 2];
        for number in 0..512_u16 {
            body.extend(number.to_le_bytes());
            let mut bits = [0_u8; 8];
            for bit in 0..64 {
                let at =
                    [0, 1, 2].map(|axis| unwoven(u32::from(number), axis) * 4 + unwoven(bit, axis));
                if solid(at) {
                    bits[bit as usize / 8] |= 1 << (bit % 8);
                }
            }
            body.extend(bits);
        }
        body.push(0);
        let mut frames = vec![0, 0];
        frames.extend((body.len() as u16).to_le_bytes());
        frames.extend(body);
        frames
    }

    const CENTER: [f32; 3] = [100.0, 200.0, 0.0];

    #[test]
    fn a_cloud_can_be_read_from_its_text() {
        let cloud = Cloud::new(&frames(|[_, _, z]| z < 16)).unwrap();
        assert_eq!(Cloud::from_text(&base64(&cloud.0)), Some(cloud));
        assert_eq!(Cloud::from_text("AAAA"), None);
        assert_eq!(Cloud::from_text("?"), None);
    }

    #[test]
    fn open_ground_makes_a_dome() {
        let cloud = Cloud::new(&frames(|[_, _, z]| z < 16)).unwrap();
        assert!(cloud.covers(CENTER, [100.0, 200.0, 60.0]));
        assert!(cloud.covers(CENTER, [220.0, 200.0, 10.0]));
        assert!(!cloud.covers(CENTER, [280.0, 200.0, 10.0]));
        assert!(!cloud.covers(CENTER, [100.0, 200.0, -30.0]));
        // The ground right under it is a wall, the air above it is not.
        let wall = |at| cloud.0[CELLS / 8 + cell_index(at) / 8] >> (cell_index(at) % 8) & 1 == 1;
        assert!(wall([16, 16, 15]) && !wall([16, 16, 14]) && !wall([16, 16, 30]));
    }

    #[test]
    fn a_wall_stops_the_smoke_and_pushes_it_along() {
        let cloud = Cloud::new(&frames(|[x, y, z]| {
            z < 16 || x >= 18 || !(13..19).contains(&y)
        }))
        .unwrap();
        assert!(
            !cloud.covers(CENTER, [150.0, 200.0, 30.0]),
            "behind the wall"
        );
        assert!(
            cloud.covers(CENTER, [-60.0, 200.0, 30.0]),
            "further down the corridor"
        );
    }

    #[test]
    fn a_cut_off_grid_is_refused() {
        let mut cut = frames(|_| false);
        cut.truncate(2000);
        assert_eq!(Cloud::new(&cut), None);
    }

    #[test]
    fn writes_base64() {
        assert_eq!(base64(b"omarCS"), "b21hckNT");
        assert_eq!(base64(b"omarC"), "b21hckM=");
        assert_eq!(base64(b"omar"), "b21hcg==");
    }
}
