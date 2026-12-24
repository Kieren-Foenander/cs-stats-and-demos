//! KeyValues3, the tree of named values most of the game's files are made of.
//!
//! The layout follows ValveResourceFormat (MIT), see
//! web/src/cs2/LICENSE.ValveResourceFormat.

use std::io::Read;
use std::sync::Arc;

use anyhow::{Context, Result, bail, ensure};

use super::lz4;

#[derive(Clone, Debug, Default, PartialEq)]
pub enum Kv {
    #[default]
    Null,
    Bool(bool),
    Int(i64),
    /// Only what does not fit an `Int`.
    Large(u64),
    Float(f64),
    Text(Arc<str>),
    Blob(Vec<u8>),
    List(Vec<Kv>),
    Table(Vec<(Arc<str>, Kv)>),
}

static NOTHING: Kv = Kv::Null;

impl Kv {
    /// The value of that name, or nothing.
    pub fn get(&self, name: &str) -> &Self {
        match self {
            Self::Table(entries) => entries
                .iter()
                .find(|(key, _)| **key == *name)
                .map_or(&NOTHING, |(_, value)| value),
            _ => &NOTHING,
        }
    }

    /// The first value of that name anywhere below.
    pub fn find(&self, name: &str) -> Option<&Self> {
        match self {
            Self::Table(entries) => entries.iter().find_map(|(key, value)| {
                if **key == *name {
                    Some(value)
                } else {
                    value.find(name)
                }
            }),
            Self::List(items) => items.iter().find_map(|item| item.find(name)),
            _ => None,
        }
    }

    pub fn has(&self, name: &str) -> bool {
        matches!(self, Self::Table(entries) if entries.iter().any(|(key, _)| **key == *name))
    }

    pub fn list(&self) -> &[Self] {
        match self {
            Self::List(items) => items,
            _ => &[],
        }
    }

    pub fn text(&self) -> &str {
        match self {
            Self::Text(text) => text,
            _ => "",
        }
    }

    pub fn blob(&self) -> &[u8] {
        match self {
            Self::Blob(bytes) => bytes,
            _ => &[],
        }
    }

    pub fn float(&self) -> Option<f64> {
        match self {
            Self::Bool(value) => Some(f64::from(u8::from(*value))),
            Self::Int(value) => Some(*value as f64),
            Self::Large(value) => Some(*value as f64),
            Self::Float(value) => Some(*value),
            Self::Text(text) => text.trim().parse().ok(),
            _ => None,
        }
    }

    pub fn int(&self) -> Option<i64> {
        match self {
            Self::Int(value) => Some(*value),
            Self::Large(value) => Some(*value as i64),
            _ => self.float().map(|value| value as i64),
        }
    }

    /// A place in a list, or how many there are of something.
    pub fn index(&self) -> Option<usize> {
        self.int().and_then(|value| usize::try_from(value).ok())
    }

    pub fn yes(&self) -> bool {
        self.int().is_some_and(|value| value != 0)
    }

    /// Several numbers: a list of them, or a text with spaces in between.
    pub fn floats<const COUNT: usize>(&self) -> Option<[f32; COUNT]> {
        let mut all = [0.0; COUNT];
        match self {
            Self::List(items) => {
                ensure_some(items.len() >= COUNT)?;
                for (value, item) in all.iter_mut().zip(items) {
                    *value = item.float()? as f32;
                }
            }
            Self::Text(text) => {
                let mut words = text.split_whitespace();
                for value in &mut all {
                    *value = words.next()?.parse().ok()?;
                }
            }
            _ => return None,
        }
        Some(all)
    }
}

fn ensure_some(fine: bool) -> Option<()> {
    fine.then_some(())
}

const END: u32 = 0xffee_dd00;

/// Values of one, two, four and eight bytes, each kind on its own.
#[derive(Default)]
struct Lanes<'a>([&'a [u8]; 4]);

impl<'a> Lanes<'a> {
    /// Takes the lanes off the front of `data`, which each start on a multiple
    /// of their size counted from `start`.
    fn split(data: &'a [u8], at: &mut usize, counts: [usize; 4]) -> Result<Self> {
        let mut lanes = [&data[..0]; 4];
        for (lane, count) in counts.into_iter().enumerate() {
            let size = 1 << lane;
            if count > 0 {
                *at = at.next_multiple_of(size);
                lanes[lane] = part(data, at, count * size)?;
            }
        }
        Ok(Self(lanes))
    }

