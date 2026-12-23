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
await cp(`${root}src/style.css`, `${root}dist/style.css`);
console.log("Built web/dist");
