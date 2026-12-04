import { useId, useRef, useState } from 'react';
import { api, upload } from '../api.js';
import { usePolling } from '../usePolling.js';
import Icon from './Icon.jsx';
import ConfirmDialog from './lesson/ConfirmDialog.jsx';
import { formatSize } from './lesson/format.js';
import { labelClass, primaryButton, smallButton, smallDangerButton } from './ui.js';

const alertClass = 'rounded-sm border border-danger bg-danger-soft px-3 py-2 text-danger';

function SopStatus({ material }) {
  switch (material.status) {
    case 'processing': return <span className="inline-flex items-center gap-1 text-ink-soft"><Icon name="progress_activity" className="animate-spin !text-base" />Reading the text…</span>;
    case 'ready': return <span className="inline-flex items-center gap-1 font-semibold text-success"><Icon name="check_circle" className="!text-base" />Ready</span>;
    case 'no_text': return <span className="text-amber-800">No text found: this may be a scanned document</span>;
    default: return <span className="text-danger">Could not read the text{material.extractError ? `: ${material.extractError}` : '.'}</span>;
  }
}

/**
 * A list of SOP documents with their status, shared by the course page and the lesson editor.
 * `uploadPath` is null to hide the upload form. `deleteNote` follows the file name in the delete confirmation.
 * `onChanged` reloads the list; it must not unmount this section, or focus and announcements are lost.
 */
export default function SopSection({ sops: unsorted, uploadPath, canDelete, deleteNote, onChanged, intro, headingLevel = 3 }) {
  const sops = [...unsorted].sort((a, b) => a.position - b.position || a.id - b.id);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState('');
  const [chosen, setChosen] = useState(false);
  const [toDelete, setToDelete] = useState(null);
  const fileRef = useRef(null);
  const headingRef = useRef(null);
  const id = useId();
  const Heading = `h${headingLevel}`;

  // The extraction runs in the background (cron): keep asking while any SOP is still being read.
  usePolling(onChanged, sops.some((m) => m.status === 'processing'), 5000);

  async function onUpload(event) {
    event.preventDefault();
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
      setMessage(`Uploaded ${file.name}. The text is being read.`);
      await onChanged();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  }

  async function retry(material) {
    setBusy(`retry-${material.id}`);
    setError('');
    try {
      await api(`/materials/${material.id}/retry`, { method: 'POST' });
      await onChanged();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  }

  async function remove() {
    await api(`/materials/${toDelete.id}`, { method: 'DELETE' });
    setToDelete(null);
    setMessage('SOP deleted.');
    await onChanged();
    headingRef.current?.focus();
  }

  return (
    <section aria-labelledby={`${id}-heading`}>
      <Heading id={`${id}-heading`} ref={headingRef} tabIndex={-1} className={`mb-1 font-bold focus:outline-none ${headingLevel === 2 ? 'text-lg' : 'text-base'}`}>SOPs</Heading>
      {intro && <p className="mb-1">{intro}</p>}
      {uploadPath && <p className="mb-3 text-ink-soft">PDF, Word (.docx), text or Markdown files, up to 20 MB each.</p>}
      <p role="status" className="sr-only">{message}</p>
      {error && <p role="alert" className={`mb-3 ${alertClass}`}>{error}</p>}

      {sops.length === 0 ? (
        <p className="mb-3 rounded-sm border border-dashed border-line px-3 py-4 text-ink-soft">No SOPs yet.</p>
      ) : (
        <ul className="mb-4 space-y-2">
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

      {uploadPath && (
        <form onSubmit={onUpload} className="rounded-sm border border-line p-3">
          <label htmlFor={`${id}-file`} className={labelClass}>SOP file</label>
          <input
            id={`${id}-file`}
            ref={fileRef}
            type="file"
            accept=".pdf,.docx,.txt,.md"
            onChange={(e) => setChosen(!!e.target.files?.length)}
            className="block w-full text-sm file:mr-3 file:rounded-sm file:border file:border-line file:bg-surface file:px-3 file:py-1.5 file:font-semibold"
          />
          <p className="mt-2 flex items-start gap-1.5 text-sm font-semibold text-amber-800"><Icon name="info" className="!text-base text-amber-600" />Do not upload customer or personal data.</p>
          <div className="mt-3">
            <button type="submit" disabled={busy === 'upload' || !chosen} className={primaryButton}>
              <Icon name="upload_file" />{busy === 'upload' ? 'Uploading…' : 'Upload SOP'}
            </button>
          </div>
        </form>
      )}

      {toDelete && (
        <ConfirmDialog title="Delete this SOP?" confirmLabel="Delete SOP" busyLabel="Deleting…" onConfirm={remove} onClose={() => setToDelete(null)}>
          <p className="break-words">{toDelete.originalName} {deleteNote}</p>
        </ConfirmDialog>
      )}
    </section>
  );
}
