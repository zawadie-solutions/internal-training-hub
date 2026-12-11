import { useEffect, useMemo, useRef } from 'react';
import { api } from './api.js';
import { useAuth } from './auth.jsx';
import { createWatchReporter, createWatchStore } from './watchReporter.js';

const EVERY_MS = 15_000;
const FLUSH_MS = 3_000;
// The reporter of each lesson now on screen, so that the coach can have its seconds sent before asking (D2).
const reporters = new Map();

/**
 * Sends the lesson's played seconds not yet reported and waits for the answer, at most `limitMs`, so that the coach
 * answers from what has really been watched (D2). Resolves (never rejects) at once when no video of that lesson is open.
 */
export function flushWatched(lessonId, limitMs = FLUSH_MS) {
  const reporter = reporters.get(String(lessonId));
  if (!reporter) return Promise.resolve();
  let timer;
  const limit = new Promise((resolve) => { timer = setTimeout(resolve, limitMs); });
  return Promise.race([reporter.flush().catch(() => {}), limit]).finally(() => clearTimeout(timer));
}

/**
 * Reports played seconds every 15 seconds and on pause, end, page hide and leaving the lesson (spec section 11).
 * Opening the lesson first sends anything an earlier visit in this tab could not deliver.
 * Returns the event handlers for the player.
 */
export function useWatchReporting(lessonId, onSaved) {
  const userId = useAuth().user?.id;
  const saved = useRef(onSaved);
  saved.current = onSaved;

  const reporter = useMemo(() => createWatchReporter({
    store: createWatchStore(`watched:${userId}:${lessonId}`),
    post: (body, { keepalive }) => api(`/progress/lessons/${lessonId}/watched`, { method: 'POST', body, keepalive }),
    onSaved: (result) => saved.current?.(result),
  }), [userId, lessonId]);

  useEffect(() => {
    const key = String(lessonId);
    reporters.set(key, reporter);
    reporter.report();
    const timer = setInterval(() => reporter.report(), EVERY_MS);
    const leave = () => reporter.report({ closing: true });
    const hide = () => { if (document.visibilityState === 'hidden') leave(); };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', leave);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', leave);
      if (reporters.get(key) === reporter) reporters.delete(key);
      leave();
    };
  }, [reporter, lessonId]);

  return reporter.events;
}
