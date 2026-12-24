// Reads the parts of a demo that `demo.js` hands out, off the page.
import { Work } from "./work.js";

let work = null;

const acts = {
  start: async (module) => void (work = await Work.start(module)),
  learn: (small) => work.learn(small),
  learnTables: (packets) => work.learnTables(packets),
  read: async (file, part) => {
    const lists = await work.read(file, part);
    return lists && work.program.give(lists);
  },
  ticks: (spans) => work.ticks(spans),
  memory: () => work.program.memory.byteLength,
};

/** The buffers in an answer, which can go to the page without a copy. */
function buffers(answer) {
  if (answer?.bytes instanceof ArrayBuffer) return [answer.bytes];
  return Array.isArray(answer) ? answer.map(([, { columns }]) => columns[0].buffer) : [];
}

let line = Promise.resolve();
addEventListener("message", ({ data: { id, act, given } }) => {
  // One thing at a time: reading waits for the file in between.
  line = line.then(async () => {
    try {
      const answer = await acts[act](...given);
      postMessage({ id, answer }, buffers(answer));
    } catch ({ message }) {
      postMessage({ id, problem: message });
    }
  });
});
