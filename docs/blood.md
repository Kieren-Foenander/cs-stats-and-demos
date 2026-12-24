# A Demo parser in Blood

`blood/` holds a second Demo parser, written in [Blood](https://blood-lang.org).
It must give the same Match Facts as the Rust one, parse much faster, and build to
WASM so that a browser tab can read a Demo without a server. The Rust code stays
the real one until the owner says otherwise.

This page keeps the numbers. Every number was measured on one machine: i7-12700
(8 fast cores with two threads each, 4 slow cores, 20 threads), 31 GB of memory,
Linux 7.3, Blood 0.0.21, Rust 1.96.0. Demos were in the page cache.

## What "50x" is measured against

`omarcs facts DEMO` in Rust: parse a Demo and build its Match Facts, which is what
everything else in omarCS starts from. Medians of 7 runs with all threads and 3
runs with one (`RAYON_NUM_THREADS=1`), other load between 2.8 and 4.2:

| Demo | all threads: wall | CPU | peak memory | one thread: wall | peak |
| --- | ---: | ---: | ---: | ---: | ---: |
| 20 MB | 128 ms | 249 ms | 64 MB | 185 ms | 58 MB |
| 61 MB | 176 ms | 628 ms | 157 MB | 513 ms | 151 MB |
| 129 MB | 311 ms | 1723 ms | 327 MB | 1107 ms | 313 MB |
| 229 MB | 518 ms | 3055 ms | 542 MB | 1910 ms | 518 MB |
| 378 MB | 728 ms | 5004 ms | 814 MB | 3112 ms | 796 MB |

The full Insights of the 229 MB Demo (`omarcs coach`) take 2695 ms of wall time,
5096 ms of CPU time and 810 MB.

So 50x means 10.4 ms with all threads, or 38 ms with one, for 229 MB.

## Where the time can go

The 229 MB Demo, counted with `omarcs stat` and `omarcs probe` in Blood:

- 138,012 packets, 226.7 MB packed with Snappy, 233.6 MB unpacked, 36 full packets.
- User commands are 140.5 MB of that, 60 %. Nothing in omarCS reads them.
- Entity updates are 83.5 MB: 3.6 million updates with 24.8 million values. The
  field paths take 221 million bits, the values 340 million.
- 16.7 million of the values are single bytes in three lists that nobody reads
  (two of a player's body, one of a chicken's).
- Sounds, game events and shots are 2.4 MB together.

Every value has to be passed one after the other, because nothing in the stream
says where the next entity starts. That is the part that cannot be skipped.

Snappy cannot stop early either: the user commands come first in nearly every
packet and the entities last. Its cost is the number of its pieces (about 65 in a
packet, 9 million in the Demo), not the bytes.

## What is possible

First estimate, before writing the fast parts. One thread, 229 MB:

| Part | at best |
| --- | ---: |
| bringing 229 MB from memory | 12 ms |
| Snappy, 9 million pieces of 8 to 12 cycles | 15 to 23 ms |
| 24.8 million values in 3.6 million updates | 25 to 50 ms |
| a row for every player and tick, events, sounds | 5 to 10 ms |
| together | 60 to 95 ms |

That is 20x to 32x against Rust on one thread, so 50x is out of reach there. With
all threads the machine does the work of about 12 to 14 fast cores, and a Demo can
be cut at its full packets. 60 to 95 ms of work is then 5 to 8 ms, plus starting
the threads and joining the parts. 50x is possible with all threads, but only if
the whole parse costs less than about 100 ms of CPU time.

The language does not help by itself: Snappy and a plain bit reader were equal in
Rust and Blood (see [performance.md](performance.md)). All of the gain has to come
from doing different work.

## Plan

1. A complete and simple parser, checked against Rust value by value.
2. The Rust facts written to a file of columns, the same from Blood, and a tool
   that compares every value.
3. Then speed, with step 2 as the gate after every change: a decoder that knows
   for every field how to pass over it, an own Snappy, no memory allocated per
   tick, parts cut at full packets on all cores, frames found from many places at
   once.
4. The same source as WASM, in a Worker, with a small page.
5. The rest of the processing, as far as it makes sense.