    fn take<const SIZE: usize>(&mut self) -> Result<[u8; SIZE]> {
        let lane = &mut self.0[SIZE.trailing_zeros() as usize];
        let (value, rest) = lane.split_first_chunk().context("values are cut short")?;
        *lane = rest;
        Ok(*value)
    }

    fn number(&mut self) -> Result<i32> {
        self.take().map(i32::from_le_bytes)
    }

    fn count(&mut self) -> Result<usize> {
        usize::try_from(self.number()?).context("a list has less than nothing in it")
    }
}

fn part<'a>(data: &'a [u8], at: &mut usize, length: usize) -> Result<&'a [u8]> {
    let found = super::bytes::slice(data, *at, length)?;
    *at += length;
    Ok(found)
}

struct Reader<'a> {
    version: u32,
    kinds: &'a [u8],
    lengths: &'a [u8],
    blobs: std::vec::IntoIter<Vec<u8>>,
    strings: Vec<Arc<str>>,
    main: Lanes<'a>,
    /// Lists that say so keep their numbers here, from version 5 on.
    other: Lanes<'a>,
}

#[derive(Clone, Copy, PartialEq)]
enum Packing {
    None,
    Lz4,
    Zstd,
}

fn unpack(packing: Packing, data: &[u8], size: usize) -> Result<Vec<u8>> {
    match packing {
        Packing::None => Ok(data[..size.min(data.len())].to_vec()),
        Packing::Lz4 => {
            let mut to = Vec::with_capacity(size);
            lz4::unpack(data, size, &mut to)?;
            Ok(to)
        }
        Packing::Zstd => zstd(data, size),
    }
}

/// `size` may be larger than what comes out.
pub fn zstd(data: &[u8], size: usize) -> Result<Vec<u8>> {
    let mut to = Vec::with_capacity(size);
    if !data.is_empty() {
        let mut from = data;
        while !from.is_empty() {
            ruzstd::decoding::StreamingDecoder::new(&mut from)
                .map_err(|problem| anyhow::anyhow!("packed data is damaged: {problem}"))?
                .read_to_end(&mut to)?;
        }
    }
    Ok(to)
}

