//! A compiled game file: a handful of named blocks.

use anyhow::{Context, Result};

use super::bytes::{slice, word};
use super::kv3::{self, Kv};

pub struct Resource {
    file: Vec<u8>,
    blocks: Vec<([u8; 4], usize, usize)>,
}

impl Resource {
    pub fn open(file: Vec<u8>) -> Result<Self> {
        let table = 8 + word(&file, 8)? as usize;
        let blocks = (0..word(&file, 12)? as usize)
            .map(|index| {
                let at = table + index * 12;
                let name = slice(&file, at, 4)?.try_into()?;
                let start = at + 4 + word(&file, at + 4)? as usize;
                Ok((name, start, word(&file, at + 8)? as usize))
            })
            .collect::<Result<_>>()?;
        Ok(Self { file, blocks })
    }

    /// Which way its kind of file is written.
    pub fn version(&self) -> Result<u16> {
        Ok((word(&self.file, 4)? >> 16) as u16)
    }

    /// The name and length of every block.
    #[cfg(test)]
    pub fn names(&self) -> impl Iterator<Item = (String, usize)> {
        self.blocks
            .iter()
            .map(|(name, _, length)| (String::from_utf8_lossy(name).into_owned(), *length))
    }

    pub fn block(&self, index: usize) -> Result<&[u8]> {
        let (_, start, length) = self.blocks.get(index).context("a block is missing")?;
        slice(&self.file, *start, *length)
    }

    pub fn named(&self, name: &[u8; 4]) -> Option<&[u8]> {
        let index = self.blocks.iter().position(|(other, ..)| other == name)?;
        self.block(index).ok()
    }

    /// What follows the part of the file that is kept in memory, such as the
    /// sound of a sound.
    pub fn rest(&self) -> &[u8] {
        let start = word(&self.file, 0).unwrap_or(u32::MAX) as usize;
        self.file.get(start..).unwrap_or_default()
    }

    /// The values in the block of that name.
    pub fn values(&self, name: &[u8; 4]) -> Result<Kv> {
        let block = self
            .named(name)
            .with_context(|| format!("there is no {}", String::from_utf8_lossy(name)))?;
        kv3::read(block)
    }
}
