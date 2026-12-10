import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../../api.js';
import { usePolling } from '../../usePolling.js';
import { useUnsavedWarning } from '../../useUnsavedWarning.js';
import Icon from '../Icon.jsx';
import Notice from '../Notice.jsx';
import { ErrorState, Loading, NoAccess } from '../States.jsx';
import { card, inputClass, labelClass, primaryButton, secondaryButton, smallButton, smallDangerButton } from '../ui.js';
import ConfirmDialog from './ConfirmDialog.jsx';
import { formatClock, parseClock } from './format.js';

const POLL_MS = 3000;
const clock = (seconds) => formatClock(seconds * 1000);
const blankForm = { time: '', question: '', expectedAnswer: '' };
const formOf = (c) => ({ time: clock(c.seconds), question: c.question, expectedAnswer: c.expectedAnswer ?? '' });
const EDIT_GONE = 'The checkpoint you were editing is no longer in this version, so your changes to it were not saved.';
const same = (a, b) => a.time === b.time && a.question === b.question && a.expectedAnswer === b.expectedAnswer;

function Shell({ children, heading }) {
  return (
    <section aria-labelledby="checkpoints-heading" className={`${card} space-y-4`}>
      <div className="flex flex-wrap items-center gap-3">
        <span className="rounded-sm bg-surface-high px-2 py-0.5 text-xs font-bold">Optional</span>
        <h2 id="checkpoints-heading" className="text-lg font-bold">Video checkpoints</h2>
        {heading}
      </div>
      {children}
    </section>
  );
}

function statusWord(detail) {
  if (detail.draftStatus === 'pending') return 'Drafting';
  const total = detail.checkpoints.length;
  if (!total) return 'None';
  const approved = detail.checkpoints.filter((c) => c.approved).length;
  return approved === total ? `${total} approved` : `${approved} of ${total} approved`;
}

/** The time, question and expected answer of one checkpoint, for adding or changing it. */
function CheckpointForm({ id, form, onChange, limits, duration, error, busy, saveLabel, onSave, onCancel }) {
  const set = (patch) => onChange({ ...form, ...patch });
  return (
    <form id={id} noValidate onSubmit={(e) => { e.preventDefault(); onSave(); }} className="space-y-3 rounded-md border border-line bg-surface-low p-4">
      {error && <p role="alert" className="break-words rounded-sm border border-danger bg-danger-soft px-3 py-2 text-danger">{error}</p>}
      <div className="max-w-[12rem]">
        <label htmlFor={`${id}-time`} className={labelClass}>Time in the video</label>
        <input id={`${id}-time`} value={form.time} onChange={(e) => set({ time: e.target.value })} inputMode="numeric" placeholder="m:ss"
          aria-describedby={`${id}-time-help`} className={inputClass} />
        <p id={`${id}-time-help`} className="mt-1 text-xs text-ink-soft">
          Minutes and seconds, for example 4:30.{duration !== null ? ` The video is ${clock(duration)} long.` : ''}
        </p>
      </div>
      <div>
        <label htmlFor={`${id}-question`} className={labelClass}>Question</label>
        <textarea id={`${id}-question`} value={form.question} onChange={(e) => set({ question: e.target.value })} maxLength={limits.question} rows={2} className={inputClass} />
      </div>
      <div>
        <label htmlFor={`${id}-expected`} className={labelClass}>Expected answer</label>
        <textarea id={`${id}-expected`} value={form.expectedAnswer} onChange={(e) => set({ expectedAnswer: e.target.value })} maxLength={limits.expectedAnswer} rows={3}
          aria-describedby={`${id}-expected-help`} className={inputClass} />
        <p id={`${id}-expected-help`} className="mt-1 text-xs text-ink-soft">Used to assess learners&apos; answers. Learners never see it. Up to {limits.expectedAnswer} characters.</p>
      </div>
      <div className="flex flex-wrap gap-3">
        <button type="submit" disabled={busy} className={primaryButton}>{busy ? 'Saving…' : saveLabel}</button>
        <button type="button" onClick={onCancel} disabled={busy} className={secondaryButton}>Cancel</button>
      </div>
    </form>
  );
}

