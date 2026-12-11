import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError } from '../../api.js';
import { formatClock } from '../lesson/format.js';

export const VERDICT_WORDS = { correct: 'Correct', partial: 'Partly correct', incorrect: 'Incorrect' };

/** Whether a question that just came up may take focus: only when the person is at the video or nowhere in particular. */
function focusIsFree() {
  const at = document.activeElement;
  return !at || at === document.body || !!at.closest?.('#lesson-video');
}

/**
 * The video checkpoints of one lesson for the person watching it (C5, D1; FR-AI-03). Kept by the page, like the coach.
 * Nothing is recorded: the player pauses at every checkpoint each time it plays over one, and a result is shown until
 * the question closes. state.phase: loading, hidden (404: the coach is off for this person, or the lesson cannot be
 * opened), error, ok. `events` go on the player; moving past checkpoints (by playing, seeking or reaching the end)
 * brings up the earliest of them. `setStart(seconds)` tells it where the player starts, so that moving there is not a
 * skip. `onRemaining(n)` (optional) hears what an answer leaves of today's requests, which the coach shares.
 * Checkpoints never touch progress: the page's watch reporting keeps its own handlers.
 */
export function useCheckpoints(lessonId, { onRemaining } = {}) {
  const [state, setState] = useState({ phase: 'loading', lessonId });
  // The question on screen: { id, reason: 'reached', wasPlaying, focus, resumed } (resumed: the video plays again).
  const [active, setActive] = useState(null);
  const [sending, setSending] = useState(false);
  // The result of the last answer to the open question: { checkpointId, verdict, feedback, sources }. Never stored.
  const [result, setResult] = useState(null);
  // The last answer that could not be assessed: { kind: 'limit' | 'unavailable' | 'error', message }.
  const [problem, setProblem] = useState(null);
  const [said, setSaid] = useState('');
  const seq = useRef(0);
  const lessonRef = useRef(lessonId);
  lessonRef.current = lessonId;
  const remainingHeard = useRef(onRemaining);
  remainingHeard.current = onRemaining;
  const list = useRef([]);
  const activeRef = useRef(null);
  activeRef.current = active;
  // Whether the open question has text typed in its box: another checkpoint must not take its place.
  const typing = useRef(false);
  // The player's last settled position, whether it has played since the lesson opened, and where it starts.
  const last = useRef(null);
  const played = useRef(false);
  const start = useRef(0);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    const id = lessonId;
    try {
      const data = await api(`/learn/lessons/${encodeURIComponent(id)}/checkpoints`);
      if (mine !== seq.current) return;
      const checkpoints = [...(data.checkpoints ?? [])].sort((a, b) => a.seconds - b.seconds);
      setState({ phase: 'ok', lessonId: id, data: { ...data, checkpoints } });
    } catch (err) {
      if (mine !== seq.current) return;
      if (err instanceof ApiError && err.status === 404) setState({ phase: 'hidden', lessonId: id });
      else setState((old) => (old.phase === 'ok' && old.lessonId === id ? old : { phase: 'error', lessonId: id, message: err.message }));
    }
  }, [lessonId]);

  useEffect(() => {
    setState({ phase: 'loading', lessonId });
    setActive(null);
    setResult(null);
    setProblem(null);
    setSaid('');
    setSending(false);
    typing.current = false;
    last.current = null;
    played.current = false;
    load();
    return () => { seq.current += 1; };
  }, [lessonId, load]);

  const current = state.lessonId === lessonId ? state : { phase: 'loading', lessonId };
  const checkpoints = current.phase === 'ok' ? current.data.checkpoints : [];
  list.current = checkpoints;

  /** Where the player starts (the lesson's resume point, as the player was given it). */
  const setStart = useCallback((seconds) => {
    start.current = seconds > 0 ? seconds : 0;
    last.current = null;
  }, []);
  // Before anything has played the last position is the start; from 0:00 it is just before it, so a checkpoint at
  // 0:00 comes up as soon as the video plays.
  const settled = () => (last.current ?? (start.current > 0 ? start.current : -1));

  /** Brings up the earliest checkpoint between two positions of the player, pausing it. */
  const cross = useCallback((player, from, to) => {
    if (!(to > from)) return;
    const hit = list.current.find((c) => c.seconds > from && c.seconds <= to);
    if (!hit || activeRef.current?.id === hit.id) return;
    // A question with an answer being typed stays; the one passed comes up next time the video passes it.
    if (activeRef.current && typing.current) return;
    const wasPlaying = !player.paused;
    if (wasPlaying) player.pause();
    const focus = focusIsFree();
    setProblem(null);
    setResult(null);
    setActive({ id: hit.id, reason: 'reached', wasPlaying, focus });
    // Focus stays where the person is working (the coach, say): the question is announced instead.
    if (!focus) setSaid(`The video paused for a question at ${formatClock(hit.seconds * 1000)}: ${hit.question}`);
  }, []);

  // The video playing again only means it is no longer "paused at" the checkpoint (the chip goes). The question stays
  // until the person closes it (Continue) or the video moves on to another checkpoint: a player may report playing
  // late (after a seek, say), and that must never take a question away.
  const resumed = useCallback(() => {
    if (!activeRef.current) return;
    setActive((old) => (old && !old.resumed ? { ...old, resumed: true } : old));
  }, []);

  const events = useMemo(() => ({
    onPlay: resumed,
    onPlaying: () => { played.current = true; resumed(); },
    onTimeUpdate: (event) => {
      const player = event.target;
      if (player.seeking || player.paused || player.readyState < 1) return;
      const now = player.currentTime;
      cross(player, settled(), now);
      last.current = now;
    },
    onSeeked: (event) => {
      const player = event.target;
      const now = player.currentTime;
      // The player moving to where it starts is not the person skipping ahead.
      if (!played.current && Math.abs(now - start.current) < 1) { last.current = Math.min(settled(), now); return; }
      cross(player, settled(), now);
      last.current = now;
    },
    // A checkpoint at the very end is reached when the video ends.
    onEnded: (event) => {
      cross(event.target, settled(), Infinity);
      last.current = event.target.currentTime;
    },
  }), [cross, resumed]);

  /** Closes the question; its result goes with it (nothing is kept). */
  const close = useCallback(() => { setActive(null); setResult(null); setProblem(null); setSaid(''); typing.current = false; }, []);
  /** Clears the result shown, so that the question can be answered again. */
  const clearResult = useCallback(() => { setResult(null); setProblem(null); }, []);
  const noteTyping = useCallback((value) => { typing.current = value; }, []);
  const setRemaining = useCallback((remaining) => {
    setState((old) => (old.phase === 'ok' && old.data.remaining !== remaining ? { ...old, data: { ...old.data, remaining } } : old));
  }, []);

  /** Sends an answer to be assessed. Resolves to true when a result came back, false otherwise. */
  const answer = useCallback(async (checkpointId, text) => {
    if (sending || current.phase !== 'ok') return false;
    const id = current.lessonId;
    if (!text.trim()) { setProblem({ kind: 'error', message: 'Write your answer first.' }); return false; }
    setSending(true);
    setProblem(null);
    setResult(null);
    setSaid('Sending your answer…');
    // Nothing that comes back after the person has moved to another lesson (or closed the question) may change it.
    const stillHere = () => lessonRef.current === id && activeRef.current?.id === checkpointId;
    try {
      const data = await api(`/learn/checkpoints/${checkpointId}/answers`, { method: 'POST', body: { answer: text } });
      if (typeof data.remaining === 'number') {
        remainingHeard.current?.(data.remaining);
        if (lessonRef.current === id) setRemaining(data.remaining);
      }
      if (!stillHere()) return false;
      const got = data.result;
      setResult({ checkpointId, ...got });
      setSaid(`Result: ${VERDICT_WORDS[got.verdict] ?? got.verdict}.${got.feedback ? ` ${got.feedback}` : ''}`);
      return true;
    } catch (err) {
      if (err.status === 429) remainingHeard.current?.(0);
      // A billed answer that could not be used keeps its request: the body says what is left (D1).
      const left = err.status === 502 && typeof err.data?.remaining === 'number' ? err.data.remaining : null;
      if (left !== null) remainingHeard.current?.(left);
      if (lessonRef.current !== id) return false;
      setSaid('');
      if (left !== null) setRemaining(left);
      if (err.status === 404) { setActive(null); setState({ phase: 'hidden', lessonId: id }); return false; }
      if (err.status === 429) {
        setRemaining(0);
        if (stillHere()) setProblem({ kind: 'limit', message: err.message });
      } else if (stillHere()) {
        setProblem({ kind: err.status === 503 ? 'unavailable' : 'error', message: err.message });
      }
      return false;
    } finally {
      if (lessonRef.current === id) setSending(false);
    }
  }, [sending, current.phase, current.lessonId, setRemaining]);

  const shown = active && checkpoints.find((c) => c.id === active.id) ? active : null;
  const shownResult = shown && result?.checkpointId === shown.id ? result : null;
  return {
    state: current, reload: load, events, setStart, active: shown, close, answer, sending,
    result: shownResult, clearResult, problem, said, noteTyping, setRemaining,
  };
}
