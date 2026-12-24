//! Reads textures straight out of the local CS2 install for the 3D viewer.
//!
//! The game already stores them in formats graphics cards read, so nothing is
//! decoded here: the browser uploads the same bytes the game would.

use std::collections::HashMap;
use std::fs::File;
use std::os::unix::fs::FileExt;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result, anyhow, bail};
use serde_json::{Value, json};

const DIRECTORY_PART: u16 = 0x7fff;
const LAST_ENTRY: u16 = 0xffff;
/// Larger than any texture the game ships.
const MAX_TEXTURE_BYTES: usize = 1 << 30;

/// A Valve package: `*_dir.vpk` with numbered parts, or one whole file.
pub struct Archive {
    path: PathBuf,
    directory: File,
    data_start: u64,
    files: HashMap<String, Entry>,
}

struct Entry {
    part: u16,
    offset: u64,
    length: usize,
    preload: Vec<u8>,
}

impl Archive {
    pub fn open(path: &Path) -> Result<Self> {
        let directory = File::open(path).with_context(|| format!("no {}", path.display()))?;
        let mut head = [0; 12];
        directory.read_exact_at(&mut head, 0)?;
        if word(&head, 0)? != 0x55aa_1234 {
            bail!("{} is not a game archive", path.display());
        }
        let header = if word(&head, 4)? == 2 { 28 } else { 12 };
        let mut tree = vec![0; word(&head, 8)? as usize];
        directory.read_exact_at(&mut tree, header)?;
        Ok(Self {
            path: path.to_owned(),
            directory,
            data_start: header + tree.len() as u64,
            files: index(&tree)?,
        })
    }

    pub fn read(&self, name: &str) -> Result<Option<Vec<u8>>> {
        let Some(entry) = self.files.get(name) else {
            return Ok(None);
        };
        let mut bytes = vec![0; entry.preload.len() + entry.length];
        bytes[..entry.preload.len()].copy_from_slice(&entry.preload);
        let rest = &mut bytes[entry.preload.len()..];
        if entry.part == DIRECTORY_PART {
            self.directory
                .read_exact_at(rest, self.data_start + entry.offset)?;
        } else {
            let name = self.path.to_string_lossy();
            let stem = name.strip_suffix("_dir.vpk").unwrap_or(&name);
            File::open(format!("{stem}_{:03}.vpk", entry.part))?
                .read_exact_at(rest, entry.offset)?;
        }
        Ok(Some(bytes))
    }
}

