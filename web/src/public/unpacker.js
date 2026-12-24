// One of the workers that unpack a demo together, see unpack.js.
import { start } from "./engine.js";

let engine = null;

addEventListener("message", async ({ data: { module, bytes, own }, ports: [port] }) => {
  if (module) return void (engine = start(module));
  try {
    const given = new Uint8Array(bytes.length + 4);
    new DataView(given.buffer).setUint32(0, own, true);
    given.set(bytes, 4);
    const unpacked = (await engine).call("unpack", given);
    port.postMessage({ bytes: unpacked }, [unpacked.buffer]);
  } catch ({ message }) {
    port.postMessage({ problem: message });
  }
});
