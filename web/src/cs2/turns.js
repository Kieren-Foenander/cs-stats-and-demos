/** Milliseconds a picture on screen can spare for getting others ready. */
const SPARE = 6;
/** And while that picture stands still. */
const STILL = 24;

/** Spreads work for the graphics card over pictures, while people are `watching`. */
export class Turns {
  watching = false;
  still = false;
  spent = 0;
  last = Promise.resolve();

  /** Resolves when something that takes about `cost` milliseconds may go. */
  next(cost) {
    if (!this.watching) return null;
    return (this.last = this.last.then(async () => {
      if (this.spent && this.spent + cost > (this.still ? STILL : SPARE)) {
        await new Promise(requestAnimationFrame);
        this.spent = 0;
      }
      this.spent += cost;
    }));
  }
}
