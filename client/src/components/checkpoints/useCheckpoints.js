import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError } from '../../api.js';
import { usePolling } from '../../usePolling.js';
import { formatClock } from '../lesson/format.js';

const POLL_MS = 20_000;
export const VERDICT_WORDS = { correct: 'Correct', partial: 'Partly correct', incorrect: 'Not correct' };

/** Whether a question that just came up may take focus: only when the person is at the video or nowhere in particular. */
function focusIsFree() {
  const at = document.activeElement;
  return !at || at === document.body || !!at.closest?.('#lesson-video');
}

/**
 * The video checkpoints of one lesson for the person watching it (C5, FR-AI-03). Kept by the page, like the coach.
 * state.phase: loading, hidden (404: the coach is off for this person, or the lesson cannot be opened), error, ok.
 * `events` go on the player: it pauses at each approved checkpoint not yet answered, and moving past one (by playing,
 * seeking or reaching the end) brings up its question. `setStart(seconds)` tells it where the player starts, so that
 * moving there is not a skip. `onRemaining(n)` (optional) hears what an answer leaves of today's requests, which the
 * coach shares. Checkpoints never touch progress: the page's watch reporting keeps its own handlers.
 */
export function useCheckpoints(lessonId, { onRemaining } = {}) {
  const [state, setState] = useState({ phase: 'loading', lessonId });
  // The question on screen: { id, reason: 'reached' | 'chosen', wasPlaying, focus }.
  const [active, setActive] = useState(null);
  const [sending, setSending] = useState(false);
  // The last answer that could not be sent: { kind: 'limit' | 'error', message }.
  const [problem, setProblem] = useState(null);
  const [said, setSaid] = useState('');
  const seq = useRef(0);
  const stateRef = useRef(state);
  stateRef.current = state;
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
      // Answers that were waiting and have now been assessed are announced.
      const old = stateRef.current;
      if (old.phase === 'ok' && old.lessonId === id) {
        const done = data.checkpoints.find((c) => old.data.checkpoints.some((o) => o.id === c.id && o.latest?.status === 'pending') && c.latest && c.latest.status !== 'pending');
        if (done) setSaid(done.latest.status === 'assessed' ? `Your answer was assessed: ${VERDICT_WORDS[done.latest.verdict] ?? done.latest.verdict}.` : 'Your answer could not be assessed. Answer again.');
      }
      setState({ phase: 'ok', lessonId: id, data });
    } catch (err) {
      if (mine !== seq.current) return;
      if (err instanceof ApiError && err.status === 404) setState({ phase: 'hidden', lessonId: id });
      else setState((old) => (old.phase === 'ok' && old.lessonId === id ? old : { phase: 'error', lessonId: id, message: err.message }));
    }
  }, [lessonId]);

  useEffect(() => {
    setState({ phase: 'loading', lessonId });
    setActive(null);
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
  const waiting = checkpoints.some((c) => c.latest?.status === 'pending');
  usePolling(load, current.phase === 'ok' && waiting, POLL_MS);

  /** Where the player starts (the lesson's resume point, as the player was given it). */
  const setStart = useCallback((seconds) => {
    start.current = seconds > 0 ? seconds : 0;
    last.current = null;
  }, []);
  // Before anything has played the last position is the start; from 0:00 it is just before it, so a checkpoint at
  // 0:00 comes up as soon as the video plays.
  const settled = () => (last.current ?? (start.current > 0 ? start.current : -1));

  /** Brings up the first unanswered checkpoint between two positions of the player, pausing it. */
  const cross = useCallback((player, from, to) => {
    if (!(to > from)) return;
    const hit = list.current.find((c) => !c.answered && c.seconds > from && c.seconds <= to);
    if (!hit || activeRef.current?.id === hit.id) return;
    // A question with an answer being typed stays; the one passed comes up next time the video passes it.
    if (activeRef.current && typing.current) return;
    const wasPlaying = !player.paused;
    if (wasPlaying) player.pause();
    const focus = focusIsFree();
    setProblem(null);
    setActive({ id: hit.id, reason: 'reached', wasPlaying, focus });
    // Focus stays where the person is working (the coach, say): the question is announced instead.
    if (!focus) setSaid(`The video paused for a question at ${formatClock(hit.seconds * 1000)}: ${hit.question}`);
  }, []);

  const events = useMemo(() => ({
    onPlaying: () => { played.current = true; },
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
  }), [cross]);

  const choose = useCallback((id) => { setProblem(null); typing.current = false; setActive({ id, reason: 'chosen', wasPlaying: false, focus: true }); }, []);
  const close = useCallback(() => { setActive(null); setProblem(null); typing.current = false; }, []);
  const noteTyping = useCallback((value) => { typing.current = value; }, []);
  const setRemaining = useCallback((remaining) => {
    setState((old) => (old.phase === 'ok' && old.data.remaining !== remaining ? { ...old, data: { ...old.data, remaining } } : old));
  }, []);

  /** Sends an answer. Resolves to true when it was stored (assessed, waiting or failed), false otherwise. */
  const answer = useCallback(async (checkpointId, text) => {
    if (sending || current.phase !== 'ok') return false;
    const id = current.lessonId;
    if (!text.trim()) { setProblem({ kind: 'error', message: 'Write your answer first.' }); return false; }
    setSending(true);
    setProblem(null);
    setSaid('Sending your answer…');
    // Nothing that comes back after the person has moved to another lesson may change this one's screen.
    const stillHere = () => lessonRef.current === id;
    try {
      const data = await api(`/learn/checkpoints/${checkpointId}/answers`, { method: 'POST', body: { answer: text } });
      remainingHeard.current?.(data.remaining);
      if (!stillHere()) return false;
      setState((old) => (old.phase === 'ok' && old.lessonId === id
        ? { ...old, data: { ...old.data, remaining: data.remaining, checkpoints: old.data.checkpoints.map((c) => (c.id === checkpointId ? data.checkpoint : c)) } }
        : old));
      const a = data.answer;
      setSaid(a.status === 'assessed' ? `Your answer was assessed: ${VERDICT_WORDS[a.verdict] ?? a.verdict}.`
        : a.status === 'pending' ? 'Your answer is saved and waiting to be assessed.' : a.error ?? 'Your answer could not be assessed. Answer again.');
      return true;
    } catch (err) {
      if (err.status === 429) remainingHeard.current?.(0);
      if (!stillHere()) return false;
      setSaid('');
      if (err.status === 404) { setActive(null); setState({ phase: 'hidden', lessonId: id }); return false; }
      if (err.status === 429) {
        setProblem({ kind: 'limit', message: err.message });
        setState((old) => (old.phase === 'ok' && old.lessonId === id ? { ...old, data: { ...old.data, remaining: 0 } } : old));
      } else {
        setProblem({ kind: 'error', message: err.message });
        if (err.status === 409) load();
      }
      return false;
    } finally {
      if (stillHere()) setSending(false);
    }
  }, [sending, current.phase, current.lessonId, load]);

  const shown = active && checkpoints.find((c) => c.id === active.id) ? active : null;
  return { state: current, reload: load, events, setStart, active: shown, choose, close, answer, sending, problem, said, noteTyping, setRemaining };
}
