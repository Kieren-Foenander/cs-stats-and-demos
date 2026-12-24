# The Demo parser in Blood

Reads a CS2 Demo and finds the same Match Facts as the Rust parser, natively or in
a browser tab without a server. [docs/blood.md](../docs/blood.md) has the
measurements, how it works and what is missing. The Rust parser stays the one
omarCS uses.

| Folder | What it holds |
| --- | --- |
| `demo/` | the Demo format: frames, Snappy, string tables, entities, events |
| `facts/` | Match Facts and Replay out of what the parts of a Demo gave, and the file of columns |
| `browser/` | what the WASM module offers, and the scripts around it |
| `cli/` | the program for the terminal |
| `tools/` | building, comparing and measuring |

## Build

Blood is young and changes a lot, so this needs exactly version 0.0.21. The script
puts it into `~/.cache/omarcs-blood` (or `$OMARCS_BLOOD`) and touches nothing else.
It needs Linux on x86-64, `curl` and `clang`.

```bash
tools/blood.sh install
tools/blood.sh native /tmp/omarcs
tools/blood.sh wasm /tmp/omarcs.wasm
```

`omarcs facts DEMO` reads a Demo and says how long that took, `omarcs facts DEMO
OUT` also writes the facts. `BLOOD_THREADS=1` keeps it to one thread. `stat`,
`probe`, `parts`, `read` and `trace` show what a Demo is made of. `omarcs make-up
OUT SEED TICKS` writes a Demo that nobody played.

## Try it in the browser

The page is plain files. Any web server will do, but it has to say
`application/wasm` for the module:

```bash
mkdir /tmp/page && cp browser/*.js browser/index.html /tmp/page
tools/blood.sh wasm /tmp/page/omarcs.wasm
python3 -m http.server --directory /tmp/page 8000 --bind 127.0.0.1
```

Open <http://127.0.0.1:8000> and drop a `.dem` file. `?workers=1` picks how many
Workers read it, up to 8 if nothing is said. The page needs no special headers.
Before the first file it warms up with a made-up Demo; `?cold` leaves that out.
`?held` takes the file into memory first, like a Demo that had to be unpacked.

To use the reader elsewhere:

```js
import { DemoReader } from "./demo.js";
import { columns } from "./facts.js";

const reader = await DemoReader.start(fetch("omarcs.wasm"));
const { pieces } = await reader.read(file);   // a File or Blob
const facts = columns(pieces);                // facts["kills.tick"], …
reader.stop();
```

`start` takes `{ workers, script, warm }` as well: how many Workers there are, where
`worker.js` went if a bundler has moved it, and whether to warm up.

`pieces` behind each other are a file of facts. `load.rs` in `blood-compare` makes
the Match Facts of the Rust code out of them. For a Demo that is in memory, give
`read` a list of its bytes, not a `Blob` made of them.

## Test

```bash
tools/blood.sh test
```

That needs no Demo: `demo/made_up.blood` makes some up, and one of the tests
compares the fast ways through them with the plain one. Whether the facts are right
is shown by comparing them with those of the Rust parser, value by value and without
any tolerance:

```bash
(cd ../blood-compare && cargo build --release)
tools/compare.sh ../blood-compare/target/release/facts-compare \
  /tmp/omarcs /tmp/omarcs.wasm ~/.local/share/omarcs/demos/*.dem
```

Run it after every change to `demo/` or `facts/`. `tools/damage.py DEMO FOLDER`
makes broken copies of a Demo, for which the parsers have to agree as well.

## Measure

```bash
tools/measure.py --runs 9 --warm DEMO -- /tmp/omarcs facts DEMO
node tools/wasm.mjs /tmp/omarcs.wasm DEMO [FACTS]
node tools/chromium.mjs --runs 3 --again 5 --query workers=8 /tmp/page DEMO
```

The last one opens the page in a headless Chromium and gives it the file the way a
visitor would. With `--facts FOLDER` it also compares what the page found with the
files of `facts-compare dump`.
