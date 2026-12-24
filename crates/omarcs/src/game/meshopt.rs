//! Unpacks vertex and index lists written by meshoptimizer, whose decoder
//! (MIT, © Arseny Kapoulkine) this follows.

use anyhow::{Context, Result, bail, ensure};

const GROUP: usize = 16;
const BLOCK_BYTES: usize = 8192;
const BLOCK: usize = 256;

fn part<'a>(data: &mut &'a [u8], length: usize) -> Result<&'a [u8]> {
    let (found, rest) = data
        .split_at_checked(length)
        .context("a vertex list is cut short")?;
    *data = rest;
    Ok(found)
}

/// Sixteen values of `bits` each. The largest one means that the value did not
/// fit and follows as a whole byte.
fn group(data: &mut &[u8], bits: usize, to: &mut [u8]) -> Result<()> {
    match bits {
        0 => to.fill(0),
        8 => to.copy_from_slice(part(data, GROUP)?),
        _ => {
            let packed = part(data, bits * 2)?;
            let most = (1_u8 << bits) - 1;
            let each = 8 / bits;
            for (index, value) in to.iter_mut().enumerate() {
                // Single bits are stored the other way round.
                let place = if bits == 1 {
                    index % each
                } else {
                    each - 1 - index % each
                };
                let small = (packed[index / each] >> (place * bits)) & most;
                *value = if small == most {
                    part(data, 1)?[0]
                } else {
                    small
                };
            }
        }
    }
    Ok(())
}

fn groups(data: &mut &[u8], bits: &[usize], to: &mut [u8]) -> Result<()> {
    let header = part(data, (to.len() / GROUP).div_ceil(4))?;
    for (index, to) in to.chunks_exact_mut(GROUP).enumerate() {
        let kind = (header[index / 4] >> (index % 4 * 2)) & 3;
        group(data, bits[kind as usize], to)?;
    }
    Ok(())
}

pub fn vertices(count: usize, size: usize, data: &[u8]) -> Result<Vec<u8>> {
    ensure!(
        size > 0 && size <= 256 && size.is_multiple_of(4),
        "vertices cannot be {size} bytes long"
    );
    let (head, mut data) = data.split_first().context("a vertex list is empty")?;
    let version = head & 15;
    ensure!(head & 0xf0 == 0xa0 && version <= 1, "not a vertex list");
    let new = version == 1;
    let tail = size + if new { size / 4 } else { 0 };
    ensure!(data.len() >= tail, "a vertex list is cut short");
    let mut last = data[data.len() - tail..][..size].to_vec();
    let channels = &data[data.len() - tail + size..];
    let at_once = ((BLOCK_BYTES / size) & !(GROUP - 1)).min(BLOCK);
    let mut out = vec![0; count.checked_mul(size).context("too many vertices")?];
    let mut bytes = [0_u8; BLOCK * 4];
    for block in out.chunks_mut(at_once * size) {
        let count = block.len() / size;
        let aligned = count.next_multiple_of(GROUP);
        let control = part(&mut data, if new { size / 4 } else { 0 })?;
        for first in (0..size).step_by(4) {
            for lane in 0..4 {
                let to = &mut bytes[lane * BLOCK..][..aligned];
                match control.get(first / 4).map(|all| (all >> (lane * 2)) & 3) {
                    None => groups(&mut data, &[0, 2, 4, 8], to)?,
                    Some(3) => to[..count].copy_from_slice(part(&mut data, count)?),
                    Some(2) => to.fill(0),
                    Some(1) => groups(&mut data, &[1, 2, 4, 8], to)?,
                    Some(_) => groups(&mut data, &[0, 1, 2, 4], to)?,
                }
            }
            let channel = if new { channels[first / 4] } else { 0 };
            let lane = |lane: usize, index: usize| bytes[lane * BLOCK + index];
            match channel & 3 {
                0 => {
                    for part in 0..4 {
                        let mut value = last[first + part];
                        for index in 0..count {
                            let step = lane(part, index);
                            value = value.wrapping_add((step >> 1) ^ (step & 1).wrapping_neg());
                            block[index * size + first + part] = value;
                        }
                    }
                }
                1 => {
                    for part in [0, 2] {
                        let mut value =
                            u16::from_le_bytes([last[first + part], last[first + part + 1]]);
                        for index in 0..count {
                            let step =
                                u16::from_le_bytes([lane(part, index), lane(part + 1, index)]);
                            value = value.wrapping_add((step >> 1) ^ (step & 1).wrapping_neg());
                            block[index * size + first + part..][..2]
                                .copy_from_slice(&value.to_le_bytes());
                        }
                    }
                }
                2 => {
                    let turn = u32::from(channel >> 4);
                    let mut value = u32::from_le_bytes(last[first..first + 4].try_into()?);
                    for index in 0..count {
                        let step = u32::from_le_bytes([0, 1, 2, 3].map(|part| lane(part, index)));
                        value ^= step.rotate_right(turn);
                        block[index * size + first..][..4].copy_from_slice(&value.to_le_bytes());
                    }
                }
                _ => bail!("a vertex list is damaged"),
            }
        }
        last.copy_from_slice(&block[(count - 1) * size..]);
    }
    Ok(out)
}

