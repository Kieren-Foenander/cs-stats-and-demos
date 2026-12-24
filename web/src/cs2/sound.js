// The sound of a round: which sounds there are (`soundsOf`), the files they come
// from (`SoundBank`), a round as it is watched (`LiveSound`) and an edit of
// rounds mixed ahead of time (`mixSegments`).
import { listSounds } from "./sounds/heard.js";

export { SoundBank } from "./sounds/bank.js";
export { LiveSound, earOf } from "./sounds/live.js";
export { mixSegments } from "./sounds/mix.js";

/**
 * Every sound a round makes, sorted by tick. Without an open `bank` it leaves out
 * what only the game's files know: the steps of reloading, drawing and throwing.
 */
export const soundsOf = (round, bank) => (bank?.book ? bank.soundsOf(round) : listSounds(round));
