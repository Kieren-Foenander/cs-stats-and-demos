// Stands in for the 3D view where there is no CS2 to take the map from: it keeps
// the time and who is watched, and the radar is the picture.
export class FlatStage {
  constructor({ round, player }) {
    Object.assign(this, { round, chosen: player, tick: round.from, mode: "eyes", names: true, flat: true });
    this.ready = Promise.resolve([]);
    const next = (now) => {
      this.frame = requestAnimationFrame(next);
      this.onFrame?.(now);
    };
    this.frame = requestAnimationFrame(next);
  }

  async setRound(round) {
    Object.assign(this, { round, tick: round.from });
  }

  follow(player) {
    this.chosen = player;
  }

  setMode() {}

  watching() {
    return this.round.watched(this.chosen, this.tick);
  }

  /** The radar is nobody's view. */
  viewpoint() {
    return null;
  }

  dispose() {
    cancelAnimationFrame(this.frame);
  }
}
