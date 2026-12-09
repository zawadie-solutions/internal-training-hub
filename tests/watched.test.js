import { describe, expect, test } from 'vitest';
import { cleanRanges, coveredSeconds, growthAllowed, mergeRanges } from '../server/services/watched.js';

describe('watched ranges (FR-PRG-01)', () => {
  test('overlapping, touching and out of order ranges merge', () => {
    expect(mergeRanges([[30, 40], [0, 10], [8, 15], [15.3, 20]])).toEqual([[0, 20], [30, 40]]);
    expect(coveredSeconds([[0, 20], [30, 40]])).toBe(30);
  });

  test('ranges are capped to the video and empty ones dropped', () => {
    expect(cleanRanges([[-5, 3], [55, 90], [10, 10], [70, 80]], 60)).toEqual([[0, 3], [55, 60]]);
  });

  test.each([
    ['not a list', 'x'], ['not pairs', [[1]]], ['not numbers', [['1', 2]]], ['reversed', [[5, 1]]],
    ['infinite', [[0, Infinity]]], ['too many', Array.from({ length: 101 }, (_, i) => [i, i + 0.5])],
  ])('input that is %s is refused', (_name, input) => {
    expect(cleanRanges(input, 600)).toBeNull();
  });

  test('growth up to twice real time plus 10 seconds is allowed (G5)', () => {
    expect(growthAllowed(40, 15)).toBe(true);
    expect(growthAllowed(40.5, 15)).toBe(false);
    expect(growthAllowed(10, 0)).toBe(true);
    expect(growthAllowed(11, 0)).toBe(false);
  });
});
