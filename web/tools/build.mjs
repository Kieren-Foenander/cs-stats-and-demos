// Builds the website: `bun tools/build.mjs` for the desktop app, and
// `bun tools/build.mjs public` for the one anybody can open. The public one also
// needs the engine (cargo build --release --lib --target wasm32-wasip1, or
// OMARCS_WASM), the parser (blood/tools/blood.sh wasm target/parser.wasm, or
// OMARCS_PARSER) and what tools/hosted.mjs made.
import { cp, mkdir, rm } from "node:fs/promises";

const forAll = process.argv[2] === "public";
const root = new URL("..", import.meta.url).pathname;
const dist = `${root}${forAll ? "dist-public" : "dist"}`;
await rm(dist, { recursive: true, force: true });
await mkdir(dist);

async function bundle(...entrypoints) {
  const result = await Bun.build({ entrypoints: entrypoints.map((name) => `${root}src/${name}`), outdir: dist, naming: "[name].[ext]", minify: true });
  if (result.success) return;
  for (const log of result.logs) console.error(log);
  process.exit(1);
}

// Later files build on earlier ones, so the order matters.
const STYLES = ["base", "shell", "films", "home", "match", "coach", "steam", "viewer", "replay", "duel", "sound", ...(forAll ? ["public"] : [])];
const sheets = await Promise.all(STYLES.map((name) => Bun.file(`${root}src/styles/${name}.css`).text()));
await Bun.write(`${dist}/style.css`, sheets.join("\n"));
await cp(`${root}src/fonts`, `${dist}/fonts`, { recursive: true });
if (forAll) {
  await bundle("public/main.js", "public/studio.js", "public/worker.js", "public/unpacker.js", "public/parts.js", "public/sw.js");
  for (const page of ["index", "studio"]) await cp(`${root}src/public/${page}.html`, `${dist}/${page}.html`);
  await cp(process.env.OMARCS_WASM ?? `${root}../target/wasm32-wasip1/release/omarcs.wasm`, `${dist}/omarcs.wasm`);
  await cp(process.env.OMARCS_PARSER ?? `${root}../target/parser.wasm`, `${dist}/parser.wasm`);
  await cp(`${root}hosted`, dist, { recursive: true });
  // What an agent is told about CS Stats & Demos, for the server of the website to pass on (site/src/mcp.ts).
  const { engine } = await import("./engine.mjs");
  const told = (method) => engine.call("agent", { jsonrpc: "2.0", id: 1, method }).answer.result;
  await Bun.write(`${dist}/agent.json`, JSON.stringify({ hello: told("initialize"), ...told("tools/list") }));
} else {
  await bundle("main.js");
  await cp(`${root}src/index.html`, `${dist}/index.html`);
}
console.log(`Built ${dist}`);
