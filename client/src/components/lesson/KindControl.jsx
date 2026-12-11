import { useRef, useState } from 'react';
import { api, ApiError } from '../../api.js';
import { card, secondaryButton } from '../ui.js';
import KindWord from './KindWord.jsx';

/**
 * The kind of lesson (FR-DOC-01). It can be changed only while the lesson is one draft with no video and no document;
 * the server decides and its refusal is shown here, so a change made elsewhere meanwhile is explained.
 * `onChanged` reloads the lesson and the version; `onDenied` shows the no-access state.
 */
export default function KindControl({ lesson, version, onChanged, onDenied }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const region = useRef(null);
  const button = useRef(null);

  const isSop = lesson.kind === 'sop';
  const canChange = lesson.versions.length === 1 && version.status === 'draft' && !version.video
    && !version.materials.some((m) => m.type === 'sop');
  const target = isSop ? 'video' : 'sop';

  async function change() {
    if (busy) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await api(`/lessons/${lesson.id}`, { method: 'PATCH', body: { kind: target } });
      setMessage(target === 'sop' ? 'This is now an SOP lesson.' : 'This is now a video lesson.');
    } catch (err) {
      if (err instanceof ApiError && [403, 404].includes(err.status)) { onDenied(); return; }
      setError(err.message);
    }
    try { await onChanged(); } catch { /* the page shows its own error */ }
    setBusy(false);
    // The button may be gone after a refusal (the lesson has changed): focus must not fall back to the page body.
    setTimeout(() => { // after the reloaded lesson has been drawn
      if (!document.activeElement || document.activeElement === document.body) (button.current ?? region.current)?.focus();
    }, 150);
  }

  return (
    <section ref={region} tabIndex={-1} aria-labelledby="kind-heading" className={`${card} space-y-3 outline-none focus-visible:ring-2 focus-visible:ring-primary`}>
      <h2 id="kind-heading" className="text-lg font-bold">Kind of lesson</h2>
      <p className="flex flex-wrap items-center gap-2">
        <KindWord kind={lesson.kind} />
        <span>{isSop ? 'Learners read one document on screen and mark it as read.' : 'Learners watch one video.'}</span>
      </p>
      <p role="status" className="sr-only">{message}</p>
      {error && <p role="alert" className="break-words rounded-sm border border-danger bg-danger-soft px-3 py-2 text-danger">{error}</p>}
      {canChange ? (
        <div>
          <button ref={button} type="button" onClick={change} aria-disabled={busy} className={`${secondaryButton} aria-disabled:cursor-wait aria-disabled:opacity-70`}>
            {busy ? 'Changing…' : isSop ? 'Change to video lesson' : 'Change to SOP lesson'}
          </button>
          <p className="mt-1 text-xs text-ink-soft">Possible only until a video or document is added or a second version exists.</p>
        </div>
      ) : (
        <p className="text-sm text-ink-soft">The kind is fixed once a video or document is added or the lesson has more than one version.</p>
      )}
    </section>
  );
}
