// Downloads away from the page's own thread, which would hold up the picture
// for as long as it takes to receive megabytes.
const WORKER = `onmessage = async ({ data: { id, url } }) => {
  try {
    const reply = await fetch(url);
    const buffer = await reply.arrayBuffer();
    postMessage({ id, ok: reply.ok, buffer }, [buffer]);
  } catch ({ message }) {
    postMessage({ id, message });
  }
};`;

const waiting = new Map();
let worker;
let count = 0;

function start() {
  worker = new Worker(URL.createObjectURL(new Blob([WORKER], { type: "text/javascript" })));
  worker.onmessage = ({ data }) => {
    waiting.get(data.id)(data);
    waiting.delete(data.id);
  };
}

let direct = null;
/** Has `get` answer instead of the network: given a path, it promises `{ok, buffer}`. */
export const downloadWith = (get) => (direct = get);

/** The bytes at `path` of the local server, which explains what goes wrong as JSON. */
export async function download(path) {
  const { ok, buffer, message } = await (direct?.(path) ?? new Promise((resolve) => {
    if (!worker) start();
    waiting.set(++count, resolve);
    worker.postMessage({ id: count, url: new URL(path, location.href).href });
  }));
  if (ok) return buffer;
  throw new Error(message ?? JSON.parse(new TextDecoder().decode(buffer)).error);
}
