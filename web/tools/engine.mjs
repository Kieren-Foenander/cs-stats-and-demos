// The engine of the public website, run here over a CS2 on this computer.
import { existsSync, openSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { start } from "../src/public/engine.js";

const root = new URL("../..", import.meta.url).pathname;
const GAME = process.env.OMARCS_CS2 ?? `${homedir()}/.local/share/Steam/steamapps/common/Counter-Strike Global Offensive/game`;
const open = new Map();

function game(path, at, to) {
  if (!open.has(path)) open.set(path, existsSync(`${GAME}/${path}`) ? openSync(`${GAME}/${path}`) : null);
  const file = open.get(path);
  if (file === null) return null;
  let had = 0;
  for (let read = 1; read && had < to.length; had += read) read = readSync(file, to, had, to.length - had, at + had);
  return had;
}

const wasm = Bun.file(process.env.OMARCS_WASM ?? `${root}target/wasm32-wasip1/release/omarcs.wasm`);
export const engine = await start(await WebAssembly.compile(await wasm.arrayBuffer()), game);
