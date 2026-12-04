import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from './api.js';

const LOADING = { phase: 'loading' };

/**
 * Loads one learner page from `path`. Returns [state, reload]; state.phase is loading, ok (with data),
 * denied (the server answers 404 for anything this person cannot open) or error (with message).
 * An answer is only ever shown for the address that asked for it.
 */
export function useLearnPage(path) {
  const [state, setState] = useState(LOADING);
  const seq = useRef(0);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    setState(LOADING);
    try {
      const data = await api(path);
      if (mine === seq.current) setState({ path, phase: 'ok', data });
    } catch (err) {
      if (mine !== seq.current) return;
      setState(err instanceof ApiError && err.status === 404 ? { path, phase: 'denied' } : { path, phase: 'error', message: err.message });
    }
  }, [path]);
  useEffect(() => { load(); return () => { seq.current += 1; }; }, [load]);

  // On the first render after the address changes, the state still holds the previous page: show loading instead.
  return [state.path === path ? state : LOADING, load];
}
