import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api.js';
import { useUnsavedWarning } from '../../useUnsavedWarning.js';
import Icon from '../Icon.jsx';
import { ErrorState, Loading } from '../States.jsx';
import { card, inputClass, primaryButton, secondaryButton } from '../ui.js';
import { formatClock } from './format.js';

function Shell({ children }) {
  return (
    <section aria-labelledby="transcript-heading" className={card}>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <span className="rounded-sm bg-surface-high px-2 py-0.5 text-xs font-bold">Step 2</span>
        <h2 id="transcript-heading" className="text-lg font-bold">Transcript</h2>
      </div>
      {children}
    </section>
  );
}

function TranscriptEditor({ video, version, onChanged }) {
  const [data, setData] = useState(null); // { checked, segments }
  const [error, setError] = useState('');
  const [edits, setEdits] = useState({}); // segment id -> unsaved text
  const [busy, setBusy] = useState('');
  const [saveError, setSaveError] = useState('');
  const [announcement, setAnnouncement] = useState('');
  const seq = useRef(0);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    setError('');
    try {
      const result = await api(`/videos/${video.id}/transcript`);
      if (mine === seq.current) setData(result);
    } catch (err) {
      if (mine === seq.current) setError(err.message);
    }
  }, [video.id]);
  useEffect(() => {
    load();
    return () => { seq.current += 1; };
  }, [load]);

  const changed = data ? data.segments.filter((s) => edits[s.id] !== undefined && edits[s.id] !== s.text) : [];
  useUnsavedWarning(changed.length > 0);

  async function send(kind, checked) {
    // Segments whose text now equals the saved text are not sent. Empty text is refused before the request.
    const blank = changed.find((s) => !edits[s.id].trim());
    if (blank) { setSaveError(`The text at ${formatClock(blank.startMs)} is empty. Write the words that are spoken there, or put back the original text.`); return; }
    setBusy(kind);
    setSaveError('');
    setAnnouncement('');
    try {
      const body = { segments: changed.map((s) => ({ id: s.id, text: edits[s.id] })) };
      if (checked !== undefined) body.checked = checked;
      const result = await api(`/videos/${video.id}/transcript`, { method: 'PUT', body });
      setData(result);
      setEdits({}); // only now: a failed save keeps every edit on screen
      setAnnouncement(kind === 'save' ? 'Corrections saved.' : result.checked ? 'Transcript marked as checked.' : 'Transcript marked as not checked.');
      await onChanged();
    } catch (err) {
      setSaveError(err.message);
    } finally {
      setBusy('');
    }
  }

  if (error && !data) return <ErrorState message={error} onRetry={load} />;
  if (!data) return <Loading label="Loading the transcript…" />;

  return (
    <div className="space-y-4">
      <p>Read the transcript while you watch, and correct internal terms the captions got wrong.</p>
      {version.status === 'published' && (
        <p className="rounded-sm border border-line bg-surface-low px-3 py-2 text-ink-soft">
          Corrections to a published lesson apply at once and do not create a new draft.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <span className={`rounded-sm px-2 py-0.5 text-xs font-semibold ${data.checked ? 'bg-success-soft text-success' : 'bg-amber-50 border border-amber-200 text-amber-800'}`}>
          {data.checked ? 'Checked' : 'Not checked yet'}
        </span>
        <button type="button" onClick={() => send('check', !data.checked)} disabled={!!busy} className={secondaryButton}>
          <Icon name={data.checked ? 'remove_done' : 'done_all'} />
          {busy === 'check' ? 'Saving…' : data.checked ? 'Mark as not checked' : 'Mark as checked'}
        </button>
      </div>

      {saveError && <p role="alert" className="rounded-sm border border-danger bg-danger-soft px-3 py-2 text-danger">{saveError}</p>}
      <p role="status" className="text-sm font-semibold text-success">{announcement}</p>

      {data.segments.length === 0 ? (
        <p className="text-ink-soft">The transcript has no text.</p>
      ) : (
        <ol className="max-h-[32rem] space-y-3 overflow-y-auto rounded-sm border border-line bg-surface-low p-3">
          {data.segments.map((s) => {
            const value = edits[s.id] ?? s.text;
            const dirty = edits[s.id] !== undefined && edits[s.id] !== s.text;
            return (
              <li key={s.id}>
                <label htmlFor={`segment-${s.id}`} className="mb-1 flex items-center gap-2 text-xs font-semibold">
                  Text at {formatClock(s.startMs)}
                  {dirty && <span className="rounded-sm bg-amber-50 px-1.5 py-0.5 font-semibold text-amber-800 border border-amber-200">Edited, not saved</span>}
                </label>
                <textarea
                  id={`segment-${s.id}`}
                  value={value}
                  onChange={(e) => setEdits((prev) => ({ ...prev, [s.id]: e.target.value }))}
                  rows={2}
                  maxLength={2000}
                  className={inputClass}
                />
              </li>
            );
          })}
        </ol>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={() => send('save')} disabled={!!busy || changed.length === 0} className={primaryButton}>
          {busy === 'save' ? 'Saving…' : 'Save corrections'}
        </button>
        {changed.length > 0 && <span className="text-sm text-ink-soft">{changed.length} {changed.length === 1 ? 'segment' : 'segments'} changed, not saved.</span>}
      </div>
    </div>
  );
}

/** Step 2: read and correct the transcript of this version's video. Nothing is shown when there is no video. */
export default function TranscriptPanel({ version, onChanged }) {
  const video = version.video;
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState('');
  if (!video) return null;

  async function retry() {
    setRetrying(true);
    setRetryError('');
    try {
      await api(`/videos/${video.id}/transcript/retry`, { method: 'POST' });
      await onChanged();
    } catch (err) {
      setRetryError(err.message);
    } finally {
      setRetrying(false);
    }
  }

  return (
    <Shell>
      {video.transcriptStatus === 'ready' && <TranscriptEditor key={video.id} video={video} version={version} onChanged={onChanged} />}
      {video.transcriptStatus === 'pending' && (
        <p>The transcript is being prepared. This takes a few minutes after the video is ready.</p>
      )}
      {video.transcriptStatus === 'none' && (
        <p className="text-ink-soft">The transcript starts once the video is ready.</p>
      )}
      {video.transcriptStatus === 'failed' && (
        <div className="space-y-3">
          {retryError && <p role="alert" className="rounded-sm border border-danger bg-danger-soft px-3 py-2 text-danger">{retryError}</p>}
          <p className="rounded-sm border border-danger bg-danger-soft px-3 py-2 text-danger">The transcript could not be prepared.</p>
          <button type="button" onClick={retry} disabled={retrying} className={primaryButton}>
            <Icon name="refresh" />{retrying ? 'Trying again…' : 'Try again'}
          </button>
        </div>
      )}
    </Shell>
  );
}
