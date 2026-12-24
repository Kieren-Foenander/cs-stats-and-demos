// Opens a page in a headless Chromium, gives it a file the way a visitor would,
// and prints what the page has to say about it as one JSON line per run.
//
//   node tools/chromium.mjs [--runs N] [--isolated] [--query STRING] FOLDER DEMO...
//
// FOLDER is served on a free port of this computer only. The page needs an
// `<input type="file" id="file">` and a `window.done` that becomes a promise of
// the result once a file is chosen. `--isolated` sends the headers that let
// pages share memory between threads. Peak memory is that of the page's process,
// which includes about 100 MB of Chromium itself.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join, normalize, resolve } from "node:path";

const options = { runs: 1, isolated: false, query: "", timeout: 120 };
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
    const body = await readFile(join(root, path.endsWith("/") ? `${path}index.html` : path));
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

async function open(demo) {
  const profile = await mkdtemp(join(tmpdir(), "omarcs-chromium-"));
  const browser = spawn(process.env.CHROMIUM ?? "chromium", ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--disable-gpu", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  const gone = new Promise((done) => browser.on("exit", done));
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
    const said = [];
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
    await evaluate("new Promise((ready) => { const look = () => document.querySelector('#file') && window.ready !== false ? ready() : setTimeout(look, 20); look(); })");
    const { root: { nodeId } } = await page("DOM.getDocument");
    const { nodeId: input } = await page("DOM.querySelector", { nodeId, selector: "#file" });
    const before = await peak(profile);
    await page("DOM.setFileInputFiles", { nodeId: input, files: [resolve(demo)] });
    const late = setTimeout(() => browser.kill(), options.timeout * 1000);
    const result = await evaluate("new Promise((ready) => { const look = () => window.done ? ready(window.done) : setTimeout(look, 5); look(); })");
    clearTimeout(late);
    return { ...result, peakMb: await peak(profile), beforeMb: before, ...(said.length ? { said } : {}) };
  } finally {
    browser.kill();
    await gone;
    await rm(profile, { recursive: true, force: true, maxRetries: 5 });
  }
}

try {
  for (const demo of demos) for (let run = 0; run < options.runs; run++) console.log(JSON.stringify(await open(demo)));
} finally {
  server.close();
}
