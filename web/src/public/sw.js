// Stands between the pages and the network. What the desktop app's server would
// answer is asked of the page itself, whose workers read the visitor's own demos
// and copy of CS2 (site.js). Everything else goes to the network as usual.
const OURS = /^\/(api|assets)\//;
/** Small things that come with the website. */
const HOSTED = /^\/(api\/(icon|art|radar)\/|assets\/(looks|effects|ragdoll|stickers|sounds)\.json$)/;

addEventListener("install", () => skipWaiting());
addEventListener("activate", (event) => event.waitUntil(clients.claim()));
// A page that was reloaded past its cache is not looked after until it asks.
addEventListener("message", (event) => event.data === "claim" && event.waitUntil(clients.claim()));

addEventListener("fetch", (event) => {
  const { origin, pathname, search } = new URL(event.request.url);
  if (origin !== location.origin || !OURS.test(pathname)) return;
  event.respondWith(HOSTED.test(pathname) ? hosted(event, pathname) : ask(event.clientId, pathname + search));
});

/** A map that is newer than the website has its pictures in the visitor's CS2. */
async function hosted(event, address) {
  const reply = await fetch(event.request);
  return reply.ok ? reply : ask(event.clientId, address);
}

const problem = (error, status) => Response.json({ error }, { status });

async function ask(id, address) {
  const page = await clients.get(id);
  if (!page) return problem("this page is closed", 404);
  const { port1: port, port2: theirs } = new MessageChannel();
  const next = () => new Promise((resolve) => (port.onmessage = ({ data }) => resolve(data)));
  const first = next();
  page.postMessage({ address }, [theirs]);
  const { status, type, body } = await first;
  const headers = { "content-type": type };
  if (body !== undefined) return new Response(body, { status, headers });
  // A map is hundreds of megabytes: the next piece is only made once there is room.
  const pieces = new ReadableStream({
    async pull(stream) {
      const piece = next();
      port.postMessage("more");
      const { bytes, problem } = await piece;
      if (problem) stream.error(new Error(problem));
      else if (bytes) stream.enqueue(bytes);
      else stream.close();
    },
  }, { highWaterMark: 0 });
  return new Response(pieces, { status, headers });
}
