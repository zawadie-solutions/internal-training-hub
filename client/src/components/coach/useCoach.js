import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../../api.js';
import { flushWatched } from '../../useWatchReporting.js';

/** What a learner is told when the answer is in a part of the video not watched yet (D2). */
export const WATCH_MORE = 'This is covered later in the video. Keep watching, then ask again.';

/**
 * The lesson coach's state for one lesson (C3, C4; FR-AI-04, FR-AI-05). Kept by the page, not by the panel, so that
 * moving the panel between the columns (at 1024 px) loses nothing.
 * state.phase: loading, hidden (the server answers 404: the coach is off for this person or the lesson cannot be
 * opened), error (with message), ok (with coach and messages).
 * The coach answers only from what the person has covered (D2): coach.scope says how far that is.
 * `onRemaining(n)` (optional) hears what an ask leaves of today's requests, which checkpoint answers share.
 */
export function useCoach(lessonId, { onRemaining } = {}) {
  const remainingHeard = useRef(onRemaining);
  remainingHeard.current = onRemaining;
  const [state, setState] = useState({ phase: 'loading', lessonId });
  const [draft, setDraft] = useState('');
  const [asking, setAsking] = useState(false);
  // The last ask that failed: { kind: 'limit' | 'unavailable' | 'error', message }. Cleared by the next ask.
  const [problem, setProblem] = useState(null);
  // What screen readers are told when an answer or a status arrives.
  const [said, setSaid] = useState('');
  const seq = useRef(0);
  // Counts lesson changes: an ask that started before one (A, then B, then back to A) only adds what is not there yet.
  const generation = useRef(0);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    const id = lessonId;
    try {
      const data = await api(`/coach/lessons/${encodeURIComponent(id)}`);
      if (mine === seq.current) setState({ phase: 'ok', lessonId: id, coach: data.coach, messages: data.messages });
    } catch (err) {
      if (mine !== seq.current) return;
      if (err instanceof ApiError && err.status === 404) setState({ phase: 'hidden', lessonId: id });
      else setState({ phase: 'error', lessonId: id, message: err.message });
    }
  }, [lessonId]);

  useEffect(() => {
    generation.current += 1;
    setState({ phase: 'loading', lessonId });
    setDraft('');
    setProblem(null);
    setSaid('');
    setAsking(false);
    load();
    return () => { seq.current += 1; };
  }, [lessonId, load]);

  const ask = useCallback(async () => {
    if (asking || state.phase !== 'ok') return false;
    const id = state.lessonId;
    const mine = generation.current;
    if (!draft.trim()) {
      setProblem({ kind: 'error', message: 'Write a question first.' });
      return false;
    }
    setAsking(true);
    setProblem(null);
    setSaid('Asking the coach…');
    try {
      // The coach answers from what has been watched (D2): seconds played but not yet reported go first (at most 3 s).
      await flushWatched(id);
      const data = await api(`/coach/lessons/${encodeURIComponent(id)}/ask`, { method: 'POST', body: { question: draft } });
      // The request was used whichever lesson is on screen now, so the shared count hears it first (as in useCheckpoints).
      remainingHeard.current?.(data.remaining);
      const added = [data.question, data.answer];
      setState((old) => (old.lessonId === id && old.phase === 'ok'
        ? { ...old, coach: { ...old.coach, remaining: data.remaining }, messages: [...old.messages, ...added.filter((m) => !old.messages.some((o) => o.id === m.id))] }
        : old));
      if (generation.current !== mine) return false;
      setDraft('');
      setSaid(data.answer.reason === 'watch_more' ? `The coach answered: ${WATCH_MORE}` : `The coach answered: ${data.answer.text}`);
      return true;
    } catch (err) {
      if (err.status === 429) remainingHeard.current?.(0);
      if (generation.current !== mine) return false;
      // The question is kept: nothing was stored.
      if (err.status === 429) {
        setProblem({ kind: 'limit', message: err.message });
        setState((old) => (old.lessonId === id && old.phase === 'ok' ? { ...old, coach: { ...old.coach, remaining: 0 } } : old));
      } else if (err.status === 503) setProblem({ kind: 'unavailable', message: err.message });
      // An SOP lesson not marked as read yet (D2): no request was used.
      else if (err.status === 409 && err.data?.code === 'read_first') setProblem({ kind: 'read_first', message: err.message });
      else if (err.status === 404) setState({ phase: 'hidden', lessonId: id });
      else setProblem({ kind: 'error', message: err.message });
      setSaid('');
      return false;
    } finally {
      if (generation.current === mine) setAsking(false);
    }
  }, [asking, state, draft]);

  /** Sends an answer the lesson did not cover to the team lead. Resolves to an error message, or null. */
  const escalate = useCallback(async (messageId) => {
    const id = state.lessonId;
    try {
      const data = await api(`/coach/messages/${messageId}/escalate`, { method: 'POST' });
      setState((old) => (old.lessonId === id && old.phase === 'ok'
        ? { ...old, messages: old.messages.map((m) => (m.id === messageId ? { ...m, canEscalate: false, escalation: data.escalation } : m)) }
        : old));
      setSaid('Your question was sent to your team lead.');
      return null;
    } catch (err) {
      // Already sent, or no longer possible: show the history as it is now.
      if (err.status === 409 || err.status === 404) load();
      return err.message;
    }
  }, [state.lessonId, load]);

  // Checkpoint answers use the same daily requests: the page passes on what they leave.
  const setRemaining = useCallback((remaining) => {
    setState((old) => (old.phase === 'ok' && old.coach.remaining !== remaining ? { ...old, coach: { ...old.coach, remaining } } : old));
  }, []);

  const current = state.lessonId === lessonId ? state : { phase: 'loading', lessonId };
  return { state: current, reload: load, draft, setDraft, ask, asking, problem, said, escalate, setRemaining };
}
