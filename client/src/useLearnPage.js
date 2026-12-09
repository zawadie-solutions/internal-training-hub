import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from './api.js';

const LOADING = { phase: 'loading' };

/**
 * Loads one learner page from `path`. Returns [state, reload, refresh]; state.phase is loading, ok (with data),
 * denied (the server answers 404 for anything this person cannot open) or error (with message and status).
 * An answer is only ever shown for the address that asked for it.
 *
 * `refresh()` fetches the page now shown again without showing the loading state, so nothing on it is remounted.
 * It resolves to true when new data arrived. If it fails, the data stays and state.refreshError says why.
 * It always means the page shown when it is called, also when an earlier page's code calls it.
 */
export function useLearnPage(path) {
  const [state, setState] = useState(LOADING);
  const seq = useRef(0);
  const shown = useRef(path);
  shown.current = path;
  const loading = useRef(false);
  const refreshAfterLoad = useRef(false);

  const refresh = useCallback(async () => {
    // A load under way may have been answered before the change that asks for this: fetch again after it.
    if (loading.current) {
      refreshAfterLoad.current = true;
      return false;
    }
    const asked = shown.current;
    const mine = ++seq.current;
    try {
      const data = await api(asked);
      if (mine !== seq.current) return false;
      setState({ path: asked, phase: 'ok', data });
      return true;
    } catch (err) {
      if (mine === seq.current) {
        setState((old) => (old.path === asked && old.phase === 'ok' ? { ...old, refreshError: err.message } : old));
      }
      return false;
    }
  }, []);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    loading.current = true;
    refreshAfterLoad.current = false;
    setState(LOADING);
    try {
      const data = await api(path);
      if (mine !== seq.current) return;
      loading.current = false;
      setState({ path, phase: 'ok', data });
      if (refreshAfterLoad.current) refresh();
    } catch (err) {
      if (mine !== seq.current) return;
      loading.current = false;
      setState(err instanceof ApiError && err.status === 404 ? { path, phase: 'denied' } : { path, phase: 'error', message: err.message, status: err.status });
    }
  }, [path, refresh]);
  useEffect(() => { load(); return () => { seq.current += 1; }; }, [load]);

  // On the first render after the address changes, the state still holds the previous page: show loading instead.
  return [state.path === path ? state : LOADING, load, refresh];
}