/// The directory lists files grouped by extension, then folder.
fn index(tree: &[u8]) -> Result<HashMap<String, Entry>> {
    let mut at = 0;
    let mut files = HashMap::new();
    loop {
        let extension = text(tree, &mut at)?;
        if extension.is_empty() {
            return Ok(files);
        }
        loop {
            let folder = text(tree, &mut at)?;
            if folder.is_empty() {
                break;
            }
            loop {
                let name = text(tree, &mut at)?;
                if name.is_empty() {
                    break;
                }
                let preload = half(tree, at + 4)? as usize;
                if half(tree, at + 16)? != LAST_ENTRY {
                    bail!("the game archive's directory is damaged");
                }
                let entry = Entry {
                    part: half(tree, at + 6)?,
                    offset: u64::from(word(tree, at + 8)?),
                    length: word(tree, at + 12)? as usize,
                    preload: slice(tree, at + 18, preload)?.to_vec(),
                };
                at += 18 + preload;
                let path = if folder == " " {
                    format!("{name}.{extension}")
                } else {
                    format!("{folder}/{name}.{extension}")
                };
                files.insert(path, entry);
            }
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Unit {
    /// Bytes per 4×4 block.
    Block(usize),
    /// Bytes per pixel.
    Pixel(usize),
}

/// The game's format number, where a browser can upload it unchanged.
fn unit(format: u8) -> Result<Unit> {
    Ok(match format {
        1 | 27 => Unit::Block(8),
        2 | 19 | 20 | 21 => Unit::Block(16),
        4 | 28 => Unit::Pixel(4),
        10 => Unit::Pixel(8),
        33 => Unit::Pixel(1),
        other => bail!("texture format {other} is not supported"),
    })
}

const CUBE: u16 = 0x10;
const VOLUME: u16 = 0x20;

/// Repacks a compiled texture as a 32 byte header and its sizes from the
/// largest down, skipping those wider or taller than `largest`.
///
/// Header: format u8, kind u8 (1 cube, 2 volume, 4× how many sizes were
/// skipped), mips u16, width, height and depth u32, average color 4×f32.
pub fn texture(file: &[u8], largest: usize) -> Result<Vec<u8>> {
    let blocks = word(file, 12)? as usize;
    let head = (0..blocks)
        .map(|index| 16 + index * 12)
        .find(|at| file.get(*at..at + 4) == Some(b"DATA"))
        .ok_or_else(|| anyhow!("not a texture"))?;
    let head = head + 4 + word(file, head + 4)? as usize;
    let flags = half(file, head + 2)?;
    let size = |offset: usize| Ok::<_, anyhow::Error>(half(file, head + offset)? as usize);
    let (width, height, depth) = (size(20)?, size(22)?, size(24)?);
    let format = *file.get(head + 26).context("texture header is cut short")?;
    let levels = *file.get(head + 27).context("texture header is cut short")? as usize;
    let unit = unit(format)?;
    let packed = packed_sizes(file, head)?;

    let shrink = |value: usize, mip: usize| (value >> mip).max(1);
    let volume = flags & VOLUME != 0;
    let cube = flags & CUBE != 0;
    let bytes = |mip: usize| {
        let (width, height) = (shrink(width, mip), shrink(height, mip));
        let plane = match unit {
            Unit::Block(bytes) => width.div_ceil(4) * height.div_ceil(4) * bytes,
            Unit::Pixel(bytes) => width * height * bytes,
        };
        let planes = if volume { shrink(depth, mip) } else { depth };
        plane * planes * if cube { 6 } else { 1 }
    };

    // The smallest size is stored first, straight after the resource itself.
    let mut at = word(file, 0)? as usize;
    let mut kept = Vec::new();
    for mip in (0..levels).rev() {
        let full = bytes(mip);
        let stored = match &packed {
            Some(sizes) => *sizes.get(mip).context("texture sizes are cut short")?,
            None => full,
        };
        if full > MAX_TEXTURE_BYTES {
            bail!("texture is implausibly large");
        }
        if shrink(width.max(height), mip) <= largest || mip == levels - 1 {
            kept.push((mip, slice(file, at, stored)?, full));
        }
        at += stored;
    }
    let (first, ..) = *kept.last().context("texture has no picture")?;
    let mut reply = Vec::with_capacity(32 + kept.iter().map(|(.., full)| full).sum::<usize>());
    reply.extend([
        format,
        u8::from(cube) | (u8::from(volume) << 1) | ((first as u8) << 2),
    ]);
    reply.extend((kept.len() as u16).to_le_bytes());
    let planes = if volume { shrink(depth, first) } else { depth };
    for value in [shrink(width, first), shrink(height, first), planes] {
        reply.extend((value as u32).to_le_bytes());
    }
    reply.extend(slice(file, head + 4, 16)?);
    for (_, stored, full) in kept.into_iter().rev() {
        if stored.len() < full {
            unpack_lz4(stored, full, &mut reply)?;
        } else {
            reply.extend(stored);
        }
    }
    Ok(reply)
}

/// The PNG inside a compiled menu picture. The game keeps those as they were
/// drawn, so a browser can show them without anything being decoded here.
pub fn photo(file: &[u8]) -> Result<&[u8]> {
    const START: &[u8] = b"\x89PNG\r\n\x1a\n";
    let from = word(file, 0)? as usize;
    let data = file.get(from..).context("the picture is empty")?;
    if !data.starts_with(START) {
        bail!("not a picture a browser can show");
    }
    // Parts follow each other as length, name, content and checksum.
    let mut at = START.len();
    loop {
        let length = u32::from_be_bytes(slice(data, at, 4)?.try_into()?) as usize;
        let last = slice(data, at + 4, 4)? == b"IEND";
        at = at
            .checked_add(length + 12)
            .context("the picture is damaged")?;
        if last {
            return slice(data, 0, at);
        }
    }
}

/// The picture inside a compiled SVG.
pub fn drawing(file: &[u8]) -> Result<&[u8]> {
    let blocks = word(file, 12)? as usize;
    let block = (0..blocks)
        .map(|index| 16 + index * 12)
        .find(|at| file.get(*at..at + 4) == Some(b"DATA"))
        .ok_or_else(|| anyhow!("not a drawing"))?;
    let start = block + 4 + word(file, block + 4)? as usize;
    let data = slice(file, start, word(file, block + 8)? as usize)?;
    let find = |mark: &[u8]| data.windows(mark.len()).position(|part| part == mark);
    let from = find(b"<svg").context("the drawing is empty")?;
    let end = data
        .windows(6)
        .rposition(|part| part == b"</svg>")
        .context("the drawing is cut short")?;
    slice(data, from, (end + 6).saturating_sub(from))
}

/// A map's radar: the world position of the pictures' top left corner, units
/// per pixel of their 1024, and the floors with the heights they cover.
pub fn overview(map: &str, text: &str) -> Result<Value> {
    let mut words = Vec::new();
    for line in text.lines() {
        let line = line.split_once("//").map_or(line, |(kept, _)| kept);
        words.extend(line.split('"').skip(1).step_by(2));
    }
    let number = |name: &str| -> Option<f64> {
        let at = words
            .iter()
            .position(|word| word.eq_ignore_ascii_case(name))?;
        words.get(at + 1)?.trim().parse().ok()
    };
    let missing = || format!("the radar of {map} has no position");
    let mut floors = Vec::new();
    for (at, word) in words.iter().enumerate() {
        if !word.eq_ignore_ascii_case("AltitudeMax") {
            continue;
        }
        let read = |at: usize| {
            words
                .get(at)
                .and_then(|word| word.trim().parse::<f64>().ok())
        };
        let (Some(name), Some(top), Some(bottom)) = (
            at.checked_sub(1).and_then(|at| words.get(at)),
            read(at + 1),
            read(at + 3),
        ) else {
            continue;
        };
        floors.push((*name, top, bottom));
    }
    if floors.is_empty() {
        floors.push(("default", 1e5, -1e5));
    }
    floors.sort_by(|one, other| other.1.total_cmp(&one.1));
    Ok(json!({
        "x": number("pos_x").with_context(missing)?,
        "y": number("pos_y").with_context(missing)?,
        "scale": number("scale").with_context(missing)?,
        "floors": floors.into_iter().map(|(name, top, bottom)| {
            let floor = if name == "default" { String::new() } else { format!("_{name}") };
            json!({
                "image": format!("panorama/images/overheadmaps/{map}{floor}_radar_psd.vtex"),
                "top": top,
                "bottom": bottom,
            })
        }).collect::<Vec<_>>(),
    }))
}

/// Stored byte counts per size, when the texture is packed with LZ4.
fn packed_sizes(file: &[u8], head: usize) -> Result<Option<Vec<usize>>> {
    const PACKED_SIZES: u32 = 4;
    let table = head + 32 + word(file, head + 32)? as usize;
    for index in 0..word(file, head + 36)? as usize {
        let at = table + index * 12;
        if word(file, at)? != PACKED_SIZES {
            continue;
        }
        let list = at + 4 + word(file, at + 4)? as usize;
        match word(file, list)? {
            0 => return Ok(None),
            1 => {}
            other => bail!("texture packing {other} is not supported"),
        }
        let sizes = list + 4 + word(file, list + 4)? as usize;
        return (0..word(file, list + 8)? as usize)
            .map(|mip| Ok(word(file, sizes + mip * 4)? as usize))
            .collect::<Result<_>>()
            .map(Some);
    }
    Ok(None)
}

fn unpack_lz4(from: &[u8], size: usize, to: &mut Vec<u8>) -> Result<()> {
    let start = to.len();
    let mut at = 0;
    let next = |at: &mut usize| -> Result<usize> {
        let value = *from.get(*at).context("packed texture is cut short")?;
        *at += 1;
        Ok(value as usize)
    };
    let run = |mut length: usize, at: &mut usize| -> Result<usize> {
        if length == 15 {
            loop {
                let more = next(at)?;
                length += more;
                if more != 255 {
                    break;
                }
            }
        }
        Ok(length)
    };
    while at < from.len() {
        let token = next(&mut at)?;
        let literals = run(token >> 4, &mut at)?;
        to.extend(slice(from, at, literals)?);
        at += literals;
        if at >= from.len() {
            break;
        }
        let back = next(&mut at)? | (next(&mut at)? << 8);
        let length = run(token & 15, &mut at)? + 4;
        if back == 0 || back > to.len() - start || to.len() - start + length > size {
            bail!("packed texture is damaged");
        }
        let source = to.len() - back;
        if back >= length {
            to.extend_from_within(source..source + length);
        } else {
            for offset in 0..length {
                to.push(to[source + offset]);
            }
        }
    }
    if to.len() - start != size {
        bail!("packed texture is damaged");
    }
    Ok(())
}

fn slice(bytes: &[u8], at: usize, length: usize) -> Result<&[u8]> {
    at.checked_add(length)
        .and_then(|end| bytes.get(at..end))
        .context("game file is cut short")
}

fn word(bytes: &[u8], at: usize) -> Result<u32> {
    Ok(u32::from_le_bytes(slice(bytes, at, 4)?.try_into()?))
}

fn half(bytes: &[u8], at: usize) -> Result<u16> {
    Ok(u16::from_le_bytes(slice(bytes, at, 2)?.try_into()?))
}

fn text(bytes: &[u8], at: &mut usize) -> Result<String> {
    let rest = bytes.get(*at..).context("game archive is cut short")?;
    let end = rest
        .iter()
        .position(|byte| *byte == 0)
        .context("game archive is cut short")?;
    *at += end + 1;
    Ok(String::from_utf8_lossy(&rest[..end]).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A 4×4 and 8×8 BC1 texture whose larger size is packed.
    fn sample() -> Vec<u8> {
        let mut file = vec![0; 200];
        let put = |file: &mut Vec<u8>, at: usize, value: u32| {
            file[at..at + 4].copy_from_slice(&value.to_le_bytes());
        };
        put(&mut file, 0, 200);
        put(&mut file, 8, 8);
        put(&mut file, 12, 1);
        file[16..20].copy_from_slice(b"DATA");
        put(&mut file, 20, 20); // head at 40
        file[40] = 1;
        file[60] = 8;
        file[62] = 8;
        file[64] = 1;
        file[66] = 1;
        file[67] = 2;
        put(&mut file, 72, 8); // extra table at 80
        put(&mut file, 76, 1);
        put(&mut file, 80, 4);
        put(&mut file, 84, 16); // list at 100
        put(&mut file, 100, 1);
        put(&mut file, 104, 16); // sizes at 120
        put(&mut file, 108, 2);
        put(&mut file, 120, 7);
        put(&mut file, 124, 8);
        file.extend([9; 8]);
        // One literal repeated 27 times, then four literals: 32 bytes in all.
        file.extend([0x1f, 5, 1, 0, 8]);
        file.extend([0x40]);
        file
    }

    #[test]
    fn packed_textures_come_out_largest_first() {
        let mut file = sample();
        file.extend([1, 2, 3, 4]);
        file[120] = 10;
        let reply = texture(&file, 4096).unwrap();
        assert_eq!(&reply[..4], &[1, 0, 2, 0]);
        assert_eq!(reply[4], 8);
        assert_eq!(reply.len(), 32 + 32 + 8);
        assert_eq!(&reply[32..60], &[5; 28]);
        assert_eq!(&reply[60..64], &[1, 2, 3, 4]);
        assert_eq!(&reply[64..], &[9; 8]);

        let small = texture(&file, 4).unwrap();
        assert_eq!((small[1], small[2], small[4], small.len()), (4, 1, 4, 40));
    }

    #[test]
    fn radars_know_their_floors() {
        let text = r#"
            "de_x" { "pos_x" "-3453" // upper left "corner"
            "pos_y" "2887"
            "scale"	"7"
            "verticalsections" {
                "lower" { "AltitudeMax" "-495" "AltitudeMin" "-10000" }
                "default" { "AltitudeMax" "10000" "AltitudeMin" "-495" } } }"#;
        let radar = overview("de_x", text).unwrap();
        assert_eq!(
            (&radar["x"], &radar["scale"]),
            (&json!(-3453.0), &json!(7.0))
        );
        let image = |floor: usize| radar["floors"][floor]["image"].as_str().unwrap();
        assert!(image(0).ends_with("/de_x_radar_psd.vtex"));
        assert!(image(1).ends_with("/de_x_lower_radar_psd.vtex"));
        assert!(overview("de_x", "").is_err());
    }

    #[test]
    fn drawings_lose_everything_around_them() {
        let mut file = vec![0; 28];
        file[12] = 1;
        file[16..20].copy_from_slice(b"DATA");
        file[20] = 8;
        let data = b"\x01\x02<?xml?><svg><g/></svg>\n\0";
        file[24] = data.len() as u8;
        file.extend(data);
        assert_eq!(drawing(&file).unwrap(), b"<svg><g/></svg>");
        assert!(drawing(&file[..30]).is_err());
        assert!(drawing(&[]).is_err());
    }

    #[test]
    fn photos_end_where_their_png_does() {
        let png = b"\x89PNG\r\n\x1a\n\0\0\0\x02IHDRab1234\0\0\0\0IEND5678";
        let mut file = vec![16, 0, 0, 0];
        file.resize(16, 0);
        file.extend(png);
        file.extend(b"something else");
        assert_eq!(photo(&file).unwrap(), png);
        assert!(photo(&file[..40]).is_err());
        assert!(photo(&sample()).is_err());
        assert!(photo(&[]).is_err());
    }

    #[test]
    fn damaged_textures_are_refused() {
        assert!(texture(&[], 4096).is_err());
        assert!(texture(&[0; 64], 4096).is_err());
        assert!(texture(&sample(), 4096).is_err());
        let mut reply = Vec::new();
        assert!(unpack_lz4(&[0x10, 7, 9, 0], 32, &mut reply).is_err());
    }
}