function CheckpointView({ checkpoint }) {
  return (
    <>
      <p className="font-semibold break-words">At {clock(checkpoint.seconds)}: {checkpoint.question}</p>
      <p className="mt-1 whitespace-pre-wrap break-words text-ink-soft">
        Expected answer: {checkpoint.expectedAnswer || 'None given.'}
      </p>
      {checkpoint.sourceRefs.length > 0 && <p className="mt-1 text-sm text-ink-soft">Source in the transcript: {checkpoint.sourceRefs.join(', ')}</p>}
    </>
  );
}

function Approval({ checkpoint }) {
  return checkpoint.approved
    ? <span className="rounded-sm bg-success-soft px-2 py-0.5 text-xs font-semibold text-success">Approved{checkpoint.approvedBy ? ` by ${checkpoint.approvedBy}` : ''}</span>
    : <span className="rounded-sm bg-surface-high px-2 py-0.5 text-xs font-semibold">Not approved: learners do not see it</span>;
}

/**
 * Questions that pause the video for learners (FR-AI-03, C5). Video lessons only. A lead can add, change, remove and
 * approve them on a draft or the published version, or let AI draft them from the transcript.
 */
export default function CheckpointPanel({ version, onChanged, onGuard }) {
  const [detail, setDetail] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [denied, setDenied] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [pollError, setPollError] = useState('');
  const [notice, setNotice] = useState('');
  const [editing, setEditing] = useState(null); // null, 'new' or a checkpoint id
  const [form, setForm] = useState(blankForm);
  const [formError, setFormError] = useState('');
  const [removing, setRemoving] = useState(null);
  const [confirmDraft, setConfirmDraft] = useState(false);
  const seq = useRef(0);
  const wasPending = useRef(false);
  const focusId = useRef(null);
  const statusRef = useRef(null);
  const draftButton = useRef(null);

  const load = useCallback(async ({ first = false } = {}) => {
    const mine = ++seq.current;
    try {
      const d = await api(`/versions/${version.id}/checkpoints`);
      if (mine !== seq.current) return;
      const pending = d.draftStatus === 'pending';
      const finished = wasPending.current && !pending;
      wasPending.current = pending;
      setDetail(d);
      setLoadError('');
      setPollError('');
      if (finished) setNotice(d.draftStatus === 'ready' ? 'The AI draft is ready. Check each checkpoint against the video, change what is wrong, then approve it.' : '');
    } catch (err) {
      if (mine !== seq.current) return;
      if (err instanceof ApiError && [403, 404].includes(err.status)) { setDenied(true); return; }
      if (first) setLoadError(err.message);
      else setPollError(err.message);
    }
  }, [version.id]);

  useEffect(() => {
    load({ first: true });
    return () => { seq.current += 1; };
  }, [load]);

  const pending = detail?.draftStatus === 'pending';
  usePolling(load, pending && !denied, POLL_MS);

  // Whether a draft can start depends on the transcript: read again when the video or its transcript changes.
  const sourceKey = `${version.video?.id ?? ''}:${version.video?.transcriptStatus ?? ''}:${version.video?.status ?? ''}`;
  const lastSource = useRef(sourceKey);
  useEffect(() => {
    if (lastSource.current === sourceKey) return;
    lastSource.current = sourceKey;
    load();
  }, [sourceKey, load]);

  // A checkpoint being edited that has gone (removed elsewhere, or replaced by an AI draft) cannot be saved: close the form.
  const editingGone = typeof editing === 'number' && !!detail && !detail.checkpoints.some((c) => c.id === editing);
  useEffect(() => {
    if (!editingGone) return;
    setEditing(null);
    setFormError('');
    setNotice('');
    setError(EDIT_GONE);
    focusId.current = 'cp-add';
  }, [editingGone]);

  const editedRow = typeof editing === 'number' ? detail?.checkpoints.find((c) => c.id === editing) : null;
  const original = editing === 'new' ? blankForm : editedRow ? formOf(editedRow) : null;
  const dirty = !!original && !same(form, original);
  useUnsavedWarning(dirty);
  useEffect(() => {
    onGuard?.('checkpoints', dirty);
    return () => onGuard?.('checkpoints', false);
  }, [dirty, onGuard]);

  // Focus goes where the person was working once the list has changed.
  useEffect(() => {
    if (!focusId.current) return;
    const el = document.getElementById(focusId.current);
    focusId.current = null;
    el?.focus();
  });

  // A 409 means the version changed state or a draft is running: show the real state at once.
  async function afterRefusal(err, show = setError) {
    show(err.message);
    if (err instanceof ApiError && err.status === 409) {
      await load();
      try { await onChanged?.(); } catch { /* the page shows its own state */ }
    }
    if (err instanceof ApiError && err.status === 404) await load();
  }

  function open(target) {
    setEditing(target);
    setForm(target === 'new' ? blankForm : formOf(detail.checkpoints.find((c) => c.id === target)));
    setFormError('');
    setError('');
    setNotice('');
    focusId.current = `cp-form-${target}-time`;
  }
  function cancel() {
    const target = editing;
    setEditing(null);
    setFormError('');
    focusId.current = target === 'new' ? 'cp-add' : `cp-${target}-edit`;
  }

  async function save() {
    const seconds = parseClock(form.time);
    if (seconds === null) { setFormError('Give the time as minutes and seconds, for example 4:30.'); focusId.current = `cp-form-${editing}-time`; return; }
    if (detail.durationSeconds !== null && seconds > detail.durationSeconds) {
      setFormError(`Choose a time within the video (0:00 to ${clock(detail.durationSeconds)}).`);
      focusId.current = `cp-form-${editing}-time`;
      return;
    }
    if (!form.question.trim()) { setFormError('Write the question.'); focusId.current = `cp-form-${editing}-question`; return; }
    const target = editing;
    const wasApproved = target !== 'new' && detail.checkpoints.find((c) => c.id === target)?.approved;
    setBusy('save');
    setFormError('');
    setNotice('');
    try {
      const body = { seconds, question: form.question, expectedAnswer: form.expectedAnswer };
      const before = new Set(detail.checkpoints.map((c) => c.id));
      const d = target === 'new'
        ? await api(`/versions/${version.id}/checkpoints`, { method: 'POST', body })
        : await api(`/versions/${version.id}/checkpoints/${target}`, { method: 'PUT', body });
      setDetail(d);
      setEditing(null);
      const id = target === 'new' ? d.checkpoints.find((c) => !before.has(c.id))?.id : target;
      focusId.current = id ? `cp-${id}-edit` : 'cp-add';
      setNotice(target === 'new' ? 'Checkpoint added. Approve it so that learners see it.'
        : wasApproved ? 'Checkpoint saved. Saving removed the approval: learners do not see it until you approve it again.' : 'Checkpoint saved.');
    } catch (err) {
      await afterRefusal(err, setFormError);
      if (err instanceof ApiError && [404, 409].includes(err.status)) {
        setEditing(null);
        setFormError('');
        setError(err.status === 404 && target !== 'new' ? EDIT_GONE : err.message);
        focusId.current = 'cp-add';
      }
    } finally {
      setBusy('');
    }
  }

  async function approve(checkpoint) {
    setBusy(`approve-${checkpoint.id}`);
    setError('');
    setNotice('');
    try {
      const d = await api(`/versions/${version.id}/checkpoints/${checkpoint.id}/approve`, { method: 'POST' });
      setDetail(d);
      setNotice(`Checkpoint at ${clock(checkpoint.seconds)} approved.`);
      focusId.current = `cp-${checkpoint.id}-edit`;
    } catch (err) {
      await afterRefusal(err);
    } finally {
      setBusy('');
    }
  }

  // Thrown errors are shown in the dialog (ConfirmDialog).
  async function remove() {
    const checkpoint = removing;
    const at = detail.checkpoints.findIndex((c) => c.id === checkpoint.id);
    try {
      const d = await api(`/versions/${version.id}/checkpoints/${checkpoint.id}`, { method: 'DELETE' });
      const rest = d.checkpoints;
      focusId.current = rest.length ? `cp-${rest[Math.min(at, rest.length - 1)].id}-edit` : 'cp-add';
      setRemoving(null);
      setDetail(d);
      setNotice(`Checkpoint at ${clock(checkpoint.seconds)} removed.`);
    } catch (err) {
      if (err instanceof ApiError && [404, 409].includes(err.status)) {
        setRemoving(null);
        await afterRefusal(err);
        return;
      }
      throw err;
    }
  }

  async function startDraft() {
    setConfirmDraft(false);
    setBusy('draft');
    setError('');
    setNotice('');
    try {
      const d = await api(`/versions/${version.id}/checkpoints/draft`, { method: 'POST' });
      wasPending.current = d.draftStatus === 'pending';
      setDetail(d);
      setNotice('Drafting started. This usually takes a minute or two; you can keep this page open.');
      statusRef.current?.focus();
    } catch (err) {
      await afterRefusal(err);
      focusId.current = 'cp-draft';
    } finally {
      setBusy('');
    }
  }

  if (denied) return <Shell><NoAccess /></Shell>;
  if (loadError) return <Shell><ErrorState message={loadError} onRetry={() => { setLoadError(''); load({ first: true }); }} /></Shell>;
  if (!detail) return <Shell><Loading label="Loading checkpoints…" /></Shell>;
  if (!detail.applicable) return null;

  const word = statusWord(detail);
  const badge = <span className="rounded-sm bg-surface-high px-2 py-0.5 text-xs font-semibold">{word}</span>;
  const count = detail.checkpoints.length;
  const intro = (
    <p className="text-ink-soft">
      The video pauses at each approved checkpoint and asks the learner an open question; the AI assesses the answer against the
      expected answer and the transcript. Checkpoints do not count towards completing the lesson. Learners see them only while the
      lesson coach is switched on.
    </p>
  );

  if (!detail.editable) {
    return (
      <Shell heading={badge}>
        {intro}
        <p className="rounded-sm border border-line bg-surface-low px-3 py-2 text-ink-soft">
          {version.status === 'in_review'
            ? 'Read-only while this version is in review. Checkpoints can be changed on a draft or the published version.'
            : 'Read-only: checkpoints can be changed on a draft or the published version.'}
        </p>
        {count === 0 ? <p className="text-ink-soft">This version has no checkpoints.</p> : (
          <ol className="space-y-3" aria-label="Checkpoints">
            {detail.checkpoints.map((c) => (
              <li key={c.id} className="rounded-sm border border-line p-3">
                <div className="mb-2"><Approval checkpoint={c} /></div>
                <CheckpointView checkpoint={c} />
              </li>
            ))}
          </ol>
        )}
      </Shell>
    );
  }

  const blocked = pending ? '' : detail.draftBlocked ?? (editing !== null ? 'Save or cancel the checkpoint you are editing first.' : '');
  const full = count >= detail.maxCheckpoints;
  const replaced = detail.checkpoints.filter((c) => c.aiDrafted && !c.approved).length;
  const askDraft = () => {
    if (blocked) return;
    if (replaced > 0) setConfirmDraft(true);
    else startDraft();
  };
  const formProps = {
    form, onChange: (f) => { setForm(f); setNotice(''); }, limits: detail.limits, duration: detail.durationSeconds,
    error: formError, busy: busy === 'save', onSave: save, onCancel: cancel,
  };

  return (
    <Shell heading={badge}>
      {intro}
      {version.status === 'published' && (
        <p className="rounded-sm border border-line bg-surface-low px-3 py-2 text-ink-soft">
          This is the published version: approving a checkpoint shows it to learners at once, and changing one hides it until it is approved again.
        </p>
      )}
      <p ref={statusRef} tabIndex={-1} className="font-semibold focus:outline-none">
        Checkpoints: {word}{dirty ? ' (you have unsaved changes)' : ''}
      </p>
      <p role="status" className="min-h-5 font-semibold text-success">{notice}</p>
      {error && <p role="alert" className="break-words rounded-sm border border-danger bg-danger-soft px-3 py-2 text-danger">{error}</p>}
      {pollError && <p role="alert" className="rounded-sm border border-amber-200 bg-amber-50 px-3 py-2 text-amber-800">Could not check on the draft ({pollError}). Trying again.</p>}
      {detail.draftStatus === 'failed' && !pending && (
        <p role="alert" className="rounded-sm border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900">
          <span className="font-semibold">The last AI draft did not work.</span> {detail.draftError ?? 'Write the checkpoints by hand or try again.'}
        </p>
      )}
      {!pending && detail.draftNotice && <Notice title="Only part of the transcript was used">{detail.draftNotice}</Notice>}
      {pending && (
        <p className="flex items-center gap-2 text-ink-soft">
          <Icon name="progress_activity" className="animate-spin text-primary" />The AI is drafting checkpoints. Changes are paused until it finishes.
        </p>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <button type="button" id="cp-draft" ref={draftButton} onClick={askDraft} disabled={!!busy || pending || !!blocked}
          aria-describedby={blocked ? 'cp-draft-reason' : undefined} className={secondaryButton}>
          <Icon name="auto_awesome" />{busy === 'draft' || pending ? 'Drafting…' : 'Draft checkpoints with AI'}
        </button>
      </div>
      {blocked && <p id="cp-draft-reason" className="text-sm text-ink-soft">AI draft unavailable: {blocked}</p>}

      {count === 0 && editing !== 'new' ? (
        <p className="rounded-sm border border-line bg-surface-low px-3 py-3 text-ink-soft">No checkpoints yet. Add one, or draft them with AI from the transcript.</p>
      ) : count > 0 && (
        <ol className="space-y-3" aria-label="Checkpoints, in video order">
          {detail.checkpoints.map((c) => (
            <li key={c.id} className="rounded-md border border-line p-4">
              {editing === c.id ? (
                <CheckpointForm id={`cp-form-${c.id}`} saveLabel="Save checkpoint" {...formProps} />
              ) : (
                <>
                  <div className="mb-2 flex flex-wrap items-center gap-2">
                    <Approval checkpoint={c} />
                    {c.aiDrafted && <span className="rounded-sm border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-800">Drafted by AI: check it</span>}
                  </div>
                  <CheckpointView checkpoint={c} />
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button type="button" id={`cp-${c.id}-edit`} onClick={() => open(c.id)} disabled={!!busy || pending || editing !== null} className={smallButton}
                      aria-label={`Edit the checkpoint at ${clock(c.seconds)}`}>
                      <Icon name="edit" className="!text-base" />Edit
                    </button>
                    {!c.approved && (
                      <button type="button" onClick={() => approve(c)} disabled={!!busy || pending || editing !== null} className={smallButton}
                        aria-label={`Approve the checkpoint at ${clock(c.seconds)}`}>
                        <Icon name="check_circle" className="!text-base" />{busy === `approve-${c.id}` ? 'Approving…' : 'Approve'}
                      </button>
                    )}
                    <button type="button" onClick={() => setRemoving(c)} disabled={!!busy || pending || editing !== null} className={smallDangerButton}
                      aria-label={`Remove the checkpoint at ${clock(c.seconds)}`}>
                      <Icon name="delete" className="!text-base" />Remove
                    </button>
                  </div>
                </>
              )}
            </li>
          ))}
        </ol>
      )}

      {editing === 'new' ? (
        <CheckpointForm id="cp-form-new" saveLabel="Add checkpoint" {...formProps} />
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" id="cp-add" onClick={() => open('new')} disabled={!!busy || pending || full || editing !== null} className={secondaryButton}>
            <Icon name="add" />Add checkpoint
          </button>
          <span className="text-sm text-ink-soft">{count} of {detail.maxCheckpoints} checkpoints{full ? ' (the most allowed)' : ''}</span>
        </div>
      )}

      {removing && (
        <ConfirmDialog title="Remove this checkpoint?" confirmLabel="Remove checkpoint" busyLabel="Removing…" onConfirm={remove}
          onClose={() => { const id = removing.id; setRemoving(null); setTimeout(() => document.getElementById(`cp-${id}-edit`)?.focus()); }}>
          <p className="break-words">At {clock(removing.seconds)}: {removing.question}</p>
          <p className="text-ink-soft">Learners&apos; answers to it are removed too.</p>
        </ConfirmDialog>
      )}
      {confirmDraft && (
        <ConfirmDialog title="Replace the AI checkpoints?" confirmLabel="Draft with AI" busyLabel="Starting…" danger={false} onConfirm={startDraft}
          onClose={() => { setConfirmDraft(false); draftButton.current?.focus(); }}>
          {replaced > 0 && <p>When it is ready, the AI draft replaces the {replaced} checkpoint{replaced === 1 ? '' : 's'} the AI wrote that you have not approved or changed.</p>}
          <p>Approved checkpoints and those you wrote or changed stay.</p>
        </ConfirmDialog>
      )}
    </Shell>
  );
}
