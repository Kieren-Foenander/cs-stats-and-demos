// Reads the parts of a demo that `demo.js` hands out, off the page.
import { DAMAGED } from "./program.js";
import { Work } from "./work.js";

let work = null;

const acts = {
  start: async (module) => void (work = await Work.start(module)),
  learn: (small) => work.learn(small),
  learnTables: (tables) => work.learnTables(tables),
  read: async (file, part) => {
    const read = await work.read(file, part);
    return read && { ...read, lists: work.program.give(read.lists) };
  },
  makeUp: () => work.makeUp(),
  memory: () => work.program.memory.byteLength,
};

/** The buffers in an answer, which can go to the page without a copy. */
const buffers = (answer) => {
  if (answer instanceof Uint8Array) return [answer.buffer];
  return answer?.rows ? [answer.lists.bytes, answer.rows[0].buffer] : [];
};

let line = Promise.resolve();
addEventListener("message", ({ data: { id, act, given } }) => {
  // One thing at a time: reading waits for the file in between.
  line = line.then(async () => {
    try {
      const answer = await acts[act](...given);
      postMessage({ id, answer }, buffers(answer));
    } catch (problem) {
      postMessage({ id, problem: problem instanceof WebAssembly.RuntimeError ? DAMAGED : problem.message });
    }
  });
});
