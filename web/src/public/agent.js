// Lets the visitor's own AI agent work with this tab. The agent talks to an
// address of the website, which passes everything on over a line that the page
// keeps open (site/src/agent-line.ts). Nothing goes through before the visitor
// has turned it on.
import { kept } from "./shelf.js";
import { claim, onTaken, pause } from "./site.js";

/** Seconds between two attempts to get the line back, and at most. */
const AGAIN = [1, 60];
/** Seconds after which the line is tested, and how long it may take to answer. */
const TEST = 40;
const REPLY = 10;
/** The website closes the line with this when CS Stats & Demos was opened in another tab. */
const ELSEWHERE = 4000;

const base64url = (bytes) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
/** The part of the address that stands for this visitor: it says nothing about the secret, which never leaves for the agent. */
export const linkOf = async (secret) => base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret)))).slice(0, 32);

const events = new EventTarget();
/** `state` is off, connecting, ready or elsewhere; `last` is what the agent wanted last, and `calls` how many it had. */
export const agent = { state: "off", address: null, last: null, calls: 0 };
const change = (news) => {
  Object.assign(agent, news);
  events.dispatchEvent(new Event("change"));
};
/** Calls `tell` whenever something about the agent changes. Returns how to stop that. */
export function onAgent(tell) {
  events.addEventListener("change", tell);
  return () => events.removeEventListener("change", tell);
}

let answer = null;
let line = null;
/** Goes up when an older line should not be opened again. */
let turn = 0;

/** `call(name, given)` does what an agent asks for. Connects if the visitor has turned that on before. */
export async function serve(call) {
  answer = call;
  onTaken(() => {
    if (agent.state === "off") return;
    hangUp();
    change({ state: "elsewhere" });
  });
  const secret = await kept.get("agent").catch(() => null);
  if (!secret) return;
  if (await claim()) connect(secret);
  else change({ state: "elsewhere" });
}

/** Turns it on, with a new address if there was one: the old one stops working then. */
export async function turnOn() {
  const secret = base64url(crypto.getRandomValues(new Uint8Array(32)));
  await kept.set("agent", secret);
  await claim(true);
  await connect(secret);
}

export async function turnOff() {
  await kept.delete("agent");
  hangUp();
  change({ state: "off", address: null, last: null, calls: 0 });
}

function hangUp() {
  turn++;
  line?.close();
  line = null;
}

/** Takes it over from another tab, or starts anew if it was turned off there. */
export async function takeOver() {
  const secret = await kept.get("agent");
  if (!secret) return turnOn();
  await claim(true);
  return connect(secret);
}

async function connect(secret) {
  hangUp();
  const mine = turn;
  const link = await linkOf(secret);
  change({ state: "connecting", address: `${location.origin}/mcp/${link}` });
  for (let wait = AGAIN[0]; mine === turn; wait = Math.min(AGAIN[1], wait * 2)) {
    const { code, worked } = await talk(`${location.origin.replace(/^http/, "ws")}/agent/${link}`, secret, mine);
    if (mine !== turn) return;
    if (code === ELSEWHERE) return change({ state: "elsewhere" });
    if (worked) wait = AGAIN[0];
    change({ state: "connecting" });
    await pause(wait * 1000);
  }
}

/** Keeps one line open and answers on it. Resolves once it is closed. */
function talk(address, secret, mine) {
  return new Promise((resolve) => {
    const socket = new WebSocket(address);
    line = socket;
    let [worked, heard] = [false, 0];
    socket.onopen = () => socket.send(JSON.stringify({ secret }));
    socket.onclose = ({ code }) => resolve({ code, worked });
    socket.onmessage = async ({ data }) => {
      heard = performance.now();
      if (data === "pong") return;
      const { welcome, id, name, given } = JSON.parse(data);
      if (welcome) {
        worked = true;
        change({ state: "ready" });
        return test();
      }
      change({ last: { name, at: Date.now() }, calls: agent.calls + 1 });
      const result = await answer(name, given);
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ id, result }));
    };
    /** A line can be dead without anybody noticing, after the computer slept for example. */
    async function test() {
      while (socket.readyState === WebSocket.OPEN && mine === turn) {
        await pause(TEST * 1000);
        if (socket.readyState !== WebSocket.OPEN) return;
        const asked = performance.now();
        socket.send("ping");
        await pause(REPLY * 1000);
        if (heard < asked) return socket.close();
      }
    }
  });
}