/// The last few edges and corners, which most triangles share.
#[derive(Default)]
struct Recent {
    edges: [(u32, u32); 16],
    edge: usize,
    corners: [u32; 16],
    corner: usize,
}

impl Recent {
    fn add_edge(&mut self, from: u32, to: u32) {
        self.edges[self.edge & 15] = (from, to);
        self.edge += 1;
    }

    fn add_corner(&mut self, corner: u32) {
        self.corners[self.corner & 15] = corner;
        self.corner += 1;
    }

    fn corner(&self, ago: usize) -> u32 {
        self.corners[self.corner.wrapping_sub(ago) & 15]
    }
}

pub fn indices(count: usize, data: &[u8]) -> Result<Vec<u32>> {
    let cut = "an index list is cut short";
    ensure!(count.is_multiple_of(3), "triangles have three corners");
    let (head, data) = data.split_first().context(cut)?;
    let version = head & 15;
    ensure!(head & 0xf0 == 0xe0 && version <= 1, "not an index list");
    let (codes, data) = data.split_at_checked(count / 3).context(cut)?;
    let (mut data, table) = data.split_last_chunk::<16>().context(cut)?;
    let free = |data: &mut &[u8], last: &mut u32| -> Result<u32> {
        let mut value = 0;
        for place in 0..5 {
            let byte = part(data, 1)?[0];
            value |= u32::from(byte & 127) << (place * 7);
            if byte < 128 {
                break;
            }
        }
        *last = last.wrapping_add((value >> 1) ^ (value & 1).wrapping_neg());
        Ok(*last)
    };
    let mut recent = Recent::default();
    let (mut next, mut last) = (0_u32, 0_u32);
    let fresh = |next: &mut u32| {
        *next = next.wrapping_add(1);
        next.wrapping_sub(1)
    };
    let most = if version >= 1 { 13 } else { 15 };
    let mut out = Vec::with_capacity(count);
    for &code in codes {
        let low = usize::from(code & 15);
        if code < 0xf0 {
            let ago = usize::from(code >> 4) + 1;
            let (a, b) = recent.edges[recent.edge.wrapping_sub(ago) & 15];
            let c = if low == 0 {
                fresh(&mut next)
            } else if low < most {
                recent.corner(low + 1)
            } else if low == 15 {
                free(&mut data, &mut last)?
            } else {
                last = last.wrapping_add(if low == 13 { u32::MAX } else { 1 });
                last
            };
            if low == 0 || low >= most {
                recent.add_corner(c);
            }
            recent.add_edge(c, b);
            recent.add_edge(a, c);
            out.extend([a, b, c]);
            continue;
        }
        let listed = code < 0xfe;
        let both = if listed {
            table[low]
        } else {
            part(&mut data, 1)?[0]
        };
        if !listed && both == 0 {
            // Counting starts again, which only happens between merged lists.
            next = 0;
        }
        let kinds = [
            if code == 0xff { 15 } else { 0 },
            usize::from(both >> 4),
            usize::from(both & 15),
        ];
        // New corners are counted before any is written out.
        let mut corners = [0; 3];
        for (corner, kind) in corners.iter_mut().zip(kinds) {
            *corner = if kind == 0 {
                fresh(&mut next)
            } else {
                recent.corner(kind)
            };
        }
        if !listed {
            for (corner, kind) in corners.iter_mut().zip(kinds) {
                if kind == 15 {
                    *corner = free(&mut data, &mut last)?;
                }
            }
        }
        let [a, b, c] = corners;
        out.extend(corners);
        recent.add_corner(a);
        for (corner, kind) in [(b, kinds[1]), (c, kinds[2])] {
            if kind == 0 || (kind == 15 && !listed) {
                recent.add_corner(corner);
            }
        }
        recent.add_edge(b, a);
        recent.add_edge(c, b);
        recent.add_edge(a, c);
    }
    ensure!(data.is_empty(), "an index list is damaged");
    Ok(out)
}
