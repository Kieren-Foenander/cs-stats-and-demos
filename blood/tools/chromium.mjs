// Opens a page in a headless Chromium, gives it a file the way a visitor would,
// and prints what the page has to say about it as one JSON line per run.
//
//   node tools/chromium.mjs [--runs N] [--again N] [--isolated] [--query STRING] [--facts FOLDER] FOLDER DEMO...
//
// FOLDER is served on a free port of this computer only. The page needs an
// `<input type="file" id="file">`, a `window.ready` that becomes true once it can
// take a file, and a `window.done` that becomes a promise of the result after that.
// Every run has a new browser. `--again` gives the page the same file that many
// times more. `--isolated` sends the headers that let pages share memory between
// threads. `--facts` has files called like the demos, which `window.pieces` are
// compared with. Peak memory is that of the page's process, which includes about
// 150 MB of Chromium itself.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, extname, join, normalize, resolve } from "node:path";

const options = { runs: 1, again: 0, isolated: false, query: "", facts: "", timeout: 40 };
const given = [];
for (let i = 2; i < process.argv.length; i++) {
  const word = process.argv[i];
  if (word === "--isolated") options.isolated = true;
  else if (word.startsWith("--")) options[word.slice(2)] = process.argv[++i];
  else given.push(word);
}
const [folder, ...demos] = given;
const root = resolve(folder);
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm", ".css": "text/css" };

const server = createServer(async ({ url }, response) => {
  const path = normalize(new URL(url, "http://localhost").pathname);
  const head = options.isolated ? { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" } : {};
  try {
    const facts = options.facts && path.startsWith("/facts/");
    const body = await readFile(facts ? join(resolve(options.facts), path.slice(7)) : join(root, path.endsWith("/") ? `${path}index.html` : path));
    response.writeHead(200, { ...head, "Content-Type": TYPES[extname(path)] ?? "text/html", "Cache-Control": "no-store" }).end(body);
  } catch {
    response.writeHead(404, head).end();
  }
});
await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
const address = `http://127.0.0.1:${server.address().port}/?${options.query}`;

/** Peak memory in MB of the processes that show pages, by /proc. */
async function peak(profile) {
  let most = 0;
  for (const pid of await readdir("/proc")) {
    if (!/^\d+$/.test(pid)) continue;
    const command = await readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => "");
    if (!command.includes(profile) || !command.includes("--type=renderer")) continue;
    const status = await readFile(`/proc/${pid}/status`, "utf8").catch(() => "");
    most = Math.max(most, Number(status.match(/VmHWM:\s+(\d+)/)?.[1] ?? 0) / 1000);
  }
  return Math.round(most);
}

/** Runs in the page: how the facts it found compare with the bytes in a file. */
async function compare(address) {
  const file = new Uint8Array(await (await fetch(address)).arrayBuffer());
  let at = 0;
  for (const piece of window.pieces) {
    for (let i = 0; i < piece.length; i++) if (piece[i] !== file[at + i]) return `different at byte ${at + i}`;
    at += piece.length;
  }
  return at === file.length ? "same" : `different: ${at} bytes instead of ${file.length}`;
}

async function open(demo) {
  const profile = await mkdtemp(join(tmpdir(), "omarcs-chromium-"));
  const said = [];
  const browser = spawn(process.env.CHROMIUM ?? "chromium", ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--disable-gpu", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  const gone = new Promise((done) => browser.on("exit", done));
  let shown = async () => "nothing";
  const late = setTimeout(async () => {
    const words = await Promise.race([shown().catch(({ message }) => message), new Promise((done) => setTimeout(done, 1000, "nothing: it is busy"))]);
    console.error(`gave up after ${options.timeout} s. The page shows: ${words}`, said);
    browser.kill();
    process.exitCode = 1;
  }, options.timeout * 1000);
  try {
    const debug = await new Promise((found, failed) => {
      let words = "";
      browser.stderr.on("data", (more) => {
        words += more;
        const at = words.match(/DevTools listening on (ws:\S+)/);
        if (at) found(at[1]);
      });
      gone.then(() => failed(new Error(`Chromium did not start: ${words}`)));
    });
    const socket = new WebSocket(debug);
    await new Promise((ready) => { socket.onopen = ready; });
    let [number, waiting] = [0, new Map()];
    socket.onclose = () => { for (const [, failed] of waiting.values()) failed(new Error("Chromium is gone")); };
    socket.onmessage = ({ data }) => {
      const { id, result, error, method, params } = JSON.parse(data);
      if (method === "Runtime.consoleAPICalled") said.push(params.args.map((it) => it.value ?? it.description).join(" "));
      if (method === "Runtime.exceptionThrown") said.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text);
      if (id) error ? waiting.get(id)[1](new Error(error.message)) : waiting.get(id)[0](result);
    };
    const call = (method, params = {}, sessionId) => new Promise((...both) => {
      waiting.set(++number, both);
      socket.send(JSON.stringify({ id: number, method, params, sessionId }));
    });
    const { targetId } = await call("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await call("Target.attachToTarget", { targetId, flatten: true });
    const page = (method, params) => call(method, params, sessionId);
    await page("Runtime.enable");
    await page("Page.enable");
    await page("Page.navigate", { url: address });
    const evaluate = async (expression) => {
      const { result, exceptionDetails } = await page("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (exceptionDetails) throw new Error(`${exceptionDetails.exception?.description ?? exceptionDetails.text}\n${said.join("\n")}`);
      return result.value;
    };
    shown = () => evaluate("document.body.innerText");
    await evaluate("new Promise((ready) => { const look = () => window.ready ? ready() : setTimeout(look, 20); look(); })");
    const before = await peak(profile);
    const results = [];
    for (let time = 0; time <= options.again; time++) {
      await evaluate("window.done = null");
      const { root: { nodeId: whole } } = await page("DOM.getDocument");
      const { nodeId } = await page("DOM.querySelector", { nodeId: whole, selector: "#file" });
      await page("DOM.setFileInputFiles", { nodeId, files: [resolve(demo)] });
      results.push(await evaluate("new Promise((ready) => { const look = () => window.done ? ready(window.done) : setTimeout(look, 5); look(); })"));
    }
    const peakMb = await peak(profile);
    const [result, ...more] = results;
    const facts = options.facts ? { facts: await evaluate(`(${compare})("/facts/${basename(demo, ".dem")}.facts")`) } : {};
    return { ...result, ...(more.length ? { againMs: more.map(({ ms }) => ms) } : {}), ...facts, peakMb, beforeMb: before, ...(said.length ? { said } : {}) };
  } finally {
    clearTimeout(late);
    browser.kill();
    await gone;
    // Its other processes end a little later, and still write there.
    await new Promise((done) => setTimeout(done, 300));
    await rm(profile, { recursive: true, force: true, maxRetries: 5 });
  }
}

try {
  for (const demo of demos) for (let run = 0; run < options.runs; run++) console.log(JSON.stringify(await open(demo)));
} finally {
  server.close();
}
