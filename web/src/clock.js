// The time things on screen go by. While a movie is made that is not the time
// on the wall: a picture may take as long as it needs.
export const clock = {
  now: () => performance.now(),
  /** Whether everything has to be exact, however long it takes. */
  patient: false,
};
