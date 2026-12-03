import { useCallback, useEffect, useRef, useState } from 'react';
import { api, upload } from '../../api.js';
import { usePolling } from '../../usePolling.js';
import { useUnsavedWarning } from '../../useUnsavedWarning.js';
import Icon from '../Icon.jsx';
import { card, inputClass, labelClass, primaryButton, smallButton, smallDangerButton } from '../ui.js';
import ConfirmDialog from './ConfirmDialog.jsx';
import { formatSize } from './format.js';

const alertClass = 'rounded-sm border border-danger bg-danger-soft px-3 py-2 text-danger';
const byPosition = (a, b) => a.position - b.position || a.id - b.id;

function SopStatus({ material }) {
  switch (material.status) {
    case 'processing': return <span className="inline-flex items-center gap-1 text-ink-soft"><Icon name="progress_activity" className="animate-spin !text-base" />Reading the text…</span>;
    case 'ready': return <span className="inline-flex items-center gap-1 font-semibold text-success"><Icon name="check_circle" className="!text-base" />Ready</span>;
    case 'no_text': return <span className="text-amber-800">No text found: this may be a scanned document</span>;
    default: return <span className="text-danger">Could not read the text{material.extractError ? `: ${material.extractError}` : '.'}</span>;
  }
}

function SopSection({ version, isDraft, onChanged }) {
  const sops = version.materials.filter((m) => m.type === 'sop').sort(byPosition);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState('');
  const [chosen, setChosen] = useState(false);
  const [toDelete, setToDelete] = useState(null);
  const fileRef = useRef(null);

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
      await upload(`/materials/for-version/${version.id}`, body);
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
    document.getElementById('sop-heading')?.focus();
  }

  return (
    <section aria-labelledby="sop-heading">
      <h3 id="sop-heading" tabIndex={-1} className="mb-1 text-base font-bold focus:outline-none">SOPs</h3>
      <p className="mb-3 text-ink-soft">PDF, Word (.docx), text or Markdown files, up to 20 MB each.</p>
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
                {isDraft && (
                  <button type="button" onClick={() => { setMessage(''); setToDelete(m); }} disabled={!!busy} className={smallDangerButton}>
                    <Icon name="delete" className="!text-base" />Delete<span className="sr-only">: {m.originalName}</span>
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {isDraft && (
        <form onSubmit={onUpload} className="rounded-sm border border-line p-3">
          <label htmlFor="sop-file" className={labelClass}>SOP file</label>
          <input
            id="sop-file"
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
          <p>{toDelete.originalName} is removed from this draft. Other versions that use the same file keep it.</p>
        </ConfirmDialog>
      )}
    </section>
  );
}

function Screenshot({ material, index, count, isDraft, busy, onMove, onSaveCaption, onDelete, onDirty }) {
  const [caption, setCaption] = useState(material.caption);
  useEffect(() => { setCaption(material.caption); }, [material.caption]);
  const changed = caption.trim() !== material.caption;
  // Tell the section while this caption has an unsaved edit (and when the row goes away).
  useEffect(() => {
    onDirty(material.id, changed);
    return () => onDirty(material.id, false);
  }, [material.id, changed, onDirty]);
  return (
    <li className="flex flex-col gap-3 rounded-sm border border-line bg-surface-low p-3 sm:flex-row">
      <img
        src={`/api/materials/${material.id}/download`}
        alt={material.caption}
        loading="lazy"
        className="h-32 w-full rounded-sm border border-line bg-surface object-contain sm:w-48 sm:shrink-0"
      />
      <div className="min-w-0 flex-1 space-y-2">
        <p className="text-xs font-bold text-ink-soft"><span className="sr-only">Screenshot </span>#{index + 1} of {count}</p>
        {isDraft ? (
          <>
            <label htmlFor={`caption-${material.id}`} className={labelClass}>Caption</label>
            <input
              id={`caption-${material.id}`}
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
              maxLength={300}
              className={inputClass}
            />
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => onSaveCaption(material, caption)} disabled={!!busy || !changed} className={smallButton}>
                {busy === `caption-${material.id}` ? 'Saving…' : 'Save caption'}<span className="sr-only"> for screenshot {index + 1}</span>
              </button>
              <button type="button" id={`shot-up-${material.id}`} onClick={() => onMove(index, -1)} disabled={!!busy || index === 0} className={smallButton}>
                <Icon name="arrow_upward" className="!text-base" />Move up<span className="sr-only">: screenshot {index + 1}</span>
              </button>
              <button type="button" id={`shot-down-${material.id}`} onClick={() => onMove(index, 1)} disabled={!!busy || index === count - 1} className={smallButton}>
                <Icon name="arrow_downward" className="!text-base" />Move down<span className="sr-only">: screenshot {index + 1}</span>
              </button>
              <button type="button" onClick={() => onDelete(material)} disabled={!!busy} className={smallDangerButton}>
                <Icon name="delete" className="!text-base" />Delete<span className="sr-only">: screenshot {index + 1}</span>
              </button>
            </div>
          </>
        ) : (
          <p className="break-words font-semibold">{material.caption}</p>
        )}
      </div>
    </li>
  );
}

