// One sound as it plays: from a file, made duller by walls and distance, partly
// all around as in the game's own ears and partly from where it comes from.
import { OPEN } from "./curves.js";

/** Seconds in which a sound that starts or stops halfway fades, so that it does not click. */
export const SOFT = 0.006;

export class Voice {
  /** `dull` and `placed` say whether it ever needs a filter and a direction. */
  constructor(context, output, buffer, { loop = false, dull = true, wide = true, placed = true } = {}) {
    this.source = new AudioBufferSourceNode(context, { buffer, loop });
    this.gate = new GainNode(context);
    this.level = new GainNode(context, { gain: 0 });
    this.filter = dull ? new BiquadFilterNode(context, { type: "lowpass", frequency: OPEN, Q: 0.5 }) : null;
    [this.source, this.filter, this.level, this.gate].filter(Boolean).reduce((from, to) => from.connect(to));
    if (wide) {
      this.wide = new GainNode(context, { gain: placed ? 0 : 1 });
      this.gate.connect(this.wide).connect(output);
    }
    if (placed) {
      // The game has its own idea of distance, so this only gets a direction.
      this.panner = new PannerNode(context, { panningModel: "HRTF", distanceModel: "linear", rolloffFactor: 0, positionZ: -1 });
      this.narrow = new GainNode(context, { gain: wide ? 0 : 1 });
      this.gate.connect(this.narrow).connect(this.panner).connect(output);
    }
  }

  /** Every setting that follows the sound and the ear, with what it is for `heard`. */
  settings({ gain, wide, cutoff, from }, pace) {
    return [
      [this.level.gain, gain], [this.source.playbackRate, pace], [this.filter?.frequency, Math.max(200, Math.min(OPEN, cutoff))],
      [this.panner && this.wide?.gain, wide], [this.wide && this.narrow?.gain, 1 - wide],
      [this.panner?.positionX, from[0]], [this.panner?.positionY, from[1]], [this.panner?.positionZ, from[2]],
    ].filter(([setting]) => setting);
  }

  /** Has it all in place from the start. */
  set(heard, pace, at) {
    for (const [setting, value] of this.settings(heard, pace)) setting.setValueAtTime(value, at);
  }

  /** On the way to where it is at a later time. For what is worked out ahead. */
  reach(heard, pace, at) {
    for (const [setting, value] of this.settings(heard, pace)) setting.linearRampToValueAtTime(value, at);
  }

  /** On the way there from now on. For what is heard as it happens. */
  follow(heard, pace, now) {
    for (const [setting, value] of this.settings(heard, pace)) setting.setTargetAtTime(value, now, 0.02);
  }

  start(at, offset = 0, fade = offset > 0 ? SOFT : 0) {
    if (fade) {
      this.gate.gain.setValueAtTime(0, at);
      this.gate.gain.linearRampToValueAtTime(1, at + fade);
    }
    this.source.start(at, offset);
  }

  stop(at, fade = SOFT) {
    this.gate.gain.setValueAtTime(1, at);
    this.gate.gain.linearRampToValueAtTime(0, at + fade);
    this.source.stop(at + fade);
  }

  /** Lets go of the output, which would otherwise keep it. */
  leave() {
    for (const node of [this.wide, this.panner]) node?.disconnect();
  }
}
