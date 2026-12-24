// Writes the scripts of movies, with an engine of its own: that can take a
// minute, and the pages should not have to wait for it. Keeps every script it
// changes, so another one can go on from there at any time.
import { facts, matches, scripts } from "./shelf.js";

/** WebAssembly never gives memory back, so an engine that has grown this large makes way for a new one. */
const LARGE = 1.3e9;

export class Writer {
  /** `start` gives a new engine; `files` is where it looks for what was found in demos. */
  constructor(start, files) {
    Object.assign(this, { start, files, engine: null });
    this.line = Promise.resolve();
  }

  async open() {
    const [all, files] = await Promise.all([matches.all(), scripts.all()]);
    await Promise.all(all.map(async ({ id, facts: known }) => {
      const file = known && (await facts.get(id).catch(() => null));
      if (file) this.files.set(`facts/${id}`, file);
      else this.files.delete(`facts/${id}`);
    }));
    const reports = all.filter(({ report }) => report).sort((a, b) => b.playedAt.localeCompare(a.playedAt));
    const engine = await this.start();
    engine.call("movies_open", { files, matches: reports.map(({ id, report }) => ({ ...report, facts: this.files.get(`facts/${id}`)?.size ?? null })) });
    return engine;
  }

  /** The matches or the game are not what they were. */
  changed() {
    this.engine = null;
  }

  /** One of the calls about movies in browser.rs, after those before. */
  call({ name, given }) {
    const turn = this.line.then(async () => {
      this.engine ??= this.open();
      const engine = await this.engine;
      try {
        const answer = engine.call(name, given);
        if (answer.files) await scripts.change(answer.files);
        return answer;
      } catch (problem) {
        // Whatever made it stop in the middle may have left it in a mess.
        if (problem instanceof WebAssembly.RuntimeError) this.engine = null;
        throw problem;
      } finally {
        if (engine.memory() > LARGE) this.engine = null;
      }
    });
    this.line = turn.catch(() => {});
    return turn;
  }
}