function ScreenshotSection({ version, isDraft, onChanged, onGuard }) {
  const shots = version.materials.filter((m) => m.type === 'screenshot').sort(byPosition);
  const [dirtyIds, setDirtyIds] = useState(() => new Set());
  const setDirty = useCallback((id, dirty) => setDirtyIds((prev) => {
    if (prev.has(id) === dirty) return prev;
    const next = new Set(prev);
    if (dirty) next.add(id); else next.delete(id);
    return next;
  }), []);
  const hasDirty = dirtyIds.size > 0;
  useUnsavedWarning(hasDirty);
  useEffect(() => {
    onGuard?.('captions', hasDirty);
    return () => onGuard?.('captions', false);
  }, [hasDirty, onGuard]);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState('');
  const [chosen, setChosen] = useState(false);
  const [caption, setCaption] = useState('');
  const [hidden, setHidden] = useState(false);
  const [toDelete, setToDelete] = useState(null);
  const fileRef = useRef(null);
  const pendingFocus = useRef(null);

  // After a move, focus goes back to the same button, or to its twin when the screenshot reached an end of the list.
  useEffect(() => {
    const target = pendingFocus.current;
    if (!target) return;
    pendingFocus.current = null;
    const wanted = document.getElementById(`shot-${target.dir}-${target.id}`);
    const twin = document.getElementById(`shot-${target.dir === 'up' ? 'down' : 'up'}-${target.id}`);
    (wanted && !wanted.disabled ? wanted : twin)?.focus();
  }, [version.materials]);

  const ready = chosen && caption.trim() && hidden;

  async function onUpload(event) {
    event.preventDefault();
    const file = fileRef.current?.files?.[0];
    if (!file || !caption.trim() || !hidden) return;
    setBusy('upload');
    setError('');
    setMessage('');
    try {
      const body = new FormData();
      body.append('type', 'screenshot');
      body.append('caption', caption);
      body.append('piiConfirmed', 'true');
      body.append('file', file);
      await upload(`/materials/for-version/${version.id}`, body);
      fileRef.current.value = '';
      setChosen(false);
      setCaption('');
      setHidden(false);
      setMessage('Screenshot uploaded.');
      await onChanged();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  }

  async function onSaveCaption(material, text) {
    setBusy(`caption-${material.id}`);
    setError('');
    setMessage('');
    try {
      await api(`/materials/${material.id}`, { method: 'PATCH', body: { caption: text } });
      setMessage('Caption saved.');
      await onChanged();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  }

  async function onMove(index, delta) {
    const target = index + delta;
    if (target < 0 || target >= shots.length) return;
    const ids = shots.map((s) => s.id);
    const [moved] = ids.splice(index, 1);
    ids.splice(target, 0, moved);
    setBusy('move');
    setError('');
    pendingFocus.current = { id: moved, dir: delta < 0 ? 'up' : 'down' }; // before the request, so the reload's effect finds it
    try {
      await api(`/materials/order/${version.id}`, { method: 'PUT', body: { type: 'screenshot', materialIds: ids } });
      setMessage(`Screenshot moved to position ${target + 1} of ${shots.length}.`);
      await onChanged();
    } catch (err) {
      pendingFocus.current = null;
      setError(err.message);
    } finally {
      setBusy('');
    }
  }

  async function remove() {
    await api(`/materials/${toDelete.id}`, { method: 'DELETE' });
    setToDelete(null);
    setMessage('Screenshot deleted.');
    await onChanged();
    document.getElementById('shots-heading')?.focus();
  }

  return (
    <section aria-labelledby="shots-heading">
      <h3 id="shots-heading" tabIndex={-1} className="mb-1 text-base font-bold focus:outline-none">Screenshots</h3>
      <p className="mb-3 text-ink-soft">PNG, JPEG or WebP, up to 5 MB each. Learners see them in this order, with the caption.</p>
      <p role="status" className="sr-only">{message}</p>
      {error && <p role="alert" className={`mb-3 ${alertClass}`}>{error}</p>}

      {shots.length === 0 ? (
        <p className="mb-3 rounded-sm border border-dashed border-line px-3 py-4 text-ink-soft">No screenshots yet.</p>
      ) : (
        <ol className="mb-4 space-y-3">
          {shots.map((m, i) => (
            <Screenshot key={m.id} material={m} index={i} count={shots.length} isDraft={isDraft} busy={busy} onMove={onMove} onSaveCaption={onSaveCaption} onDelete={setToDelete} onDirty={setDirty} />
          ))}
        </ol>
      )}

      {isDraft && (
        <form onSubmit={onUpload} className="space-y-3 rounded-sm border border-line p-3">
          <div>
            <label htmlFor="shot-file" className={labelClass}>Screenshot file</label>
            <input
              id="shot-file"
              ref={fileRef}
              type="file"
              accept=".png,.jpg,.jpeg,.webp"
              onChange={(e) => setChosen(!!e.target.files?.length)}
              className="block w-full text-sm file:mr-3 file:rounded-sm file:border file:border-line file:bg-surface file:px-3 file:py-1.5 file:font-semibold"
            />
          </div>
          <div>
            <label htmlFor="shot-caption" className={labelClass}>Caption (required)</label>
            <input id="shot-caption" value={caption} onChange={(e) => setCaption(e.target.value)} maxLength={300} required className={inputClass} />
            <p className="mt-1 text-xs text-ink-soft">Say what the screenshot shows. Screen readers read this to learners.</p>
          </div>
          <label className="flex cursor-pointer items-start gap-2 rounded-sm has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-primary">
            <input type="checkbox" checked={hidden} onChange={(e) => setHidden(e.target.checked)} className="mt-0.5 size-4 shrink-0 accent-[#bb0045]" />
            <span>Customer and personal data is hidden in this screenshot</span>
          </label>
          <button type="submit" disabled={busy === 'upload' || !ready} className={primaryButton}>
            <Icon name="add_photo_alternate" />{busy === 'upload' ? 'Uploading…' : 'Upload screenshot'}
          </button>
        </form>
      )}

      {toDelete && (
        <ConfirmDialog title="Delete this screenshot?" confirmLabel="Delete screenshot" busyLabel="Deleting…" onConfirm={remove} onClose={() => setToDelete(null)}>
          <p>The screenshot &ldquo;{toDelete.caption}&rdquo; is removed from this draft. Other versions that use the same file keep it.</p>
        </ConfirmDialog>
      )}
    </section>
  );
}

/** Steps 3 and 4: SOPs and screenshots. Only a draft can change; other versions are read-only. */
export default function MaterialsPanel({ version, onChanged, onGuard }) {
  const isDraft = version.status === 'draft';
  return (
    <section aria-labelledby="materials-heading" className={`${card} space-y-8`}>
      <div className="flex flex-wrap items-center gap-3">
        <span className="rounded-sm bg-surface-high px-2 py-0.5 text-xs font-bold">Step 3</span>
        <h2 id="materials-heading" className="text-lg font-bold">Documents and screenshots</h2>
        {!isDraft && <span className="text-ink-soft">Read-only: only a draft can change.</span>}
      </div>
      <SopSection version={version} isDraft={isDraft} onChanged={onChanged} />
      <ScreenshotSection version={version} isDraft={isDraft} onChanged={onChanged} onGuard={onGuard} />
    </section>
  );
}
