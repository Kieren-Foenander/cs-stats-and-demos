//! Valve packages: the big files the game keeps all others in.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use anyhow::{Result, bail};

use super::bytes::{half, slice, text, word};
use super::disk;

const DIRECTORY_PART: u16 = 0x7fff;
const LAST_ENTRY: u16 = 0xffff;

/// A Valve package: `*_dir.vpk` with numbered parts, or one whole file.
pub struct Archive {
    path: PathBuf,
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
        let mut head = [0; 12];
        disk::read_at(path, 0, &mut head)?;
        if word(&head, 0)? != 0x55aa_1234 {
            bail!("{} is not a game archive", path.display());
        }
        let header = if word(&head, 4)? == 2 { 28 } else { 12 };
        let mut tree = vec![0; word(&head, 8)? as usize];
        disk::read_at(path, header, &mut tree)?;
        Ok(Self {
            path: path.to_owned(),
            data_start: header + tree.len() as u64,
            files: index(&tree)?,
        })
    }

    #[cfg(test)]
    pub fn names(&self) -> impl Iterator<Item = &str> {
        self.files.keys().map(String::as_str)
    }

    pub fn read(&self, name: &str) -> Result<Option<Vec<u8>>> {
        let Some(entry) = self.files.get(name) else {
            return Ok(None);
        };
        let mut bytes = vec![0; entry.preload.len() + entry.length];
        bytes[..entry.preload.len()].copy_from_slice(&entry.preload);
        let rest = &mut bytes[entry.preload.len()..];
        if entry.part == DIRECTORY_PART {
            disk::read_at(&self.path, self.data_start + entry.offset, rest)?;
        } else {
            let name = self.path.to_string_lossy();
            let stem = name.strip_suffix("_dir.vpk").unwrap_or(&name);
            let part = format!("{stem}_{:03}.vpk", entry.part);
            disk::read_at(Path::new(&part), entry.offset, rest)?;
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
