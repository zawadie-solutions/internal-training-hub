import { useSyncExternalStore } from 'react';
import { api } from './api.js';

// The number of open questions for the sidebar (C4): null until known, or when this person may not see the list.
let state = { allowed: false, count: null };
const listeners = new Set();
const set = (next) => {
  state = next;
  for (const listener of listeners) listener();
};

/** The Questions page passes on the count it was given, so the sidebar agrees with it at once. */
export const setOpenQuestions = (count) => set({ allowed: true, count });

/** Asks the server. A refusal (403, 404) hides the entry; a failure that may pass keeps what is shown. */
export async function loadOpenQuestions() {
  try {
    const data = await api('/escalations?status=open');
    setOpenQuestions(data.openCount);
  } catch (err) {
    if (err.status === 403 || err.status === 404) set({ allowed: false, count: null });
  }
}

export const useOpenQuestions = () => useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => state);
