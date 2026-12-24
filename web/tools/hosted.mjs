// Makes what the public website brings along itself, in web/hosted: the small
// pictures of the game (`pictures`) and a match to try it with
// (`sample <demo> <steam id> [played at]`). Neither belongs in the repository.
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { ITEMS } from "../src/items.js";
import { engine } from "./engine.mjs";

const HOSTED = new URL("../hosted", import.meta.url).pathname;
/** Ticks in one file, see src/public/library.js. */
const CHUNK = 4096;

/** Any picture as WebP, `raw` being the size of plain pixels with red and blue swapped. */
async function webp(bytes, quality, raw = null) {
  const from = raw ? ["-f", "rawvideo", "-pix_fmt", "bgra", "-s", raw.join("x")] : ["-f", "png_pipe"];
  const work = Bun.spawn(["ffmpeg", "-v", "error", ...from, "-i", "-", "-c:v", "libwebp", "-quality", String(quality), "-f", "webp", "-"], { stdin: bytes, stdout: "pipe", stderr: "inherit" });
  const made = await new Response(work.stdout).bytes();
  if (await work.exited) throw new Error("ffmpeg could not make a picture");
  return made;
}

const names = (folder, end) => engine.call("game", `names/${folder}/`).filter((name) => name.endsWith(end)).map((name) => name.slice(folder.length + 1, -end.length));

async function pictures() {
  await rm(`${HOSTED}/api`, { recursive: true, force: true });
  const items = new Set(Object.values(ITEMS));
  const icons = { equipment: "icons/equipment", ui: "icons/ui", kill: "hud/deathnotice", map: "map_icons" };
  for (const [folder, place] of Object.entries(icons)) {
    for (const name of names(`panorama/images/${place}`, ".vsvg_c").filter((name) => !name.includes("/"))) {
      await Bun.write(`${HOSTED}/api/icon/${folder}/${name}.svg`, engine.call("game", `icon/${folder}/${name}.svg`));
      items.delete(name);
    }
  }
  if (items.size) console.log("no icons for", [...items].join(", "));
  const work = [];
  const maps = names("resource/overviews", ".txt").filter((name) => /^(de|cs|ar)_[a-z0-9_]+$/.test(name));
  for (const map of maps) {
    for (const [height, views] of [["360p", [0]], ["720p", [0, 1, 2, 3, 4]], ["1080p", [0, 1, 2, 3, 4]]]) {
      for (const view of views) {
        const address = `art/${map}/${height}/${view}`;
        work.push(async () => {
          let picture;
          try {
            picture = engine.call("game", address);
          } catch {
            return;
          }
          await Bun.write(`${HOSTED}/api/${address}`, await webp(picture, 78));
        });
      }
    }
    work.push(async () => {
      try {
        const about = engine.call("game", `radar/${map}`);
        for (const [index, floor] of about.floors.entries()) {
          const texture = engine.call("game", `texture/${map}/1024/${floor.image}`);
          const [, width, height] = new Uint32Array(texture.buffer, texture.byteOffset, 3);
          floor.image = `/radar/${map}-${index}.webp`;
          await Bun.write(`${HOSTED}${floor.image}`, await webp(texture.subarray(32, 32 + width * height * 4), 85, [width, height]));
        }
        await Bun.write(`${HOSTED}/api/radar/${map}`, JSON.stringify(about));
      } catch (problem) {
        console.log(map, problem.message);
      }
    });
  }
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let next = work.pop(); next; next = work.pop()) await next();
  }));
  console.log(maps.length, "maps");
}

async function sample(demo, player, playedAt) {
  const file = Bun.file(demo);
  const { id } = await engine.read(file.stream(), file.size);
  const { report, insights } = engine.call("see_as", { steamId: player, playedAt: playedAt ?? (await stat(demo)).mtime.toISOString(), name: "sample.dem" });
  const base = `${HOSTED}/sample/${id}`;
  await rm(`${HOSTED}/sample`, { recursive: true, force: true });
  await mkdir(base, { recursive: true });
  // Nobody else in the match asked to be on the website.
  const hidden = [];
  const write = (name, value) => Bun.write(`${base}/${name}.json`, hidden.reduce((text, [from, to]) => text.replaceAll(from, to), JSON.stringify(value)));
  const ask = (address) => engine.call("ask", address);
  const replay = ask("replay");
  const others = replay.players.filter(({ steamId }) => steamId !== player);
  others.forEach(({ steamId, name }, index) => hidden.push([steamId, String(index + 1).padStart(17, "0")], [JSON.stringify(name), JSON.stringify(`Player ${index + 1}`)]));
  await write("report", report);
  await write("insights", engine.call("coach", { [id]: insights }).ones[id]);
  await write("duels", ask("duels"));
  await write("replay", replay);
  let last = 0;
  for (const { number } of replay.rounds) {
    const round = ask(`replay/${number}`);
    last = Math.max(last, round.to);
    await write(`replay/${number}`, round);
  }
  const width = ask("ticks?from=0&to=0").length;
  for (let chunk = 0; chunk * CHUNK <= last; chunk++) await Bun.write(`${base}/ticks-${chunk}.bin`, ask(`ticks?from=${chunk * CHUNK}&to=${(chunk + 1) * CHUNK - 1}`));
  await write("ticks", { first: 0, last, width });
  for (const name of await readdir(base, { recursive: true })) {
    if (!name.endsWith(".json")) continue;
    const text = await Bun.file(`${base}/${name}`).text();
    if (others.some((other) => text.includes(other.steamId) || text.includes(other.name))) throw new Error(`${name} still names someone`);
  }
  await Bun.write(`${HOSTED}/sample/index.json`, JSON.stringify([id]));
}

const [what, ...given] = process.argv.slice(2);
const acts = { pictures, sample };
if (!acts[what]) throw new Error("say pictures or sample");
await acts[what](...given);
const all = await Promise.all((await readdir(HOSTED, { recursive: true })).map((name) => stat(`${HOSTED}/${name}`)));
console.log(`web/hosted: ${all.length} files, ${(all.reduce((sum, { size }) => sum + size, 0) / 1e6).toFixed(0)} MB, largest ${(Math.max(...all.map(({ size }) => size)) / 1e6).toFixed(1)} MB`);
