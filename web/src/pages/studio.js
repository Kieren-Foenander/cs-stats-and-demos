// Where the desktop app films movies. Only opened by `omarcs movie`, in a
// browser without a window: sends every frame back to it.
import { wav } from "../movie/sound.js";
import { film } from "../movie/studio.js";
import { api, h } from "../ui.js";

const send = async (what, body) => {
  const reply = await fetch(`/api/studio/${what}`, { method: "POST", body });
  if (!reply.ok) throw new Error((await reply.json().catch(() => null))?.error ?? "the studio stopped listening");
};

/** The last frame on its way; the next one is drawn meanwhile. */
let sending = Promise.resolve();

const desk = {
  say: (step) => send("step", step),
  sound: (buffer, parts = false) => send("sound", wav(buffer, parts)),
  async frame(lens, number) {
    const pixels = await lens.read();
    await sending;
    sending = send(`frame/${number}`, pixels);
  },
  poster: (picture) => send("poster", picture),
  sheet: (picture) => send("sheet", picture),
  async music(file) {
    const reply = await fetch(`/api/studio/music/${file}`);
    if (!reply.ok) throw new Error("The music of this movie could not be read.");
    return reply.arrayBuffer();
  },
};

export async function studioPage() {
  const page = h("div", { class: "studio" });
  const work = async () => {
    await film(page, await api("studio/reel"), desk);
    await sending;
  };
  page.mounted = () => {
    work().then(() => send("done"), (problem) => send("failed", `${problem.message}`)).catch(() => {});
  };
  addEventListener("unhandledrejection", ({ reason }) => send("failed", `${reason?.message ?? reason}`).catch(() => {}));
  return page;
}
