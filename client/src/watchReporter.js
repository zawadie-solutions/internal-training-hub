/**
 * Keeps played ranges until the server has taken them, and decides when they go (FR-PRG-01, spec section 11).
 * Pure: the storage and the sender are handed in, so it can be tested without a browser or a player.
 */
import { createWatchTracker } from './watchTracker.js';

const MAX_PAIRS = 100;        // the server refuses a longer list
const JOIN_GAP = 0.5;         // the server joins ranges this close too
// Answers that will not change on a later try. Everything else (too fast, rate limit, server or network) is retried.
const FINAL_REFUSALS = new Set([400, 401, 403, 404, 409]);

const round = (n) => Math.round(n * 1000) / 1000;
const isPosition = (n) => Number.isFinite(n) && n >= 0;
const isRange = (pair) => Array.isArray(pair) && pair.length === 2 && pair.every(isPosition) && pair[1] > pair[0];

function mergeRanges(ranges) {
  const merged = [];
  const usable = ranges.filter(isRange).map(([start, end]) => [round(start), round(end)]);
  for (const [start, end] of usable.sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1] + JOIN_GAP) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

/** What is left of `ranges` once the seconds in `taken` are removed. */
function subtractRanges(ranges, taken) {
  let left = ranges;
  for (const [from, to] of taken) {
    left = left.flatMap(([start, end]) => {
      if (to <= start || from >= end) return [[start, end]];
      return [[start, from], [to, end]].filter(isRange);
    });
  }
  return left;
}

const shared = new Map();     // one copy per lesson and person for the whole page, also when storage is unavailable

/**
 * The ranges not yet accepted for one person and lesson, kept in session storage so that a reload does not lose them.
 * Only numbers are stored.
 */
export function createWatchStore(key, { storage = () => globalThis.sessionStorage, memory = shared } = {}) {
  const fromStorage = () => {
    try {
      const value = JSON.parse(storage().getItem(key));
      return {
        ranges: Array.isArray(value?.ranges) ? mergeRanges(value.ranges) : [],
        position: isPosition(value?.position) ? value.position : 0,
      };
    } catch {
      return { ranges: [], position: 0 };
    }
  };
  return {
    read() {
      if (!memory.has(key)) memory.set(key, fromStorage());
      return memory.get(key);
    },
    write({ ranges, position }) {
      memory.set(key, { ranges, position });
      try {
        if (ranges.length) storage().setItem(key, JSON.stringify({ ranges, position }));
        else storage().removeItem(key);
      } catch {
        // Storage is full or blocked: the copy in memory still works while the page is open.
      }
    },
  };
}

// Mux Player has no `seeking` of its own; the video element inside it does.
const isSeeking = (player) => Boolean(player.seeking ?? player.media?.seeking);

/**
 * `post(body, { keepalive })` sends one report. Returns `events` for the player, `report({ closing })` and `flush()`.
 * A range stays in the store until a report that carried it is accepted or finally refused, so overlapping sends
 * cannot lose it. Sending a range twice is harmless: the server merges them.
 */
export function createWatchReporter({ store, post, onSaved }) {
  const tracker = createWatchTracker();
  let position = null;
  let inFlight = 0;
  let again = false;
  // The sends under way, each settled either way, so that flush() can wait for them; whether the last one failed.
  const sends = new Set();
  let lastFailed = false;

  function keep() {
    const taken = tracker.take();
    if (!taken.length) return;
    const saved = store.read();
    store.write({ ranges: mergeRanges([...saved.ranges, ...taken]), position: round(position ?? saved.position) });
  }

  const forget = (batch) => {
    const saved = store.read();
    store.write({ ranges: subtractRanges(saved.ranges, batch), position: saved.position });
  };

  /** `closing`: the page or lesson is going away, so send now, with keepalive, whatever else is under way. */
  async function report({ closing = false } = {}) {
    keep();
    if (inFlight && !closing) {
      again = true;
      return;
    }
    const saved = store.read();
    if (!saved.ranges.length) return;
    const batch = saved.ranges.slice(0, MAX_PAIRS);
    again = false;
    inFlight += 1;
    let result;
    try {
      const sent = post({ ranges: batch, position: round(position ?? saved.position) }, { keepalive: closing });
      const settled = sent.then(() => {}, () => {}).finally(() => sends.delete(settled));
      sends.add(settled);
      result = await sent;
      lastFailed = false;
      forget(batch);
    } catch (err) {
      lastFailed = true;
      if (FINAL_REFUSALS.has(err?.status)) forget(batch);
      return;                          // kept ranges wait for the next report
    } finally {
      inFlight -= 1;
    }
    onSaved?.(result);
    if (again && !inFlight) await report();
  }

  const note = (player) => {
    // A player that is reloading its video says 0 while paused: that is not where the person stopped.
    if (player.currentTime > 0 || !player.paused) position = player.currentTime;
  };
  /** Counts up to where the player is now. A jump still counts nothing: the tracker starts again there. */
  const reach = (player) => {
    if (!isSeeking(player)) tracker.time(player.currentTime, player.playbackRate);
  };
  const stop = (event) => {
    note(event.target);
    reach(event.target);
    report();
  };

  const events = {
    onTimeUpdate: (event) => {
      note(event.target);
      if (!event.target.paused) reach(event.target);
    },
    onSeeking: () => tracker.interrupt(),
    onPause: stop,
    onEnded: stop,
  };

  /**
   * Sends what has been played and not yet sent, and resolves once that send (and one under way before it) has been
   * answered or refused. The coach asks for this first, so that it answers from what was really watched (D2).
   */
  async function flush() {
    // Until nothing is in flight and nothing is left to send. A failed send ends it (its seconds wait for a later
    // report), and so do a few rounds at most; the caller bounds the time (flushWatched, 3 s).
    for (let round = 0; round < 5; round += 1) {
      while (sends.size) await Promise.all([...sends]);
      keep();
      if (!store.read().ranges.length || (round > 0 && lastFailed)) return;
      report();
      if (!sends.size) return;
    }
  }

  return { events, report, flush };
}
