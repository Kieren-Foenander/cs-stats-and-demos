//! Parallel bzip2 decompression.
//!
//! Valve ships replays as one bzip2 stream, which normally unpacks on a single
//! core and takes far longer than parsing the Demo. bzip2 blocks are
//! independent, so each one is wrapped as its own small stream and decoded on
//! its own thread. libbz2 still verifies every block checksum, and the stream
//! checksum is verified here. Anything unusual is reported as `None` so the
//! caller can fall back to ordinary sequential decoding.

use std::io::{Read, Write};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::thread;

use anyhow::{Result, bail};
use bzip2::read::BzDecoder;

const BLOCK_MAGIC: u64 = 0x3141_5926_5359;
const END_MAGIC: u64 = 0x1772_4538_5090;
const MAGIC_MASK: u64 = (1 << 48) - 1;
/// Blocks decoded before their output is written, per thread.
const BATCH_PER_THREAD: usize = 4;

/// Decodes `input` into `output`. Returns `None` when nothing was written
/// because the input is not one plain bzip2 stream.
pub fn decompress(
    input: &[u8],
    maximum: u64,
    output: &mut impl Write,
    mut allowed: impl FnMut() -> bool,
) -> Result<Option<u64>> {
    let threads = thread::available_parallelism().map_or(1, |count| count.get().min(16));
    let Some(stream) = Stream::locate(input, threads) else {
        return Ok(None);
    };
    let mut written = 0_u64;
    let mut checksum = 0_u32;
    for batch in stream.blocks.chunks(threads * BATCH_PER_THREAD) {
        if !allowed() {
            bail!("decompression stopped");
        }
        for (block, decoded) in batch
            .iter()
            .zip(decode_batch(input, stream.level, batch, threads))
        {
            let Some(decoded) = decoded else {
                if written == 0 {
                    return Ok(None);
                }
                bail!("replay contains a damaged bzip2 block");
            };
            written += decoded.len() as u64;
            if written > maximum {
                bail!("Replay exceeds the decompressed size limit");
            }
            checksum = checksum.rotate_left(1) ^ block.checksum;
            output.write_all(&decoded)?;
        }
    }
    if checksum != stream.checksum {
        bail!("replay failed its bzip2 checksum");
    }
    Ok(Some(written))
}

/// Decodes the blocks that start in the first `own` bytes of a piece out of a
/// packed file, so that the workers of a browser can share one. The last of
/// them ends after those, so the piece goes on for the length of a block, or to
/// the end of the file.
pub fn blocks(piece: &[u8], own: usize) -> Result<Vec<u8>> {
    let markers = scan(piece, 0, piece.len());
    let mut decoded = Vec::new();
    let mut next = 0;
    while let Some(&(start, magic)) = markers.get(next) {
        if start >= own * 8 {
            break;
        }
        next += 1;
        if magic == END_MAGIC {
            continue;
        }
        // What looks like the next marker may be part of the block by chance.
        let found = (next..markers.len().min(next + 3)).find_map(|index| {
            let block = Block {
                start,
                end: markers[index].0,
                checksum: read_bits(piece, start + 48, 32) as u32,
            };
            // A block says itself whether it is damaged, and any level has room for it at 9.
            Some((index, decode_block(piece, b'9', &block)?))
        });
        let Some((after, block)) = found else {
            bail!("a part of the packed file is damaged");
        };
        decoded.extend(block);
        next = after;
    }
    Ok(decoded)
}

struct Block {
    start: usize,
    end: usize,
    checksum: u32,
}

struct Stream {
    level: u8,
    blocks: Vec<Block>,
    checksum: u32,
}

