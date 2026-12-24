// Reads a Demo with the browser's program in Node, on one thread. With a file of
// facts it compares them, and reads the Demo once more out of memory, like one
// that had to be unpacked.
//
//     node tools/wasm.mjs omarcs.wasm DEMO [FACTS]
import { openAsBlob } from "node:fs";
import { readFile } from "node:fs/promises";
import { DemoReader } from "../browser/demo.js";

const PIECE = 5_000_000;
const [module, demo, facts] = process.argv.slice(2);
const reader = await DemoReader.start(await WebAssembly.compile(await readFile(module)), { workers: 0, warm: false });
const started = performance.now();
const { pieces, parts } = await reader.read(await openAsBlob(demo));
const took = performance.now() - started;
const found = Buffer.concat(pieces);
let same = "";
if (facts) {
  const bytes = await readFile(demo);
  const held = Array.from({ length: Math.ceil(bytes.length / PIECE) }, (_, i) => bytes.subarray(i * PIECE, (i + 1) * PIECE));
  const again = Buffer.concat((await reader.read(held)).pieces);
  const known = await readFile(facts);
  same = !found.equals(known) ? "DIFFERENT from the file, " : !again.equals(known) ? "DIFFERENT when read out of memory, " : "same as the file, ";
}
console.log(`${same}${parts} parts, ${took.toFixed(0)} ms, ${found.length} bytes of facts, ${(reader.lead.memory.byteLength / 1e6).toFixed(0)} MB of program memory`);
process.exitCode = same.startsWith("DIFF") ? 1 : 0;
