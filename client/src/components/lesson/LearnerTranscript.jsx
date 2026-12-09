import { useEffect, useId, useRef, useState } from 'react';
import { api } from '../../api.js';
import Icon from '../Icon.jsx';
import { card, secondaryButton, smallButton } from '../ui.js';
import { formatClock } from './format.js';

/**
 * A button under the video that shows what is said, for learners who prefer to read (FR-LRN-01).
 * The text is fetched the first time it is opened. Key it by lesson so one transcript is never shown under another.
 */
export default function LearnerTranscript({ path }) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState({ phase: 'idle' }); // idle | loading | ok | error
  const panelId = useId();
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

  function toggle() {
    if (!open && state.phase !== 'ok' && state.phase !== 'loading') load();
    setOpen(!open);
  }

  return (
    <div>
      <button type="button" onClick={toggle} aria-expanded={open} aria-controls={panelId} className={secondaryButton}>
        <Icon name="article" />{open ? 'Hide transcript' : 'Show transcript'}
      </button>
      <section id={panelId} aria-label="Transcript" hidden={!open} className={`${card} mt-3`}>
        <h2 className="mb-3 text-lg font-bold">Transcript</h2>
        {state.phase === 'loading' && <p role="status" className="text-ink-soft">Loading the transcript…</p>}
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
      </section>
    </div>
  );
}