impl Stream {
    fn locate(input: &[u8], threads: usize) -> Option<Self> {
        let level = *input.get(3)?;
        if !input.starts_with(b"BZh") || !(b'1'..=b'9').contains(&level) {
            return None;
        }
        let markers = find_markers(input, threads);
        let (&(end, last), starts) = markers.split_last()?;
        // One stream: blocks from the header onwards, then its only end marker.
        if last != END_MAGIC
            || starts.first()? != &(32, BLOCK_MAGIC)
            || starts.iter().any(|&(_, magic)| magic != BLOCK_MAGIC)
            || (end + 80).div_ceil(8) != input.len()
        {
            return None;
        }
        let blocks = starts
            .iter()
            .enumerate()
            .map(|(index, &(start, _))| Block {
                start,
                end: starts.get(index + 1).map_or(end, |&(next, _)| next),
                checksum: read_bits(input, start + 48, 32) as u32,
            })
            .collect();
        Some(Self {
            level,
            blocks,
            checksum: read_bits(input, end + 48, 32) as u32,
        })
    }
}

/// Bit positions of every block and end marker, in order.
fn find_markers(input: &[u8], threads: usize) -> Vec<(usize, u64)> {
    let size = input.len().div_ceil(threads).max(64);
    thread::scope(|scope| {
        let workers = (0..input.len().div_ceil(size))
            .map(|part| scope.spawn(move || scan(input, part * size, (part + 1) * size)))
            .collect::<Vec<_>>();
        workers
            .into_iter()
            .flat_map(|worker| worker.join().expect("bzip2 scan"))
            .collect()
    })
}

/// Markers whose final byte lies in `from..to`.
fn scan(input: &[u8], from: usize, to: usize) -> Vec<(usize, u64)> {
    let mut found = Vec::new();
    let mut window = input[from.saturating_sub(7)..from]
        .iter()
        .fold(0_u64, |window, &byte| (window << 8) | u64::from(byte));
    for (index, &byte) in input[from..to.min(input.len())].iter().enumerate() {
        window = (window << 8) | u64::from(byte);
        let bits = (from + index + 1) * 8;
        for shift in (0..8).rev() {
            let value = (window >> shift) & MAGIC_MASK;
            if (value == BLOCK_MAGIC || value == END_MAGIC) && bits >= 48 + shift {
                found.push((bits - shift - 48, value));
            }
        }
    }
    found
}

fn decode_batch(input: &[u8], level: u8, blocks: &[Block], threads: usize) -> Vec<Option<Vec<u8>>> {
    let next = AtomicUsize::new(0);
    let mut decoded = thread::scope(|scope| {
        let workers = (0..threads.min(blocks.len()))
            .map(|_| {
                scope.spawn(|| {
                    let mut done = Vec::new();
                    loop {
                        let index = next.fetch_add(1, Ordering::Relaxed);
                        let Some(block) = blocks.get(index) else {
                            return done;
                        };
                        done.push((index, decode_block(input, level, block)));
                    }
                })
            })
            .collect::<Vec<_>>();
        workers
            .into_iter()
            .flat_map(|worker| worker.join().expect("bzip2 block"))
            .collect::<Vec<_>>()
    });
    decoded.sort_by_key(|(index, _)| *index);
    decoded.into_iter().map(|(_, block)| block).collect()
}

fn decode_block(input: &[u8], level: u8, block: &Block) -> Option<Vec<u8>> {
    let mut stream = BitWriter::new((block.end - block.start) / 8 + 32);
    stream.bytes.extend([b'B', b'Z', b'h', level]);
    let mut position = block.start;
    while position < block.end {
        let count = (block.end - position).min(32);
        stream.push(read_bits(input, position, count), count);
        position += count;
    }
    stream.push(END_MAGIC, 48);
    // A one-block stream has the block's own checksum.
    stream.push(u64::from(block.checksum), 32);
    let mut output = Vec::with_capacity(usize::from(level - b'0') * 100_000);
    BzDecoder::new(stream.finish().as_slice())
        .read_to_end(&mut output)
        .ok()?;
    Some(output)
}

