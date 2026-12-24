//! Sounds, as files that browsers can play.
//!
//! The layout follows ValveResourceFormat (MIT), see
//! web/src/cs2/LICENSE.ValveResourceFormat.

use anyhow::{Context, Result, bail, ensure};

use super::bytes::word;
use super::kv3::Kv;
use super::resource::Resource;

/// What a WAV file starts with, before the sound itself.
const HEADER: usize = 44;

struct Sound {
    /// How large each number is, or nothing for MP3.
    bits: Option<u16>,
    rate: u32,
    channels: u16,
    length: usize,
}

/// A sound of the game as MP3 or WAV, whichever it was made from.
pub fn read(file: Vec<u8>) -> Result<Vec<u8>> {
    let file = Resource::open(file)?;
    let sound = if file.named(b"CTRL").is_some() {
        describe(&file.values(b"CTRL")?)?
    } else {
        describe_old(file.version()?, file.named(b"DATA").unwrap_or_default())?
    };
    let data = file.rest().get(..sound.length);
    let data = data.context("a sound is cut short")?;
    match sound.bits {
        Some(bits) => wave(data, sound.rate, sound.channels, bits),
        None => Ok(data.to_vec()),
    }
}

fn describe(control: &Kv) -> Result<Sound> {
    let sound = control.get("m_vSound");
    let number = |name| sound.get(name).index().context("a sound lacks numbers");
    Ok(Sound {
        bits: match sound.get("m_nFormat").text() {
            "MP3" => None,
            "PCM16" => Some(16),
            "PCM8" => Some(8),
            other => bail!("sounds of kind {other} are not known"),
        },
        rate: u32::try_from(number("m_nRate")?)?,
        channels: u16::try_from(number("m_nChannels")?)?,
        length: number("m_nStreamingSize")?,
    })
}

/// The older way, which most sounds from before CS2 still have.
fn describe_old(version: u16, block: &[u8]) -> Result<Sound> {
    ensure!(version == 4, "sounds of version {version} are not known");
    let [low, high, kind, channels] = word(block, 0)?.to_le_bytes();
    Ok(Sound {
        bits: match kind {
            0 => Some(16),
            1 => Some(8),
            2 => None,
            other => bail!("sounds of kind {other} are not known"),
        },
        rate: u32::from(u16::from_le_bytes([low, high])),
        channels: u16::from(channels),
        length: word(block, 28)? as usize,
    })
}

fn wave(data: &[u8], rate: u32, channels: u16, bits: u16) -> Result<Vec<u8>> {
    ensure!(matches!(channels, 1 | 2), "a sound with {channels} sides");
    let each = channels * bits / 8;
    let mut file = Vec::with_capacity(HEADER + data.len());
    file.extend(b"RIFF");
    file.extend(u32::try_from(HEADER - 8 + data.len())?.to_le_bytes());
    file.extend(b"WAVEfmt ");
    file.extend(16_u32.to_le_bytes());
    file.extend(1_u16.to_le_bytes());
    file.extend(channels.to_le_bytes());
    file.extend(rate.to_le_bytes());
    file.extend((rate.saturating_mul(u32::from(each))).to_le_bytes());
    file.extend(each.to_le_bytes());
    file.extend(bits.to_le_bytes());
    file.extend(b"data");
    file.extend(u32::try_from(data.len())?.to_le_bytes());
    file.extend(data);
    Ok(file)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_wave_says_how_long_it_is() {
        let file = wave(&[1, 2, 3, 4], 44100, 2, 16).unwrap();
        assert_eq!(file.len(), HEADER + 4);
        assert_eq!(file[4..8], 40_u32.to_le_bytes());
        assert_eq!(file[28..32], 176_400_u32.to_le_bytes());
        assert_eq!(file[40..], [4, 0, 0, 0, 1, 2, 3, 4]);
    }
}
