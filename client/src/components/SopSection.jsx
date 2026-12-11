import { useEffect, useId, useRef, useState } from 'react';
import { api, ApiError, upload } from '../api.js';
import { usePolling } from '../usePolling.js';
import Icon from './Icon.jsx';
import ConfirmDialog from './lesson/ConfirmDialog.jsx';
import { formatSize } from './lesson/format.js';
import { labelClass, primaryButton, smallButton, smallDangerButton } from './ui.js';

const alertClass = 'rounded-sm border border-danger bg-danger-soft px-3 py-2 text-danger';

function SopStatus({ material }) {
  switch (material.status) {
    case 'processing': return <span className="inline-flex items-center gap-1 text-ink-soft"><Icon name="progress_activity" className="animate-spin !text-base" />Checking the document…</span>;
    case 'ready': return <span className="inline-flex items-center gap-1 font-semibold text-success"><Icon name="check_circle" className="!text-base" />Ready</span>;
    case 'no_text': return <span className="text-amber-800">No text found: this may be a scanned document</span>;
    default: return <span className="text-danger">Could not read the text{material.extractError ? `: ${material.extractError}` : '.'}</span>;
  }
}

/**
 * The SOP document of a lesson version with its status, Download and (on a draft) Delete (FR-DOC-01). A lesson has one
 * document, so the upload form is shown only while there is none. `uploadPath` is null on a version that cannot change.
 * `onChanged` reloads the version; it must not unmount this section, or focus and announcements are lost.
 */
