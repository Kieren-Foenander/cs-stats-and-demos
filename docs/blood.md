# A Demo parser in Blood

`blood/` holds a second Demo parser, written in [Blood](https://blood-lang.org), a
young language that builds for the terminal and for browsers. It finds the same
Match Facts as the Rust parser, 6 to 10 times as fast, and it reads a Demo in a
browser tab without a server. omarCS does not use it yet: the Rust parser stays the
real one until the owner says otherwise. How to build, try and test it is in
[blood/README.md](../blood/README.md).

All numbers come from one machine: i7-12700 (8 fast cores with two threads each, 4
slow ones, so 20 threads), 31 GB of memory, Linux 7.3, Rust 1.96.0, Blood 0.0.21,
Chromium 159. The Demos were in the page cache and the machine had nothing else to
do. They are medians: of 9 runs with all threads, of 7 with one, of 3 in the browser.

## How fast it is

### In the terminal

`omarcs facts DEMO` in both languages: open a Demo, parse it, build its Match Facts
and the Replay. The time is that of the whole process.

All 20 threads:

| Demo | Rust | CPU | memory | Blood | CPU | memory | time | CPU |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 20 MB | 92 ms | 193 ms | 64 MB | 15 ms | 42 ms | 40 MB | 6.0x | 4.6x |
| 61 MB | 148 ms | 562 ms | 158 MB | 21 ms | 125 ms | 103 MB | 7.0x | 4.5x |
| 129 MB | 292 ms | 1653 ms | 327 MB | 33 ms | 352 ms | 202 MB | 8.8x | 4.7x |
| 229 MB | 473 ms | 2923 ms | 543 MB | 47 ms | 540 ms | 329 MB | 10.1x | 5.4x |
| 378 MB | 700 ms | 5002 ms | 812 MB | 74 ms | 894 ms | 517 MB | 9.5x | 5.6x |

One thread (`RAYON_NUM_THREADS=1`, `BLOOD_THREADS=1`):

| Demo | Rust | memory | Blood | memory | time |
| --- | ---: | ---: | ---: | ---: | ---: |
| 20 MB | 189 ms | 58 MB | 33 ms | 35 MB | 5.8x |
| 61 MB | 499 ms | 151 MB | 87 ms | 91 MB | 5.7x |
| 129 MB | 1051 ms | 314 MB | 184 ms | 181 MB | 5.7x |
| 229 MB | 1847 ms | 521 MB | 301 ms | 313 MB | 6.1x |
| 378 MB | 3039 ms | 788 MB | 516 ms | 497 MB | 5.9x |

All 67 Demos here, 15 GB, take Blood 20.3 seconds on one thread.

### In the browser

The other side is the engine the public website has today (`feat/public-site` at
a4c318e): the Rust code as WASM, in one Worker. It also makes the SHA-256 of the
Demo, which is the id of a match, and the Blood parser does not. So the fair columns
are the ones without it. "First" is the first Demo after the page was opened,
"later" is one after that.

| Demo | Rust today: first | later | without the SHA-256: first | later | Blood, 8 Workers: first | later | 1 Worker: first | later |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 20 MB | 697 ms | 367 ms | 383 ms | 319 ms | 30 ms | 22 ms | 50 ms | 46 ms |
| 61 MB | 1912 ms | 1020 ms | 980 ms | 878 ms | 50 ms | 41 ms | 134 ms | 123 ms |
| 129 MB | 3944 ms | 2130 ms | 2000 ms | 1830 ms | 96 ms | 74 ms | 280 ms | 256 ms |
| 229 MB | 6983 ms | 3885 ms | 3549 ms | 3353 ms | 137 ms | 116 ms | 451 ms | 422 ms |
| 378 MB | 11276 ms | 6270 ms | 5593 ms | 5386 ms | 217 ms | 187 ms | 757 ms | 726 ms |

As multiples, first and later:

| Demo | 8 Workers against all of today's time | 8 Workers against it without the SHA-256 | 1 Worker against the same |
| --- | ---: | ---: | ---: |
| 20 MB | 23x, 17x | 13x, 15x | 7.7x, 7.0x |
| 61 MB | 38x, 25x | 20x, 22x | 7.3x, 7.1x |
| 129 MB | 41x, 29x | 21x, 25x | 7.1x, 7.1x |
| 229 MB | 51x, 34x | 26x, 29x | 7.9x, 7.9x |
| 378 MB | 52x, 33x | 26x, 29x | 7.4x, 7.4x |

The most memory the page's process had, of which Chromium itself takes about 150 MB:

| Demo | Rust: first | later | Blood, 8 Workers | 1 Worker |
| --- | ---: | ---: | ---: | ---: |
| 20 MB | 235 MB | 235 MB | 310 MB | 222 MB |
| 61 MB | 339 MB | 399 MB | 368 MB | 282 MB |
| 129 MB | 574 MB | 689 MB | 523 MB | 397 MB |
| 229 MB | 896 MB | 1291 MB | 705 MB | 563 MB |
| 378 MB | 1315 MB | 1868 MB | 735 MB | 573 MB |

The program itself needs little: 44 MB of WASM memory for the 229 MB Demo in one
Worker, 104 MB in all nine instances with 8 Workers. The Rust engine has the whole
Demo in there, 640 MB.

### On the website

What a visitor waits for ends with the ten players and their numbers, which Rust works
out of the facts. Blood with 8 Workers, then the Rust engine taking the facts, up to
the answer `read_demo` gives today, but without the SHA-256:

| Demo | first | later | against today without the SHA-256 | all in one Worker: first | later |
| --- | ---: | ---: | ---: | ---: | ---: |
| 20 MB | 34 ms | 27 ms | 11x, 12x | 56 ms | 49 ms |
| 61 MB | 73 ms | 52 ms | 13x, 17x | 153 ms | 134 ms |
| 129 MB | 142 ms | 101 ms | 14x, 18x | 316 ms | 277 ms |
| 229 MB | 224 ms | 159 ms | 16x, 21x | 520 ms | 460 ms |
| 378 MB | 342 ms | 260 ms | 16x, 21x | 864 ms | 769 ms |

And the real website, built from a copy of `feat/public-site` with the changes further
down, against the same without them. From choosing the file until the players are
shown, with the SHA-256 and with the copy the browser keeps of the Demo. This is one
run for today and two with Blood, and "later" has the smaller Demos before it:

| Demo | today: first | later | with Blood: first | later | |
| --- | ---: | ---: | ---: | ---: | ---: |
| 20 MB | 732 ms | | 101 ms | | 7x |
| 61 MB | 1950 ms | 1076 ms | 220 ms | 185 ms | 9x, 6x |
| 129 MB | 4063 ms | 2261 ms | 405 ms | 373 ms | 10x, 6x |
| 229 MB | 7084 ms | 4003 ms | 690 ms | 732 ms | 10x, 5x |
| 378 MB | 11514 ms | 6451 ms | 1120 ms | 1102 ms | 10x, 6x |
| 185 MB out of a `.bz2` of 127 MB | 7235 ms | | 2220 ms | | 3x |

That takes more memory than today, because the whole Demo is in the page while eight
Workers read it: at most 800 MB instead of 590 for the 129 MB Demo and 1110 instead of
840 for the 229 MB one. Reading straight from the file, as in the tables above, would
save that for Demos that are not packed.

Parsing is no longer what takes the time there. For the 229 MB Demo it is 170 ms. 240
go to reading the file and keeping a copy, 200 to the SHA-256 and 100 to loading the
facts and working out the numbers. Packed Demos from Valve wait 1.5 seconds for bzip2,
on 8 Workers, which Blood does not change.

## Was 50x reached

No, not in any fair comparison.

- **Terminal, all threads:** it would take 9.5 ms for the 229 MB Demo, and it takes
  47. Only touching every byte of that file takes 8.4 to 9.1 ms on this machine, which
  leaves at most a millisecond for all of the work.
- **Terminal, one thread:** it would take 37 ms, and it takes 301. Touching the bytes
  takes 16 to 18, and the least I can imagine for the rest is 60 to 100.
- **Browser:** 51x and 52x stand in the table, for a first read of the two largest
  Demos. That counts a checksum Blood does not make (and which Chromium makes six
  times slower than it has to, see below), and compares eight Workers with one.
  Without the checksum it is 13x to 29x, and 7x to 8x one Worker against one.
- **The real website:** the whole wait gets 7x to 10x shorter for the first Demo, 5x
  to 6x for later ones and 3x for one that comes packed from Valve.
- **Opening a match again:** the facts of the 229 MB Demo are a file of 72 MB, which
  Rust loads in 27 ms on one thread instead of parsing for 1847. That is 68x, but it
  is not parsing.

## Is it correct

`blood-compare` runs the real Rust parser and writes its Match Facts and the Replay
as a file of 242 columns. The Blood parser writes the same file. `facts-compare
check` compares every value bit by bit, without any tolerance, not for floats either.

- **All 67 Demos on this machine** (15.0 GB, 20 to 378 MB, seven maps, from before
  and after the change of format below): 1,333,859,836 values, 0 differ. The WASM
  module gives the same files byte for byte, both when it reads the Demo from a file
  and when it is given the bytes.
- **In Chromium** with 8 Workers, six Demos up to the largest: the same bytes. In
  Firefox four of them.
- **What the website makes of it:** the Rust engine gives the same 14 answers for
  five Demos, 10 MB of JSON, whether it parsed the Demo or was given Blood's facts.
  And the real website keeps the same reports and insights of five matches, 960 KB,
  with either parser, also for Demos packed with bzip2, gzip or Zstandard.
- **Made-up Demos:** `demo/made_up.blood` writes whole Demos from a number, with the
  habits of real ones. Rust and Blood read 400 of them the same, and the package's
  tests compare the fast ways through some with the plain one.
- **Does the test notice mistakes:** I put 23 mistakes into the fast ways, one at a
  time. It finds 22, and the last one changes nothing.
- **Damaged Demos:** 260 broken copies. Both parsers refuse them or find the same
  facts, but for one: Rust refuses it for a damaged message of which Blood reads only
  a part. After each of 540 more, the browser's reader read the next good Demo as it
  should. That was tried in Node, and in Chromium with a few.

Two rules that were not obvious: a full packet lists only the entries of string
tables that changed since the one before, so a part needs the tables of the whole
Demo. And the Rust parser leaves out a frame that reaches the end of the file.

## What is possible

The hard floor is reading the file at all. A small C program that touches every
cache line of the 229 MB Demo, in the page cache, and does nothing else:

| Threads | first touch | again |
| ---: | ---: | ---: |
| 1 | 16.0 to 17.7 ms | 10.8 ms |
| 2 | 11.2 ms | |
| 4 | 9.1 ms | |
| 8 to 20 | 8.4 to 9.1 ms | 7.7 to 8.5 ms |

This memory gives 27 to 30 GB/s however many threads ask. Chromium hands files to
Workers at about 5 GB/s, so there the floor is 42 to 47 ms.

The best I could imagine for the work itself was 70 to 115 ms on one thread: the
bytes 12 to 17, Snappy 10 to 20, the entities 45 to 70, the rest 5 to 10. It takes
301. The difference is mostly waiting: where an update starts is only known once the
one before has been read, so the processor cannot work ahead. An ordinary update
takes about 36 ns, 170 cycles.

How the 229 MB Demo does with more threads:

| Threads | 1 | 2 | 4 | 6 | 8 | 12 | 16 | 20 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| time | 303 ms | 162 ms | 90 ms | 67 ms | 58 ms | 52 ms | 49 ms | 49 ms |
| CPU | 301 ms | 308 ms | 314 ms | 324 ms | 336 ms | 398 ms | 482 ms | 539 ms |

It is 6.2x at best for three reasons. There are 12 cores behind the 20 threads, and
only 8 fast ones: with all of them busy a part takes 15 ms instead of 7. The Demo has
37 parts, so 20 threads do two rounds and wait for the last. And starting, joining
the parts and giving back the memory take 12 ms, most of it on one thread.

## Where the time goes

The 229 MB Demo has:

- 138,012 packets, 226.7 MB packed with Snappy, 233.6 MB unpacked, 36 full packets.
- 140.5 MB of user commands, 60 %. Nothing in omarCS reads them, but they come first
  in nearly every packet, so Snappy has to get through them.
- 83.5 MB of entity updates: 3.6 million of them with 24.8 million values. 16.7
  million of those are single bytes in lists nobody reads, the poses of players and
  chickens. Their number has to be known all the same, to find what comes after.
- 1,380,120 rows of a player on a tick, and 72 MB of facts in the end.

On one thread, 40 to 46 % goes to the loop for ordinary updates, 17 to 22 % to
Snappy, 6 to 7 % to the updates that are not ordinary, 5 % to taking packets apart,
and the rest is spread thinly.

Blood itself is not faster: Snappy and a plain bit reader were equal in both
languages (see [performance.md](performance.md)). All of this comes from doing
different work.

## How it works

**Parts.** The game writes a full packet every 3840 ticks. It lists everything there
is once more, so a Demo can be read from there without what came before, but for the
string tables. The parts between them are read side by side. `hunt.blood` finds the
full packets with 9 to 160 looks into the file, guessing by the number of the tick,
instead of going from frame to frame. If a part does not end where the next one
starts, the guess was wrong and the Demo is walked through after all.

**Snappy.** `unpack.blood` takes two elements at a time, without asking which kind
comes next, because in a Demo they take turns.

**Strides.** An update first says which values it has, as a string of path
operations, and then gives them. The same strings come up again and again. A stride
is such a string, up to 56 bits of it, worked out once: where it leads, which of its
values somebody needs, how many bits the others take. From then on it is found by its
bits, and the values nobody needs are passed over as one sum. Lists nobody reads are
one step, however long.

**The quick loop.** `quick.blood` reads ordinary updates with that. It calls nothing
and leaves alone whatever is unusual. `segment.blood` does the unusual ones, and has a
plain way through every update, which the tests compare with.

**Rows.** The rows of players on ticks are by far the most there is. Each part writes
them as finished columns. Whoever joins the parts only says which rows lie in rounds.

The parser takes a Demo as bytes in memory. It needs no memory-mapped file, no
threads and nothing that only x86 has, so the same source is the module for browsers.

**What November 2026 changed.** Up to 12 November the poses were lists of varints,
from 14 November they are lists of bytes. 49 of the 67 Demos here are of the older
kind. The Demo I measured with first was a new one, and the others were only 3.5x as
fast as Rust until those lists had a quick way as well.

## In the browser

The page has one instance of the module that finds the parts and joins them. Each
Worker has another, reads its parts from the file itself and sends back lists. They
share no memory, so the page needs no special headers.

The 229 MB Demo by the number of Workers:

| Workers | first | later | memory |
| --- | ---: | ---: | ---: |
| none, all in the calling thread | 437 ms | 405 ms | 584 MB |
| 1 | 451 ms | 422 ms | 563 MB |
| 2 | 258 ms | 236 ms | 577 MB |
| 4 | 173 ms | 149 ms | 660 MB |
| 6 | 146 ms | 123 ms | 683 MB |
| 8 | 137 ms | 116 ms | 705 MB |
| 12 | 136 ms | 113 ms | 748 MB |

**Threads or Workers.** Several Workers with a part each. Threads would need
cross-origin isolation headers on the whole site, and Blood cannot make them for WASM
anyway. They would save little: all that parts share is how the Demo is written and
40 KB of string tables, which each Worker gets once. More than 8 gain nothing.

**Warming up.** V8 compiles the parts of a module well only once they are used a lot.
So the reader makes up a small Demo and reads it while the visitor looks for the file.
That takes 60 ms, and the first read of the 229 MB Demo takes 140 ms instead of 171.

**Demos in memory.** A packed Demo is in memory once it is unpacked. `read` takes a
list of its pieces: 149 ms, later 130. Through a `Blob` made of them it took 393, and
the second Demo failed with `NotReadableError`: the Workers still held the one before,
and Chromium has only so much room for them.

**Other browsers.** Firefox 162 runs the same files without a change and finds the same
facts in Demos of 20 to 378 MB. The 229 MB one takes 134 ms with 8 Workers, later 124,
and 543 and 495 in one thread. Today's engine takes 4.3 and 4.0 seconds there. The
shell of WebKitGTK 2.54 finds the same facts too, in 477 ms in one thread. A real
Safari has not been tried.

**Cloudflare.** Their Workers have 128 MB of memory for everything, and a limit on
CPU time. A Demo and its facts do not fit, so it belongs in the visitor's browser,
with Containers for those who cannot. Nothing was deployed.

## What the website needs to use it

The website works without Blood, and one thing there can be had at once:

**Hash in pieces.** Chromium runs a function in a quickly compiled version first, and
only a later call gets the good one. The SHA-256 of a whole Demo is a single call, so
all of it runs in the slow one: 3.4 seconds for 229 MB instead of 0.5. With this in
`browser.rs`, today's first read takes 4.1 seconds instead of 7.0, and the ids stay
the same (Firefox does not have the problem):

```rust
let mut hasher = Sha256::new();
for piece in demo.chunks(1 << 16) {
    hasher.update(piece);
}
let checksum = format!("{:x}", hasher.finalize());
```

To use the Blood parser, `feat/blood` can be merged into `feat/public-site` without
conflicts. All of the following was done in a copy of that, built and tried as above.
Nothing of it is on either branch:

1. `columns.rs` and `load.rs` move from `blood-compare/src` to `crates/omarcs/src`. The
   crate is a library there, so `blood-compare` can use it instead of linking files. It
   has to: the site's branch has modules those links do not know.
2. `read` in `browser.rs` is cut in two behind `MatchFacts::from_output`. The second
   half, here `opened`, gets another way in, and Demos packed with gzip or Zstandard a
   way to be unpacked first:

   ```rust
   unpacked => |file| whole(file).map(Answer::Bytes);
   read_facts => |given| {
       OPEN.set(None);
       let (checksum, file) = given.split_at_checked(64).context("no facts")?;
       let facts = load::facts(&Columns::read(file)?)?;
       let checksum = std::str::from_utf8(checksum)?.to_owned();
       drop(given);
       opened(checksum, facts).map(Answer::Json)
   };
   ```

3. `engine.js` gets a method next to `read` that writes the checksum and the pieces of
   the facts behind each other into `exports.room(size)` and calls `read_facts`.
4. `library.js` puts what `unpack` gives into one `Uint8Array`, and reads that:

   ```js
   const { pieces } = await parser.read([whole]);
   return engine.facts(hex(await crypto.subtle.digest("SHA-256", whole)), pieces);
   ```

   The id is the same as today. Hashing beside the parsing gains nothing: Chromium's
   `digest` holds up the Worker that calls it.
5. `worker.js` starts the parser once a page asks for matches, so that it is warm when a
   file comes: `DemoReader.start(fetch("/parser.wasm"), { script: "/parts.js" })`. That
   script is a file with one line, which imports `blood/browser/worker.js`, and
   `build.mjs` has to bundle it and copy the module.

What would help next is to show the players before the copy is kept and the SHA-256 is
made. Then they would be there after about 250 ms instead of 690. For that the id has
to come later than the players.

Two limits stay: a Demo of 4 GB or more is refused, and a Demo can only be read once
all of it is there, because every part needs the string tables of the last full packet.

## What stays in Rust

Ported is the way from a Demo to its Match Facts and the Replay, all 242 columns.

Not ported are the Match Report, Insights, Highlights, line of sight, the server,
Steam, the MCP server and the Movie renderer. They start from Match Facts, which Rust
loads in 27 ms, so a faster parser helps them without a port. In the browser the
numbers of all ten players take 20 ms. In the terminal `omarcs coach` works out the
full Insights of the 229 MB Demo in 2.7 seconds, of which only 0.5 are parsing. bzip2
stays in Rust as well: Blood has no package for it.

## What is wrong with Blood

It is a pre-alpha that changes a lot, so the version is pinned. I met no program that
it compiled wrongly. What cost time:

- `compress` of its Snappy package does not link for WASM (`__udivti3` is missing), and
  the message does not say who needs it. The same package takes a slow path at the end
  of every block. So `pen.blood` and `unpack.blood` have their own.
- There are no threads or shared memory for WASM, no bzip2, no way to put a file into a
  program.
- Loops with a check for each element stay scalar. Copying with a constant length, or
  the SIMD types, are the way around it.
- There is no unchecked access, no prefetch and none of the bit instructions `pdep` and
  `pext`.
- A program that stops in WASM only says `unreachable`. It cannot be used again then,
  so the reader starts new instances.
- Room that JavaScript hands over must hold valid `bool`s even if it is only written.
- Names in two files of one namespace clash even if they are private.
- `[solve] unsupported generics` can mean that a service of the system is used outside
  of the entry point.
- Two builds of one package at the same time do not work: one gives up.
- A fresh install needs `pkg fetch` before the first build. `tools/blood.sh install`
  does that.

## What did not help

- Guessing that the next update is for the next entity.
- Reading ahead from the file with more streams or more Workers in Chromium: each
  stream costs a new pipe of shared memory.
- Handing the next part to a Worker before it asks: 1 %.
- Making the SHA-256 beside the parsing.

What might still help: two parts taking turns in one thread, so that the processor has
something to do while it waits. That could be 20 % on one thread and nothing with all
of them, because there two threads share a core already.
