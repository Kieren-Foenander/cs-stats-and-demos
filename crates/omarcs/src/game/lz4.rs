//! The packing the game uses most.

use anyhow::{Context, Result, bail};

use super::bytes::slice;

/// Unpacks one block onto the end of `to`, which it may refer back to only
/// from where it starts itself.
pub fn unpack(from: &[u8], size: usize, to: &mut Vec<u8>) -> Result<()> {
    let start = to.len();
    unpack_after(from, start, to)?;
    if to.len() - start != size {
        bail!("packed data is damaged");
    }
    Ok(())
}

/// The same for a block of unknown size that may refer back as far as `floor`.
pub fn unpack_after(from: &[u8], floor: usize, to: &mut Vec<u8>) -> Result<()> {
    let mut at = 0;
    let next = |at: &mut usize| -> Result<usize> {
        let value = *from.get(*at).context("packed data is cut short")?;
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
        if back == 0 || back > to.len() - floor {
            bail!("packed data is damaged");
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
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn damaged_blocks_are_refused() {
        let mut to = Vec::new();
        assert!(unpack(&[0x10, 7, 9, 0], 32, &mut to).is_err());
    }

    #[test]
    fn later_blocks_may_refer_to_earlier_ones() {
        let mut to = vec![1, 2, 3, 4, 5];
        unpack_after(&[0x01, 5, 0], 0, &mut to).unwrap();
        assert_eq!(to, [1, 2, 3, 4, 5, 1, 2, 3, 4, 5]);
        assert!(unpack_after(&[0x01, 11, 0], 0, &mut to).is_err());
    }
}