export default function SopSection({ sops: unsorted, uploadPath, canDelete, onChanged }) {
  const sops = [...unsorted].sort((a, b) => a.position - b.position || a.id - b.id);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState('');
  const [chosen, setChosen] = useState(false);
  const [toDelete, setToDelete] = useState(null);
  const fileRef = useRef(null);
  const listRef = useRef(null);
  const wantedTimer = useRef(null);
  useEffect(() => () => clearTimeout(wantedTimer.current), []); // no timer outlives the section
  const wanted = useRef(null); // where focus goes once the page shows the result: 'document' or 'upload'
  const id = useId();
  const showForm = !!uploadPath && sops.length === 0;

  // The button or form that was used goes away when the list changes: focus moves on to what replaces it.
  useEffect(() => {
    if (!wanted.current) return;
    if (wanted.current === 'upload' && showForm) fileRef.current?.focus();
    else if (wanted.current === 'document' && sops.length > 0) listRef.current?.focus();
    else return;
    wanted.current = null;
  });

  // The extraction runs in the background (cron): keep asking while any SOP is still being read.
  usePolling(onChanged, sops.some((m) => m.status === 'processing'), 5000);

  // A refusal is shown here. A lesson that is gone or no longer ours (403, 404) or has changed meanwhile (409) is also reloaded, so that the page shows how it is now.
  function fail(err) {
    setError(err.message);
    if (err instanceof ApiError && [403, 404, 409].includes(err.status)) {
      if (err.status === 409) { wanted.current = 'document'; clearTimeout(wantedTimer.current); wantedTimer.current = setTimeout(() => { wanted.current = null; }, 3000); } // the upload form may go away: focus moves to the document
      onChanged()?.catch?.(() => {});
    }
  }

  async function onUpload(event) {
    event.preventDefault();
    if (busy) return;
    const file = fileRef.current?.files?.[0];
    if (!file) { setError('Choose a file first.'); return; }
    setBusy('upload');
    setError('');
    setMessage('');
    try {
      const body = new FormData();
      body.append('type', 'sop');
      body.append('caption', '');
      body.append('file', file);
      await upload(uploadPath, body);
      fileRef.current.value = '';
      setChosen(false);
      setMessage(`Uploaded ${file.name}. It is being checked.`);
      wanted.current = 'document';
      await onChanged();
    } catch (err) {
      wanted.current = null;
      fail(err);
    } finally {
      setBusy('');
    }
  }

  async function retry(material) {
    setBusy(`retry-${material.id}`);
    setError('');
    setMessage('');
    listRef.current?.focus(); // the Try again button goes away once the document is being read again
    try {
      await api(`/materials/${material.id}/retry`, { method: 'POST' });
      setMessage('Checking the document again.');
      await onChanged();
    } catch (err) {
      wanted.current = null;
      fail(err);
    } finally {
      setBusy('');
    }
  }

  async function remove() {
    try {
      await api(`/materials/${toDelete.id}`, { method: 'DELETE' });
    } catch (err) {
      if (err instanceof ApiError && [403, 404].includes(err.status)) { setToDelete(null); fail(err); }
      throw err;
    }
    setToDelete(null);
    setMessage('SOP document deleted. You can upload another.');
    wanted.current = 'upload';
    await onChanged();
  }

  return (
    <section aria-labelledby={`${id}-heading`}>
      <h3 id={`${id}-heading`} className="sr-only">SOP document</h3>
      {showForm && <p className="mb-3 text-ink-soft">One document per lesson: PDF, text or Markdown, up to 20 MB. Learners read it on screen and cannot download it.</p>}
      {/* Always in the page, so that screen readers hear the messages when they arrive. */}
      <p role="status" className="sr-only">{message}</p>
      {error && <p role="alert" className={`mb-3 ${alertClass}`}>{error}</p>}

      {sops.length === 0 ? (
        <p className="mb-3 rounded-sm border border-dashed border-line px-3 py-4 text-ink-soft">{uploadPath ? 'No document yet.' : 'No document. This version cannot change.'}</p>
      ) : (
        <ul ref={listRef} tabIndex={-1} aria-label="SOP document" className="mb-4 space-y-2 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-primary">
          {sops.map((m) => (
            <li key={m.id} className="flex flex-col gap-2 rounded-sm border border-line bg-surface-low p-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <p className="flex items-center gap-2 break-words font-semibold"><Icon name="description" className="shrink-0 text-primary" /><span className="min-w-0 break-all">{m.originalName}</span></p>
                <p className="mt-1 text-sm"><span className="text-ink-soft">{formatSize(m.size)} · </span><SopStatus material={m} /></p>
              </div>
              <div className="flex flex-wrap gap-2">
                {['no_text', 'failed'].includes(m.status) && (
                  <button type="button" onClick={() => retry(m)} disabled={!!busy} className={smallButton}>
                    <Icon name="refresh" className="!text-base" />{busy === `retry-${m.id}` ? 'Trying again…' : 'Try again'}<span className="sr-only">: {m.originalName}</span>
                  </button>
                )}
                <a href={`/api/materials/${m.id}/download`} className={smallButton}>
                  <Icon name="download" className="!text-base" />Download<span className="sr-only">: {m.originalName}</span>
                </a>
                {canDelete && (
                  <button type="button" onClick={() => { setMessage(''); setToDelete(m); }} disabled={!!busy} className={smallDangerButton}>
                    <Icon name="delete" className="!text-base" />Delete<span className="sr-only">: {m.originalName}</span>
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {showForm && (
        <form onSubmit={onUpload} className="rounded-sm border border-line p-3">
          <label htmlFor={`${id}-file`} className={labelClass}>SOP file (PDF, text or Markdown, up to 20 MB)</label>
          <input
            id={`${id}-file`}
            ref={fileRef}
            type="file"
            accept=".pdf,.txt,.md"
            onChange={(e) => setChosen(!!e.target.files?.length)}
            className="block w-full text-sm file:mr-3 file:rounded-sm file:border file:border-line file:bg-surface file:px-3 file:py-1.5 file:font-semibold"
          />
          <p className="mt-2 flex items-start gap-1.5 text-sm font-semibold text-amber-800"><Icon name="info" className="!text-base text-amber-600" />Do not upload customer or personal data.</p>
          <div className="mt-3">
            <button type="submit" disabled={!chosen} aria-disabled={busy === 'upload'} className={`${primaryButton} aria-disabled:cursor-wait aria-disabled:opacity-70`}>
              <Icon name="upload_file" />{busy === 'upload' ? 'Uploading…' : 'Upload SOP'}
            </button>
          </div>
        </form>
      )}

      {toDelete && (
        <ConfirmDialog title="Delete this SOP?" confirmLabel="Delete SOP" busyLabel="Deleting…" onConfirm={remove} onClose={() => setToDelete(null)}>
          <p className="break-words">{toDelete.originalName} is removed from this draft. Other versions that use the same file keep it.</p>
        </ConfirmDialog>
      )}
    </section>
  );
}
