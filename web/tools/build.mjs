import { cp, mkdir, rm } from "node:fs/promises";

const root = new URL("..", import.meta.url).pathname;
await rm(`${root}dist`, { recursive: true, force: true });
await mkdir(`${root}dist`);
const result = await Bun.build({
  entrypoints: [`${root}src/main.js`],
  outdir: `${root}dist`,
  minify: true,
});
if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}
await cp(`${root}src/index.html`, `${root}dist/index.html`);
// Later files build on earlier ones, so the order matters.
const STYLES = ["base", "shell", "films", "home", "match", "coach", "steam", "viewer", "replay", "duel", "sound"];
const sheets = await Promise.all(STYLES.map((name) => Bun.file(`${root}src/styles/${name}.css`).text()));
await Bun.write(`${root}dist/style.css`, sheets.join("\n"));
await cp(`${root}src/fonts`, `${root}dist/fonts`, { recursive: true });
console.log("Built web/dist");
