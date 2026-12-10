import { useSyncExternalStore } from 'react';
import { api } from './api.js';

// The number of open questions for the sidebar (C4), for the person signed in: hidden until the server allowed it.
let state = { userId: null, allowed: false, count: null };
let seq = 0;
const listeners = new Set();
const set = (next) => {
  state = next;
  for (const listener of listeners) listener();
};

/** The Questions page passes on the count it was given, so the sidebar agrees with it at once. */
export const setOpenQuestions = (count) => {
  seq += 1;                                  // an older answer still on its way must not overwrite this one
  set({ ...state, allowed: true, count });
};

/**
 * Asks the server for this person's count only (`?count=1`). Another person signing in starts from nothing. Only the
 * newest answer is kept. A refusal (403, 404) hides the entry; a failure that may pass keeps what is shown.
 */
export async function loadOpenQuestions(userId) {
  if (state.userId !== userId) set({ userId, allowed: false, count: null });
  const mine = ++seq;
  try {
    const data = await api('/escalations?count=1');
    if (mine === seq && state.userId === userId) set({ userId, allowed: true, count: data.openCount });
  } catch (err) {
    if (mine === seq && state.userId === userId && (err.status === 403 || err.status === 404)) set({ userId, allowed: false, count: null });
  }
}

export const useOpenQuestions = () => useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => state);