/// Up to 48 bits starting at a bit position, most significant first.
fn read_bits(input: &[u8], position: usize, count: usize) -> u64 {
    let first = position / 8;
    let mut buffer = [0_u8; 8];
    let available = input.len().saturating_sub(first).min(8);
    buffer[..available].copy_from_slice(&input[first..first + available]);
    (u64::from_be_bytes(buffer) << (position % 8)) >> (64 - count)
}

struct BitWriter {
    bytes: Vec<u8>,
    pending: u64,
    bits: usize,
}

impl BitWriter {
    fn new(capacity: usize) -> Self {
        Self {
            bytes: Vec::with_capacity(capacity),
            pending: 0,
            bits: 0,
        }
    }

    fn push(&mut self, value: u64, count: usize) {
        self.pending = (self.pending << count) | value;
        self.bits += count;
        while self.bits >= 8 {
            self.bits -= 8;
            self.bytes.push((self.pending >> self.bits) as u8);
        }
        self.pending &= (1 << self.bits) - 1;
    }

    fn finish(mut self) -> Vec<u8> {
        if self.bits > 0 {
            self.bytes.push((self.pending << (8 - self.bits)) as u8);
        }
        self.bytes
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use bzip2::{Compression, write::BzEncoder};

    fn sample(length: usize) -> Vec<u8> {
        let mut state = 7_u32;
        (0..length)
            .map(|index| {
                state = state.wrapping_mul(1_103_515_245).wrapping_add(12_345);
                if index % 3 == 0 {
                    (state >> 16) as u8
                } else {
                    (index / 97) as u8
                }
            })
            .collect()
    }

    fn compress(contents: &[u8], level: u32) -> Vec<u8> {
        let mut encoder = BzEncoder::new(Vec::new(), Compression::new(level));
        encoder.write_all(contents).unwrap();
        encoder.finish().unwrap()
    }

    fn run(input: &[u8], maximum: u64) -> Result<Option<Vec<u8>>> {
        let mut output = Vec::new();
        Ok(decompress(input, maximum, &mut output, || true)?.map(|_| output))
    }

    #[test]
    fn matches_the_original_across_block_boundaries() {
        for (length, level) in [(1, 9), (99_999, 1), (1_234_567, 1), (2_500_000, 9)] {
            let contents = sample(length);
            let output = run(&compress(&contents, level), u64::MAX).unwrap().unwrap();
            assert!(output == contents, "length {length} level {level}");
        }
    }

    #[test]
    fn hands_unusual_streams_back_to_the_sequential_decoder() {
        let mut two = compress(b"first", 9);
        two.extend(compress(b"second", 9));
        assert!(run(&two, u64::MAX).unwrap().is_none());
        assert!(run(b"BZh9 not really", u64::MAX).unwrap().is_none());
        assert!(run(&compress(b"", 9), u64::MAX).unwrap().is_none());
    }

    #[test]
    fn enforces_the_size_limit_and_checksums() {
        let archive = compress(&sample(500_000), 1);
        assert!(run(&archive, 1000).is_err());
        let mut damaged = archive.clone();
        let last = damaged.len() - 3;
        damaged[last] ^= 0xff;
        assert!(run(&damaged, u64::MAX).is_err());
    }

    #[test]
    fn pieces_of_a_file_together_are_all_of_it() {
        let contents = sample(3_500_000);
        // Two files in one, as programs that pack on several cores leave them.
        let mut packed = compress(&contents, 9);
        packed.extend(compress(b"more", 1));
        for own in [150_000, 1_000_000, packed.len()] {
            let mut together = Vec::new();
            for from in (0..packed.len()).step_by(own) {
                let end = packed.len().min(from + own + 1_200_000);
                let own = own.min(packed.len() - from);
                together.extend(blocks(&packed[from..end], own).unwrap());
            }
            assert!(
                together == [&contents[..], b"more"].concat(),
                "in pieces of {own}"
            );
        }
        assert!(blocks(&packed[..packed.len() / 2], packed.len()).is_err());
        let middle = packed.len() / 2;
        packed[middle] ^= 4;
        assert!(blocks(&packed, packed.len()).is_err());
    }
}
