/** Seconds of video a person has actually played, as [start, end] pairs. Pure functions (FR-PRG-01). */
const JOIN_GAP = 0.5;          // time updates are not exact: tiny gaps are not unwatched video
const MAX_PAIRS = 100;
const round = (n) => Math.round(n * 1000) / 1000;

export function mergeRanges(ranges) {
  const merged = [];
  for (const [start, end] of [...ranges].sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1] + JOIN_GAP) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

/** The reported pairs capped to the video, or null if the input is not a sensible list of ranges. */
export function cleanRanges(input, durationSeconds) {
  if (!Array.isArray(input) || input.length > MAX_PAIRS) return null;
  const kept = [];
  for (const pair of input) {
    if (!Array.isArray(pair) || pair.length !== 2 || !pair.every(Number.isFinite) || pair[1] < pair[0]) return null;
    const start = Math.max(0, pair[0]);
    const end = Math.min(durationSeconds, pair[1]);
    if (end > start) kept.push([round(start), round(end)]);
  }
  return mergeRanges(kept);
}

export const coveredSeconds = (ranges) => round(ranges.reduce((sum, [start, end]) => sum + (end - start), 0));

const MARGIN = 10;

/** Spec section 11: no faster than twice real time, with a small margin. */
export const growthAllowed = (addedSeconds, elapsedSeconds) => addedSeconds <= 2 * elapsedSeconds + MARGIN;

/** The furthest back the elapsed time can be: the whole margin used and not yet made up. */
export const MIN_ELAPSED_SECONDS = -MARGIN / 2;

/**
 * Real time still owed after an accepted report. The margin is not given again with every report: what was added
 * beyond twice the elapsed time has to pass first, so growth stays within twice real time plus one margin.
 */
export const owedSeconds = (addedSeconds, elapsedSeconds) =>
  Math.min(MARGIN / 2, Math.max(0, addedSeconds / 2 - elapsedSeconds));