/// Reads a block of a game file.
pub fn read(block: &[u8]) -> Result<Kv> {
    let mut at = 0;
    let magic = u32::from_le_bytes(part(block, &mut at, 4)?.try_into()?);
    let version = magic & 0xff;
    if magic & 0xffff_ff00 != 0x4b56_3300 || !(1..=5).contains(&version) {
        bail!("this kind of game data cannot be read: {magic:08x}");
    }
    at += 16;
    let mut next = || -> Result<usize> {
        let bytes = part(block, &mut at, 4)?;
        Ok(u32::from_le_bytes(bytes.try_into()?) as usize)
    };
    let packing = match next()? {
        0 => Packing::None,
        1 => Packing::Lz4,
        2 => Packing::Zstd,
        other => bail!("packing {other} is not supported"),
    };
    let (mut kinds, mut blobs, mut blob_bytes, mut frame) = (0, 0, 0, 0);
    let mut counts = [0; 4];
    let (whole, mut packed);
    if version == 1 {
        [counts[0], counts[2], counts[3]] = [next()?, next()?, next()?];
        whole = next()?;
        packed = 0;
    } else {
        frame = next()? >> 16;
        [counts[0], counts[2], counts[3]] = [next()?, next()?, next()?];
        kinds = next()?;
        next()?;
        whole = next()?;
        packed = next()?;
        blobs = next()?;
        blob_bytes = next()?;
    }
    if version >= 4 {
        counts[1] = next()?;
        next()?;
    }
    let (mut first, mut second) = (whole, [0, 0]);
    let mut counts_second = [0; 4];
    let mut objects = 0;
    let whole_packed = packed;
    if version >= 5 {
        first = next()?;
        packed = next()?;
        second = [next()?, next()?];
        for count in &mut counts_second {
            *count = next()?;
        }
        next()?;
        objects = next()?;
        next()?;
        next()?;
    }
    if version == 1 {
        packed = block.len() - at;
    }
    if packing == Packing::None {
        packed = first;
        second[1] = second[0];
    }
    // Early Zstandard packs the blobs right behind the rest.
    let together = version < 5 && packing == Packing::Zstd;
    let mut buffer = unpack(
        packing,
        part(block, &mut at, packed)?,
        first + if together { blob_bytes } else { 0 },
    )?;
    ensure!(buffer.len() >= first, "values are cut short");
    let mut blob_data = if together {
        buffer.split_off(first)
    } else {
        Vec::new()
    };
    let buffer_second = if version >= 5 {
        unpack(packing, part(block, &mut at, second[1])?, second[0])?
    } else {
        Vec::new()
    };

    let mut place = 0;
    let mut lanes = Lanes::split(&buffer, &mut place, counts)?;
    if version < 5 && counts[3] == 0 {
        place = place.next_multiple_of(8);
    }
    let amount = lanes.count()?;
    let mut reader;
    let mut tail;
    if version >= 5 {
        let strings = strings(&mut lanes.0[0], amount)?;
        let mut place = 0;
        let lengths = part(&buffer_second, &mut place, objects * 4)?;
        let main = Lanes::split(&buffer_second, &mut place, counts_second)?;
        reader = Reader {
            version,
            kinds: part(&buffer_second, &mut place, kinds)?,
            lengths,
            blobs: Vec::new().into_iter(),
            strings,
            main,
            other: lanes,
        };
        tail = &buffer_second[place..];
    } else {
        let mut rest = &buffer[place..];
        let before = rest.len();
        let strings = strings(&mut rest, amount)?;
        let used = before - rest.len();
        let length = match version {
            1 => rest.len().checked_sub(4),
            _ => kinds.checked_sub(used),
        }
        .context("values are cut short")?;
        let mut place = 0;
        reader = Reader {
            version,
            kinds: part(rest, &mut place, length)?,
            lengths: &[],
            blobs: Vec::new().into_iter(),
            strings,
            main: lanes,
            other: Lanes::default(),
        };
        tail = &rest[place..];
    }
    if blobs > 0 {
        let mut place = 0;
        let sizes = part(tail, &mut place, blobs * 4)?
            .chunks_exact(4)
            .map(|size| u32::from_le_bytes([size[0], size[1], size[2], size[3]]) as usize)
            .collect::<Vec<_>>();
        ensure!(
            sizes.iter().sum::<usize>() == blob_bytes,
            "blobs are cut short"
        );
        let end = u32::from_le_bytes(part(tail, &mut place, 4)?.try_into()?);
        ensure!(end == END, "blobs are damaged");
        tail = &tail[place..];
        match packing {
            Packing::None => blob_data = part(block, &mut at, blob_bytes)?.to_vec(),
            Packing::Lz4 => {
                blob_data.reserve(blob_bytes);
                for size in &sizes {
                    let goal = blob_data.len() + size;
                    while blob_data.len() < goal {
                        let mut place = 0;
                        let length = u16::from_le_bytes(part(tail, &mut place, 2)?.try_into()?);
                        tail = &tail[place..];
                        let had = blob_data.len();
                        let floor = had.saturating_sub(1 << 16);
                        lz4::unpack_after(
                            part(block, &mut at, length as usize)?,
                            floor,
                            &mut blob_data,
                        )?;
                        ensure!(
                            blob_data.len() > had && blob_data.len() - had <= frame,
                            "blobs are damaged"
                        );
                    }
                }
            }
            Packing::Zstd if !together => {
                let length = whole_packed
                    .checked_sub(packed + second[1])
                    .context("blobs are cut short")?;
                blob_data = zstd(part(block, &mut at, length)?, blob_bytes)?;
            }
            Packing::Zstd => {}
        }
        let mut place = 0;
        reader.blobs = sizes
            .into_iter()
            .map(|size| part(&blob_data, &mut place, size).map(<[u8]>::to_vec))
            .collect::<Result<Vec<_>>>()?
            .into_iter();
    }
    let kind = reader.kind()?;
    reader.value(kind, false, 0)
}

fn strings(from: &mut &[u8], amount: usize) -> Result<Vec<Arc<str>>> {
    (0..amount)
        .map(|_| {
            let end = from
                .iter()
                .position(|byte| *byte == 0)
                .context("names are cut short")?;
            let text = String::from_utf8_lossy(&from[..end]).into();
            *from = &from[end + 1..];
            Ok(text)
        })
        .collect()
}

