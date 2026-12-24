// Reads a Demo with the browser's program in Node, on one thread, and compares
// the facts with a file of them.
//
//     node tools/wasm.mjs omarcs.wasm DEMO [FACTS]
import { openAsBlob } from "node:fs";
import { readFile } from "node:fs/promises";
import { DemoReader } from "../browser/demo.js";

const [module, demo, facts] = process.argv.slice(2);
const reader = await DemoReader.start(await WebAssembly.compile(await readFile(module)), { workers: 0, warm: false });
const started = performance.now();
const { pieces, parts } = await reader.read(await openAsBlob(demo));
const took = performance.now() - started;
const found = Buffer.concat(pieces);
const same = facts ? (found.equals(await readFile(facts)) ? "same as" : "DIFFERENT from") + " the file, " : "";
console.log(`${same}${parts} parts, ${took.toFixed(0)} ms, ${found.length} bytes of facts, ${(reader.lead.memory.byteLength / 1e6).toFixed(0)} MB of program memory`);
process.exitCode = same.startsWith("DIFF") ? 1 : 0;
