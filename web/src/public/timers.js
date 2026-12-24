// Browsers let the timers of a tab in the background run once a second, and
// after a while once a minute, and draw no pictures for it. Loading a map waits
// for hundreds of them. Those of a worker go on, so everything here uses one.
const WORKER = "onmessage = ({ data: [id, wait] }) => setTimeout(() => postMessage(id), wait);";
/** How long a picture is on a screen, in milliseconds. */
const PICTURE = 16;

export function keepTime() {
  const worker = new Worker(URL.createObjectURL(new Blob([WORKER], { type: "text/javascript" })));
  const waiting = new Map();
  let count = 0;
  worker.onmessage = ({ data: id }) => {
    const act = waiting.get(id);
    waiting.delete(id);
    act?.();
  };
  window.setTimeout = (act, wait = 0, ...given) => {
    waiting.set(++count, () => act(...given));
    worker.postMessage([count, wait]);
    return count;
  };
  window.clearTimeout = (id) => waiting.delete(id);
  window.requestAnimationFrame = (act) => window.setTimeout(() => act(performance.now()), PICTURE);
  window.cancelAnimationFrame = window.clearTimeout;
}
