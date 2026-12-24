//! A file of named columns: the facts of a Demo, laid out so that two parsers
//! can be compared value by value.
//!
//! After the eight bytes `OCFACTS1` columns follow each other: the length of the
//! name (u16) and the name, a letter for the type, the number of values (u64) and
//! of bytes (u64), and the values. All numbers are little-endian. Text is the end
//! of every string (u32), then all strings behind each other.

use std::borrow::Cow;
use std::collections::BTreeMap;

use anyhow::{Context, Result, bail, ensure};

pub const MAGIC: &[u8; 8] = b"OCFACTS1";

pub struct Column<'a> {
    pub kind: u8,
    pub count: usize,
    pub bytes: Cow<'a, [u8]>,
}

#[derive(Default)]
pub struct Columns<'a> {
    pub order: Vec<String>,
    pub by_name: BTreeMap<String, Column<'a>>,
}

/// A number that can stand in a column.
pub trait Number: Copy {
    const KIND: u8;
    fn write(self, out: &mut Vec<u8>);
    /// All numbers in these bytes.
    fn read(bytes: &[u8]) -> Vec<Self>;
}

macro_rules! number {
    ($($type:ty => $kind:literal),*) => {$(
        impl Number for $type {
            const KIND: u8 = $kind;
            fn write(self, out: &mut Vec<u8>) {
                out.extend_from_slice(&self.to_le_bytes());
            }
            fn read(bytes: &[u8]) -> Vec<Self> {
                let (all, _) = bytes.as_chunks();
                all.iter().map(|value| Self::from_le_bytes(*value)).collect()
            }
        }
    )*};
}
number!(u8 => b'b', u16 => b'h', u32 => b'u', i32 => b'i', u64 => b'q', f32 => b'f');

impl<'a> Columns<'a> {
    pub fn add<T: Number>(&mut self, name: &str, values: impl IntoIterator<Item = T>) {
        let mut bytes = Vec::new();
        let mut count = 0;
        for value in values {
            value.write(&mut bytes);
            count += 1;
        }
        self.insert(name, T::KIND, count, bytes.into());
    }

    /// A column that may lack values: one column says which are there.
    pub fn add_some<T: Number + Default>(
        &mut self,
        name: &str,
        values: impl IntoIterator<Item = Option<T>>,
    ) {
        let values = values.into_iter().collect::<Vec<_>>();
        self.add(
            &format!("{name}.known"),
            values.iter().map(|value| u8::from(value.is_some())),
        );
        self.add(
            name,
            values.into_iter().map(|value| value.unwrap_or_default()),
        );
    }

    pub fn add_text<S: AsRef<[u8]>>(&mut self, name: &str, values: impl IntoIterator<Item = S>) {
        let mut ends = Vec::new();
        let mut text = Vec::new();
        let mut count = 0;
        for value in values {
            text.extend_from_slice(value.as_ref());
            ends.extend_from_slice(&(text.len() as u32).to_le_bytes());
            count += 1;
        }
        ends.extend_from_slice(&text);
        self.insert(name, b't', count, ends.into());
    }

    fn insert(&mut self, name: &str, kind: u8, count: usize, bytes: Cow<'a, [u8]>) {
        self.order.push(name.to_owned());
        let before = self
            .by_name
            .insert(name.to_owned(), Column { kind, count, bytes });
        assert!(before.is_none(), "column {name} twice");
    }

    pub fn write(&self) -> Vec<u8> {
        let mut out = MAGIC.to_vec();
        for name in &self.order {
            let column = &self.by_name[name];
            out.extend_from_slice(&(name.len() as u16).to_le_bytes());
            out.extend_from_slice(name.as_bytes());
            out.push(column.kind);
            out.extend_from_slice(&(column.count as u64).to_le_bytes());
            out.extend_from_slice(&(column.bytes.len() as u64).to_le_bytes());
            out.extend_from_slice(&column.bytes);
        }
        out
    }

    pub fn read(data: &'a [u8]) -> Result<Self> {
        let mut rest = data
            .strip_prefix(MAGIC.as_slice())
            .context("not a file of facts")?;
        let mut columns = Self::default();
        while !rest.is_empty() {
            let name_length = usize::from(u16::from_le_bytes(take(&mut rest, 2)?.try_into()?));
            let name = std::str::from_utf8(take(&mut rest, name_length)?)?.to_owned();
            let kind = take(&mut rest, 1)?[0];
            let count = u64::from_le_bytes(take(&mut rest, 8)?.try_into()?) as usize;
            let length = u64::from_le_bytes(take(&mut rest, 8)?.try_into()?) as usize;
            let bytes = take(&mut rest, length)?;
            let sound = match width(kind) {
                Some(width) => bytes.len() == count * width,
                None => bytes.len() >= count * 4,
            };
            ensure!(sound, "column {name} has a wrong length");
            columns.insert(&name, kind, count, bytes.into());
        }
        Ok(columns)
    }
}

fn take<'a>(rest: &mut &'a [u8], length: usize) -> Result<&'a [u8]> {
    if rest.len() < length {
        bail!("the file of facts is cut short");
    }
    let (head, tail) = rest.split_at(length);
    *rest = tail;
    Ok(head)
}

/// Bytes of one value, or nothing for text.
pub fn width(kind: u8) -> Option<usize> {
    Some(match kind {
        b'b' => 1,
        b'h' => 2,
        b'u' | b'i' | b'f' => 4,
        b'q' => 8,
        _ => return None,
    })
}

impl Column<'_> {
    /// Every value as bytes. Text that is not UTF-8 becomes what Rust makes of it,
    /// since the Rust parser already did that and Blood keeps the raw bytes.
    pub fn values(&self) -> Vec<Vec<u8>> {
        if let Some(width) = width(self.kind) {
            return self.bytes.chunks_exact(width).map(<[u8]>::to_vec).collect();
        }
        let (ends, text) = self.bytes.split_at(self.count * 4);
        let mut from = 0;
        ends.chunks_exact(4)
            .map(|end| {
                let to = u32::from_le_bytes(end.try_into().unwrap()) as usize;
                let value = String::from_utf8_lossy(&text[from..to]).into_owned();
                from = to;
                value.into_bytes()
            })
            .collect()
    }

    pub fn show(&self, value: &[u8]) -> String {
        match self.kind {
            b'b' => value[0].to_string(),
            b'h' => u16::from_le_bytes(value.try_into().unwrap()).to_string(),
            b'u' => u32::from_le_bytes(value.try_into().unwrap()).to_string(),
            b'i' => i32::from_le_bytes(value.try_into().unwrap()).to_string(),
            b'q' => u64::from_le_bytes(value.try_into().unwrap()).to_string(),
            b'f' => {
                let bits = u32::from_le_bytes(value.try_into().unwrap());
                format!("{} ({bits:08x})", f32::from_bits(bits))
            }
            _ => format!("{:?}", String::from_utf8_lossy(value)),
        }
    }
}
