//! Numbers and words out of game files, which may be damaged or cut short.

use anyhow::{Context, Result};

pub fn slice(bytes: &[u8], at: usize, length: usize) -> Result<&[u8]> {
    at.checked_add(length)
        .and_then(|end| bytes.get(at..end))
        .context("game file is cut short")
}

pub fn word(bytes: &[u8], at: usize) -> Result<u32> {
    Ok(u32::from_le_bytes(slice(bytes, at, 4)?.try_into()?))
}

pub fn half(bytes: &[u8], at: usize) -> Result<u16> {
    Ok(u16::from_le_bytes(slice(bytes, at, 2)?.try_into()?))
}

pub fn text(bytes: &[u8], at: &mut usize) -> Result<String> {
    let rest = bytes.get(*at..).context("game archive is cut short")?;
    let end = rest
        .iter()
        .position(|byte| *byte == 0)
        .context("game archive is cut short")?;
    *at += end + 1;
    Ok(String::from_utf8_lossy(&rest[..end]).into_owned())
}
