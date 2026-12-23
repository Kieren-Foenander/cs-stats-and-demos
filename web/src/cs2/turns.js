/** Milliseconds a picture on screen can spare for getting others ready. */
const SPARE = 6;

/** Spreads work for the graphics card over pictures, while people are `watching`. */
export class Turns {
  watching = false;
  spent = 0;
  last = Promise.resolve();

  /** Resolves when something that takes about `cost` milliseconds may go. */
  next(cost) {
    if (!this.watching) return null;
    return (this.last = this.last.then(async () => {
      if (this.spent && this.spent + cost > SPARE) {
        await new Promise(requestAnimationFrame);
        this.spent = 0;
      }
      this.spent += cost;
    }));
  }
}
