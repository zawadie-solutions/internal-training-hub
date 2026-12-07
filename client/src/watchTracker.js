/** Turns the player's time updates into ranges that were really played. Pure, so it can be tested without a player. */
const MAX_STEP = 1.5;        // seconds of video between two updates at normal speed; more than this is a jump

export function createWatchTracker() {
  let done = [];
  let start = null;
  let last = null;
  const close = () => {
    if (start !== null && last > start) done.push([start, last]);
    start = null;
  };
  return {
    time(seconds, rate = 1) {
      if (start !== null && (seconds < last || seconds - last > MAX_STEP * Math.max(1, rate))) close();
      if (start === null) start = seconds;
      last = seconds;
    },
    interrupt: close,
    take() {
      const continuing = start !== null;
      close();
      const out = done;
      done = [];
      if (continuing) start = last;
      return out;
    },
  };
}
