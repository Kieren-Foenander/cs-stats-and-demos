// The sound of a replay and the button that turns it up, down and off.
import { LiveSound, SoundBank, earOf } from "../cs2/sound.js";
import { UNIT } from "../stage.js";
import { h } from "../ui.js";
import { tool } from "./bar.js";

const KEPT = "volume", USUAL = 0.7, ON = "Turn the sound off (M)";

export class ReplaySound {
  constructor() {
    const kept = JSON.parse(localStorage.getItem(KEPT) ?? "{}");
    Object.assign(this, { level: kept.level ?? USUAL, muted: kept.muted ?? false });
    this.live = new LiveSound(new SoundBank(), { volume: this.loudness() });
    this.button = tool("loud", ON, () => this.toggle());
    this.slider = h("input", { type: "range", min: 0, max: 1, step: 0.01, "aria-label": "Volume", oninput: () => this.set({ level: Number(this.slider.value), muted: false }) });
    // The arrow keys are the slider's while someone is on it by keyboard, and the replay's again after a drag.
    this.slider.addEventListener("keydown", (event) => event.key.startsWith("Arrow") && event.stopPropagation());
    this.slider.addEventListener("pointerup", () => this.slider.blur());
    this.node = h("div", { class: "volume" }, this.button, this.slider);
    // Browsers keep quiet until someone has clicked or typed something.
    this.wake = () => this.live.open().then(() => this.live.context.state === "running" && this.awake());
    for (const type of ["pointerdown", "keydown"]) addEventListener(type, this.wake);
    if (navigator.userActivation?.hasBeenActive) this.wake();
    this.hide = () => document.hidden && this.live.hush();
    document.addEventListener("visibilitychange", this.hide);
    // Without its sounds a replay is still a replay.
    this.live.bank.open().catch(() => (this.node.hidden = true));
    this.render();
  }

  awake() {
    for (const type of ["pointerdown", "keydown"]) removeEventListener(type, this.wake);
  }

  /** Ears hear in steps of doubling, so the slider goes by those too. */
  loudness() {
    return this.muted ? 0 : this.level ** 2;
  }

  toggle() {
    this.set(this.muted || !this.level ? { muted: false, level: this.level || USUAL } : { muted: true });
  }

  set(change) {
    Object.assign(this, change);
    localStorage.setItem(KEPT, JSON.stringify({ level: this.level, muted: this.muted }));
    this.live.setVolume(this.loudness());
    this.render();
  }

  render() {
    if (this.loudness()) this.button.draw("loud", ON);
    else this.button.draw("muted", "Turn the sound on (M)");
    this.slider.value = this.muted ? 0 : this.level;
    this.slider.style.setProperty("--level", this.slider.value);
  }

  /** Once for every picture. The camera is where the last one had it, which nobody can hear. */
  follow(viewer, { round, tick, speed, playing }) {
    this.live.update({ round, tick, speed, playing: playing && !viewer.still && !document.hidden, viewpoint: viewer.viewpoint(), ear: earOf(viewer.camera, UNIT) });
  }

  dispose() {
    this.awake();
    document.removeEventListener("visibilitychange", this.hide);
    this.live.close();
  }
}
