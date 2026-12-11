import { useEffect, useRef, useState } from 'react';
import { api } from '../../api.js';
import { smallButton } from '../ui.js';
import { formatClock } from './format.js';

/**
 * What is said in the video, for learners who prefer to read (FR-LRN-01): the content of the lesson page's Transcript
 * tab. The text is fetched the first time `shown` is true. Key it by lesson so one transcript is never shown under another.
 */
export default function LearnerTranscript({ path, shown }) {
  const [state, setState] = useState({ phase: 'idle' }); // idle | loading | ok | error
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  async function load() {
    setState({ phase: 'loading' });
    try {
      const { segments } = await api(path);
      if (mounted.current) setState({ phase: 'ok', segments });
    } catch (err) {
      if (mounted.current) setState({ phase: 'error', message: err.message });
    }
  }

  const asked = useRef(false);
  useEffect(() => {
    if (shown && !asked.current) { asked.current = true; load(); }
  });

  return (
    <div>
      {(state.phase === 'loading' || state.phase === 'idle') && <p role="status" className="text-ink-soft">Loading the transcript…</p>}
      {state.phase === 'error' && (
        <div role="alert" className="space-y-2">
          <p className="text-danger">{state.message}</p>
          <button type="button" onClick={load} className={smallButton}>Try again</button>
        </div>
      )}
      {state.phase === 'ok' && state.segments.length === 0 && <p className="text-ink-soft">This video has no transcript.</p>}
      {state.phase === 'ok' && state.segments.length > 0 && (
        // Focusable so that keyboard users can scroll a long transcript.
        <ol tabIndex={0} aria-label="What is said, with times" className="max-h-96 space-y-3 overflow-y-auto pr-2">
          {state.segments.map((s, i) => (
            <li key={i} className="flex gap-3">
              <span className="shrink-0 pt-0.5 text-sm tabular-nums text-ink-soft">{formatClock(s.startMs)}</span>
              <span className="min-w-0 break-words">{s.text}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
