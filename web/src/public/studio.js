// Where movies are filmed on the public website: a page in a small frame of the
// page (filming.js), so that both can go on by themselves. One frame does one
// job, and takes all its memory with it when it goes.
import { downloadWith } from "../cs2/download.js";
import { wav } from "../movie/sound.js";
import { film } from "../movie/studio.js";
import { h } from "../ui.js";
import { audio, films } from "./shelf.js";
import { straight } from "./site.js";
import { OWN } from "./songs.js";
import { keepTime } from "./timers.js";
import { silent, together } from "./video.js";

const tell = (news, ports = []) => parent.postMessage(news, location.origin, ports);
const ask = (address, port) => tell({ address }, [port]);

/**
 * `told` is what `film` wants, and `files`: every piece of music as `{track}`, or
 * `{clip}` for what a clip sounds like. `id` is whose files are written.
 */
async function work({ id, files, ...told }) {
  const page = h("div", { class: "studio" });
  document.body.append(page);
  let [video, sound, answer] = [null, null, null];
  await film(page, told, {
    say: (step) => tell({ step }),
    async sound(buffer, parts = false) {
      if (parts) await films.set(id, "clip.wav", wav(buffer, true));
      else sound = buffer;
    },
    async frame(lens, number) {
      video ??= await silent(id, "clip.mp4", lens.renderer.domElement, told.reel.size, told.reel.fps);
      lens.show();
      await video.add(number);
      tell({ frame: number });
    },
    poster: (picture) => films.set(id, "poster.jpg", picture),
    sheet: async (picture) => (answer = picture),
    async music(file) {
      const { track, clip } = files[file];
      if (clip) return (await films.get(clip, "clip.wav")).arrayBuffer();
      if (track.startsWith(OWN)) {
        const song = await audio.get(track.slice(OWN.length)).catch(() => null);
        if (!song) throw new Error("A song of this movie was removed. Make the movie again, or have your agent choose another song.");
        return song.arrayBuffer();
      }
      const reply = await fetch(`/assets/sounds/music/${track}.mp3`);
      if (!reply.ok) throw new Error("The music of this movie is not in your CS2.");
      return reply.arrayBuffer();
    },
  });
  await video?.finish();
  if (sound) {
    const clips = told.clips ?? [{ id, start: 0 }];
    await together(id, "movie.mp4", await Promise.all(clips.map(async (clip) => ({ start: clip.start, file: await films.get(clip.id, "clip.mp4") }))), sound);
  }
  return answer;
}

keepTime();
downloadWith(straight(ask));
navigator.serviceWorker.addEventListener("message", ({ data: { address }, ports: [port] }) => ask(address, port));
navigator.serviceWorker.startMessages();
const failed = (problem) => tell({ problem: `${problem?.message ?? problem}` });
addEventListener("unhandledrejection", ({ reason }) => failed(reason));
addEventListener("message", ({ data, source, origin }) => {
  if (source === parent && origin === location.origin && data.told) work(data.told).then((done) => tell({ done }), failed);
});
tell({ ready: true });
