import { describe, expect, test } from 'vitest';
import { createWatchTracker } from '../client/src/watchTracker.js';

const play = (tracker, from, to, rate = 1) => { for (let t = from; t <= to + 1e-9; t += 0.25 * rate) tracker.time(t, rate); };

describe('what the player counts as watched (FR-PRG-01)', () => {
  test('continuous playback is one range; taking it continues from there', () => {
    const tracker = createWatchTracker();
    play(tracker, 0, 15);
    expect(tracker.take()).toEqual([[0, 15]]);
    play(tracker, 15.25, 20);
    expect(tracker.take()).toEqual([[15, 20]]);
    expect(tracker.take()).toEqual([]);
  });

  test('a jump forward or back starts a new range and counts nothing in between', () => {
    const tracker = createWatchTracker();
    play(tracker, 0, 5);
    play(tracker, 90, 95);
    play(tracker, 2, 4);
    expect(tracker.take()).toEqual([[0, 5], [90, 95], [2, 4]]);
  });

  test('double speed is still continuous; a seek that was announced is not', () => {
    const tracker = createWatchTracker();
    play(tracker, 0, 10, 2);
    tracker.interrupt();
    play(tracker, 10.5, 12);
    expect(tracker.take()).toEqual([[0, 10], [10.5, 12]]);
  });
});