impl Reader<'_> {
    fn kind(&mut self) -> Result<u8> {
        let mut next = || -> Result<u8> {
            let (kind, rest) = self.kinds.split_first().context("values are cut short")?;
            self.kinds = rest;
            Ok(*kind)
        };
        let kind = next()?;
        // What follows says if a text names a file, which its place says too.
        if kind & 0x80 != 0 {
            next()?;
        }
        if self.version < 3 {
            return Ok(kind & 0x7f);
        }
        if kind & 0x40 != 0 {
            next()?;
        }
        Ok(kind & 0x3f)
    }

    fn string(&mut self) -> Result<Arc<str>> {
        let index = self.main.number()?;
        Ok(usize::try_from(index)
            .ok()
            .and_then(|index| self.strings.get(index).cloned())
            .unwrap_or_default())
    }

    fn value(&mut self, kind: u8, other: bool, depth: usize) -> Result<Kv> {
        ensure!(depth < 128, "values are nested too deeply");
        macro_rules! number {
            ($type:ty, $size:literal) => {{
                let lanes = if other {
                    &mut self.other
                } else {
                    &mut self.main
                };
                <$type>::from_le_bytes(lanes.take::<$size>()?)
            }};
        }
        Ok(match kind {
            1 => Kv::Null,
            2 => Kv::Bool(number!(u8, 1) != 0),
            3 => Kv::Int(number!(i64, 8)),
            4 => {
                let value = number!(u64, 8);
                i64::try_from(value).map_or(Kv::Large(value), Kv::Int)
            }
            5 => Kv::Float(number!(f64, 8)),
            6 => Kv::Text(self.string()?),
            7 if self.version < 2 => {
                let length = self.main.count()?;
                let mut place = 0;
                let blob = part(self.main.0[0], &mut place, length)?.to_vec();
                self.main.0[0] = &self.main.0[0][length..];
                Kv::Blob(blob)
            }
            7 => Kv::Blob(self.blobs.next().context("blobs are cut short")?),
            8 => {
                let count = self.main.count()?;
                ensure!(count <= self.kinds.len(), "a list is cut short");
                Kv::List(
                    (0..count)
                        .map(|_| {
                            let kind = self.kind()?;
                            self.value(kind, false, depth + 1)
                        })
                        .collect::<Result<_>>()?,
                )
            }
            9 => {
                let count = if self.version >= 5 {
                    let (length, rest) = self
                        .lengths
                        .split_first_chunk()
                        .context("values are cut short")?;
                    self.lengths = rest;
                    u32::from_le_bytes(*length) as usize
                } else {
                    self.main.count()?
                };
                ensure!(count <= self.kinds.len(), "a table is cut short");
                Kv::Table(
                    (0..count)
                        .map(|_| {
                            let kind = self.kind()?;
                            Ok((self.string()?, self.value(kind, false, depth + 1)?))
                        })
                        .collect::<Result<_>>()?,
                )
            }
            10 | 24 | 25 => {
                let count = if kind == 10 {
                    self.main.count()?
                } else {
                    self.main.take::<1>()?[0] as usize
                };
                let inner = self.kind()?;
                // Some kinds take no room, so their count says nothing.
                ensure!(count < 1 << 28, "a list is implausibly long");
                Kv::List(
                    (0..count)
                        .map(|_| self.value(inner, kind == 25, depth + 1))
                        .collect::<Result<_>>()?,
                )
            }
            11 => Kv::Int(number!(i32, 4).into()),
            12 => Kv::Int(number!(u32, 4).into()),
            13 => Kv::Bool(true),
            14 => Kv::Bool(false),
            15 | 26 => Kv::Int(0),
            16 | 27 => Kv::Int(1),
            17 => Kv::Float(0.0),
            18 => Kv::Float(1.0),
            19 => Kv::Float(number!(f32, 4).into()),
            20 => Kv::Int(number!(i16, 2).into()),
            21 => Kv::Int(number!(u16, 2).into()),
            22 => Kv::Int(number!(i8, 1).into()),
            23 => Kv::Int(number!(u8, 1).into()),
            other => bail!("values of kind {other} cannot be read"),
        })
    }
}
