//! Reads pieces of the game's files: from the disk, or in the browser from the
//! folder the visitor picked.

use std::path::Path;
use std::time::SystemTime;

use anyhow::Result;

#[cfg(not(target_family = "wasm"))]
pub fn read_at(path: &Path, at: u64, to: &mut [u8]) -> Result<()> {
    use std::io::{Read, Seek, SeekFrom};

    use anyhow::Context;

    let mut file = std::fs::File::open(path).with_context(|| format!("no {}", path.display()))?;
    file.seek(SeekFrom::Start(at))?;
    file.read_exact(to)
        .with_context(|| format!("{} is cut short", path.display()))
}

#[cfg(target_family = "wasm")]
pub fn read_at(path: &Path, at: u64, to: &mut [u8]) -> Result<()> {
    #[link(wasm_import_module = "game")]
    unsafe extern "C" {
        /// 0 once `to` is filled, or else what kept it from being so.
        fn read_at(path: *const u8, length: usize, at: f64, to: *mut u8, size: usize) -> i32;
    }
    let name = path.to_string_lossy();
    // SAFETY: the page only reads the name and only fills `to`.
    match unsafe {
        read_at(
            name.as_ptr(),
            name.len(),
            at as f64,
            to.as_mut_ptr(),
            to.len(),
        )
    } {
        0 => Ok(()),
        1 => anyhow::bail!("no {name} in the game folder"),
        _ => anyhow::bail!("{name} is cut short"),
    }
}

/// When a file was last replaced. The folder a visitor picked does not change
/// while they look at it.
#[cfg(not(target_family = "wasm"))]
pub fn changed(path: &Path) -> Result<Option<SystemTime>> {
    Ok(Some(path.metadata()?.modified()?))
}

#[cfg(target_family = "wasm")]
pub fn changed(_: &Path) -> Result<Option<SystemTime>> {
    Ok(None)
}
