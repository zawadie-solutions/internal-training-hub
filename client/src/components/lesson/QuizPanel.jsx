import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../../api.js';
import { usePolling } from '../../usePolling.js';
import { useUnsavedWarning } from '../../useUnsavedWarning.js';
import Icon from '../Icon.jsx';
import Notice from '../Notice.jsx';
import { ErrorState, Loading, NoAccess } from '../States.jsx';
import { card, inputClass, primaryButton, secondaryButton, smallButton, smallDangerButton } from '../ui.js';
import ConfirmDialog from './ConfirmDialog.jsx';
import { QuizPreview } from './QuizPreview.jsx';

const LIMITS = { min: 3, max: 20, question: 500, option: 200, explanation: 800 };
const LETTERS = ['A', 'B', 'C', 'D'];
const POLL_MS = 3000;

let counter = 0;
const blankRow = () => ({ key: `n${++counter}`, question: '', options: ['', '', '', ''], correctIndex: null, explanation: '', sourceRef: null, aiDrafted: false });
const fromServer = (q) => ({ key: `q${q.id}`, id: q.id, question: q.question, options: q.options, correctIndex: q.correctIndex, explanation: q.explanation ?? '', sourceRef: q.sourceRef, aiDrafted: q.aiDrafted });
const toBody = (row) => ({ id: row.id, question: row.question, options: row.options, correctIndex: row.correctIndex, explanation: row.explanation, sourceRef: row.sourceRef });
const snapshot = (rows) => JSON.stringify(rows.map(toBody));

function statusWord(quiz, count) {
  if (quiz.draftStatus === 'pending') return 'Drafting';
  if (quiz.status === 'approved') return 'Approved';
  return count > 0 ? 'Needs approval' : 'No quiz';
}

function Shell({ children, heading }) {
  return (
    <section aria-labelledby="quiz-heading" className={`${card} space-y-4`}>
      <div className="flex flex-wrap items-center gap-3">
        <span className="rounded-sm bg-surface-high px-2 py-0.5 text-xs font-bold">Step 4</span>
        <h2 id="quiz-heading" className="text-lg font-bold">Quiz</h2>
        {heading}
      </div>
      {children}
    </section>
  );
}

/** Why the last AI draft may not cover the whole lesson (the material was cut), as the server words it. */
function DraftNotice({ notice }) {
  return notice ? <Notice title="Only part of the material was used">{notice}</Notice> : null;
}

/** One question as a lead reads it on a version that cannot change. */
function ReadOnlyList({ questions }) {
  return (
    <ol className="space-y-3">
      {questions.map((q, i) => (
        <li key={q.id} className="rounded-sm border border-line p-3">
          <p className="font-semibold break-words">{i + 1}. {q.question}</p>
          <ul className="mt-2 space-y-1">
            {q.options.map((option, n) => (
              <li key={n} className="break-words">
                {LETTERS[n]}. {option} {n === q.correctIndex && <span className="font-semibold text-success">(Correct answer)</span>}
              </li>
            ))}
          </ul>
          {q.explanation && <p className="mt-2 text-ink-soft break-words">Explanation: {q.explanation}</p>}
          {q.sourceRef && <p className="text-sm text-ink-soft">Source: {q.sourceRef}</p>}
        </li>
      ))}
    </ol>
  );
}

function QuestionEditor({ row, index, total, disabled, onChange, onMove, onRemove }) {
  const set = (patch) => onChange(row.key, patch);
  const setOption = (n, value) => set({ options: row.options.map((o, i) => (i === n ? value : o)) });
  const id = `q-${row.key}`;
  return (
    <li>
      <fieldset disabled={disabled} className="rounded-md border border-line p-4">
        <legend className="px-1 font-bold">Question {index + 1}</legend>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          {row.aiDrafted && <span className="rounded-sm border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-800">Drafted by AI: check it</span>}
          <span className="flex-1" />
          <button type="button" id={`${id}-up`} onClick={() => onMove(row.key, -1)} disabled={index === 0} className={smallButton} aria-label={`Move question ${index + 1} up`}>
            <Icon name="arrow_upward" className="!text-base" />Up
          </button>
          <button type="button" id={`${id}-down`} onClick={() => onMove(row.key, 1)} disabled={index === total - 1} className={smallButton} aria-label={`Move question ${index + 1} down`}>
            <Icon name="arrow_downward" className="!text-base" />Down
          </button>
          <button type="button" onClick={() => onRemove(row.key)} className={smallDangerButton} aria-label={`Remove question ${index + 1}`}>
            <Icon name="delete" className="!text-base" />Remove
          </button>
        </div>
        <label htmlFor={`${id}-text`} className="mb-1 block text-sm font-semibold">Question</label>
        <textarea id={`${id}-text`} value={row.question} onChange={(e) => set({ question: e.target.value })} maxLength={LIMITS.question} rows={2} className={inputClass} />

        <div role="radiogroup" aria-label={`Options for question ${index + 1}. Choose the correct one.`} className="mt-3 space-y-2">
          <p className="text-sm font-semibold">Four options. Select the correct answer.</p>
          {row.correctIndex === null && <p className="text-sm font-semibold text-amber-800">No correct option chosen yet.</p>}
          {row.options.map((option, n) => (
            <div key={n} className="flex items-center gap-2">
              <input type="radio" id={`${id}-correct-${n}`} name={`${id}-correct`} checked={row.correctIndex === n} onChange={() => set({ correctIndex: n })} aria-label={`Option ${LETTERS[n]} is correct`} className="size-5 shrink-0" />
              <label htmlFor={`${id}-opt-${n}`} className="w-5 shrink-0 font-semibold">{LETTERS[n]}</label>
              <input id={`${id}-opt-${n}`} aria-label={`Option ${LETTERS[n]} text`} value={option} onChange={(e) => setOption(n, e.target.value)} maxLength={LIMITS.option} className={`${inputClass} min-w-0`} />
            </div>
          ))}
        </div>

        <label htmlFor={`${id}-why`} className="mb-1 mt-3 block text-sm font-semibold">Explanation (shown to learners after they answer)</label>
        <textarea id={`${id}-why`} value={row.explanation} onChange={(e) => set({ explanation: e.target.value })} maxLength={LIMITS.explanation} rows={2} className={inputClass} />
        {row.sourceRef && <p className="mt-2 text-sm text-ink-soft">Source in the material: {row.sourceRef}</p>}
      </fieldset>
    </li>
  );
}

/** Step 4: the questions learners must pass before the lesson counts as complete (FR-PUB-02, FR-AI-02). Only a draft can change. */
export default function QuizPanel({ version, onChanged, onGuard }) {
  const [quiz, setQuiz] = useState(null);
  const [rows, setRows] = useState([]);
  const [baseline, setBaseline] = useState('[]');
  const [loadError, setLoadError] = useState('');
  const [denied, setDenied] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [pollError, setPollError] = useState('');
  const [notice, setNotice] = useState('');
  const [dialog, setDialog] = useState(false);
  const [preview, setPreview] = useState(false);
  const seq = useRef(0);
  const wasPending = useRef(false);
  const focusId = useRef(null);
  const statusRef = useRef(null);
  const draftButton = useRef(null);
  const refocusDraft = useRef(false);

  const adopt = useCallback((q) => {
    const next = q.questions.map(fromServer);
    setRows(next);
    setBaseline(snapshot(next));
  }, []);

  const load = useCallback(async ({ first = false } = {}) => {
    const mine = ++seq.current;
    try {
      const { quiz: q } = await api(`/versions/${version.id}/quiz`);
      if (mine !== seq.current) return;
      const pending = q.draftStatus === 'pending';
      const finished = wasPending.current && !pending;
      wasPending.current = pending;
      setQuiz(q);
      setLoadError('');
      setPollError('');
      if (first || finished) adopt(q);
      if (finished) {
        setNotice(q.draftStatus === 'ready' ? 'The AI draft is ready. Read every question against the material, change what is wrong, then save and approve.' : '');
        if (q.draftStatus === 'ready') onChanged?.();
      }
    } catch (err) {
      if (mine !== seq.current) return;
      if (err instanceof ApiError && [403, 404].includes(err.status)) { setDenied(true); return; }
      if (first) setLoadError(err.message);
      else setPollError(err.message);
    }
  }, [version.id, adopt, onChanged]);

  useEffect(() => {
    load({ first: true });
    return () => { seq.current += 1; };
  }, [load]);

  const pending = quiz?.draftStatus === 'pending';
  usePolling(load, pending && !denied, POLL_MS);

  // Whether a draft can start depends on the document or transcript (draftBlocked): read the quiz again, keeping any
  // unsaved edits, when the material panels change them.
  const sop = version.materials?.find((m) => m.type === 'sop');
  const sourceKey = `${sop?.id ?? ''}:${sop?.status ?? ''}:${version.video?.id ?? ''}:${version.video?.transcriptStatus ?? ''}`;
  const lastSource = useRef(sourceKey);
  useEffect(() => {
    if (lastSource.current === sourceKey) return;
    lastSource.current = sourceKey;
    load();
  }, [sourceKey, load]);

  const dirty = !!quiz && quiz.editable && snapshot(rows) !== baseline;
  useUnsavedWarning(dirty);
  useEffect(() => {
    onGuard?.('quiz', dirty);
    return () => onGuard?.('quiz', false);
  }, [dirty, onGuard]);

  // The Draft button is disabled while the request runs; focus returns to it when the request has failed.
  useEffect(() => {
    if (busy || !refocusDraft.current) return;
    refocusDraft.current = false;
    draftButton.current?.focus();
  }, [busy]);

  // Focus goes where the person was working after a row moves, appears or goes.
  useEffect(() => {
    if (!focusId.current) return;
    const el = document.getElementById(focusId.current);
    focusId.current = null;
    el?.focus();
  }, [rows]);

  function change(key, patch) {
    setRows((r) => r.map((row) => (row.key === key ? { ...row, ...patch } : row)));
    setNotice('');
  }
  function add() {
    const row = blankRow();
    focusId.current = `q-${row.key}-text`;
    setRows((r) => [...r, row]);
    setNotice('');
  }
  function remove(key) {
    const at = rows.findIndex((r) => r.key === key);
    const rest = rows.filter((r) => r.key !== key);
    focusId.current = rest.length ? `q-${rest[Math.min(at, rest.length - 1)].key}-text` : 'quiz-add';
    setRows(rest);
    setNotice(`Question ${at + 1} removed. Save to keep this change.`);
  }
  function move(key, by) {
    const at = rows.findIndex((r) => r.key === key);
    const to = at + by;
    if (to < 0 || to >= rows.length) return;
    const next = [...rows];
    [next[at], next[to]] = [next[to], next[at]];
    focusId.current = `q-${key}-${by < 0 ? (to === 0 ? 'down' : 'up') : (to === rows.length - 1 ? 'up' : 'down')}`;
    setRows(next);
    setNotice(`Question moved to position ${to + 1}.`);
  }

  // A 409 means the version is no longer a draft (or a draft is being written): show the real state at once.
  async function afterRefusal(err) {
    setError(err.message);
    if (err instanceof ApiError && err.status === 409) {
      await load();
      try { await onChanged?.(); } catch { /* the page shows its own state */ }
    }
  }

  async function save() {
    const at = rows.findIndex((r) => r.correctIndex === null || r.correctIndex === undefined);
    if (at >= 0) {
      setNotice('');
      setError(`Question ${at + 1}: choose the correct option.`);
      focusId.current = `q-${rows[at].key}-correct-0`;
      setRows((r) => [...r]);
      return;
    }
    setBusy('save');
    setError('');
    setNotice('');
    try {
      const wasApproved = quiz.status === 'approved';
      const { quiz: q } = await api(`/versions/${version.id}/quiz`, { method: 'PUT', body: { questions: rows.map(toBody) } });
      setQuiz(q);
      adopt(q);
      setNotice(wasApproved ? 'Quiz saved. Saving removed the approval: approve the quiz again.' : 'Quiz saved.');
      statusRef.current?.focus();
      try { await onChanged?.(); } catch { /* the page shows its own state */ }
    } catch (err) {
      await afterRefusal(err);
    } finally {
      setBusy('');
    }
  }

  async function approve() {
    setBusy('approve');
    setError('');
    setNotice('');
    try {
      const { quiz: q } = await api(`/versions/${version.id}/quiz/approve`, { method: 'POST' });
      setQuiz(q);
      setNotice('Quiz approved.');
      statusRef.current?.focus();
      try { await onChanged?.(); } catch { /* the page shows its own state */ }
    } catch (err) {
      await afterRefusal(err);
    } finally {
      setBusy('');
    }
  }

  async function startDraft() {
    setDialog(false);
    setBusy('draft');
    setError('');
    setNotice('');
    try {
      const { quiz: q } = await api(`/versions/${version.id}/quiz/draft`, { method: 'POST' });
      wasPending.current = q.draftStatus === 'pending';
      setQuiz(q);
      setNotice('Drafting started. This usually takes a minute or two; you can keep this page open.');
      statusRef.current?.focus();
    } catch (err) {
      await afterRefusal(err);
      refocusDraft.current = true;
    } finally {
      setBusy('');
    }
  }

  if (denied) return <Shell><NoAccess /></Shell>;
  if (loadError) return <Shell><ErrorState message={loadError} onRetry={() => { setLoadError(''); load({ first: true }); }} /></Shell>;
  if (!quiz) return <Shell><Loading label="Loading quiz…" /></Shell>;

  const word = statusWord(quiz, quiz.questions.length);

  if (!quiz.editable) {
    const inReview = version.status === 'in_review';
    return (
      <Shell heading={<span className="rounded-sm bg-surface-high px-2 py-0.5 text-xs font-semibold">{word}</span>}>
        <p className="rounded-sm border border-line bg-surface-low px-3 py-2 text-ink-soft">
          {inReview ? 'Read-only while this version is in review. To change the quiz, return the version to draft.' : 'Read-only: only a draft can change. Start a new draft to change the quiz.'}
        </p>
        {quiz.questions.length > 0 && <DraftNotice notice={quiz.draftNotice} />}
        {quiz.questions.length === 0
          ? <p className="text-ink-soft">This version has no quiz.{version.status === 'published' ? ' Learners can finish this lesson without one.' : ''}</p>
          : <ReadOnlyList questions={quiz.questions} />}
        {quiz.status === 'approved' && quiz.approvedBy && <p className="text-sm text-ink-soft">Approved by {quiz.approvedBy}.</p>}
      </Shell>
    );
  }

  const count = rows.length;
  const reason = pending ? 'Wait until the AI draft is ready.'
    : dirty ? 'Save your changes first.'
      : count < LIMITS.min ? `Add at least ${LIMITS.min} questions first.` : '';
  const canApprove = !reason && quiz.status !== 'approved';
  const blocked = pending ? '' : quiz.draftBlocked ?? '';
  const ask = () => {
    if (blocked) return;
    if (count > 0 || dirty) setDialog(true);
    else startDraft();
  };

  return (
    <Shell heading={<span className="rounded-sm bg-surface-high px-2 py-0.5 text-xs font-semibold">{word}</span>}>
      <p className="text-ink-soft">
        Learners must score at least {quiz.passPercent}% on this quiz before the lesson counts as complete. Write {LIMITS.min} to {LIMITS.max} questions with four options each,
        or let AI draft them from the material. Approve the quiz to publish the lesson.
      </p>
      <p ref={statusRef} tabIndex={-1} className="font-semibold focus:outline-none">
        Quiz status: {word}{dirty ? ' (you have unsaved changes)' : ''}
        {quiz.status === 'approved' && !dirty && quiz.approvedBy ? `, approved by ${quiz.approvedBy}` : ''}
      </p>
      {quiz.status === 'approved' && dirty && <p className="font-semibold text-amber-800">Saving your changes removes the approval. You will need to approve the quiz again.</p>}
      <p role="status" className="min-h-5 font-semibold text-success">{notice}</p>
      {error && <p role="alert" className="rounded-sm border border-danger bg-danger-soft px-3 py-2 text-danger">{error}</p>}
      {pollError && <p role="alert" className="rounded-sm border border-amber-200 bg-amber-50 px-3 py-2 text-amber-800">Could not check on the draft ({pollError}). Trying again.</p>}
      {quiz.draftStatus === 'failed' && !pending && (
        <p role="alert" className="rounded-sm border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900">
          <span className="font-semibold">The last AI draft did not work.</span> {quiz.draftError ?? 'Write the questions by hand or try again.'}
        </p>
      )}
      {!pending && <DraftNotice notice={quiz.draftNotice} />}
      {pending && (
        <p className="flex items-center gap-2 text-ink-soft">
          <Icon name="progress_activity" className="animate-spin text-primary" />The AI is drafting questions. Editing is paused until it finishes.
        </p>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <button type="button" ref={draftButton} onClick={ask} disabled={!!busy || pending || !!blocked} aria-describedby={blocked ? 'draft-reason' : undefined} className={secondaryButton}>
          <Icon name="auto_awesome" />{busy === 'draft' || pending ? 'Drafting…' : 'Draft quiz with AI'}
        </button>
        <button type="button" onClick={() => setPreview((p) => !p)} aria-expanded={preview} aria-controls="quiz-preview" className={secondaryButton}>
          <Icon name="visibility" />{preview ? 'Hide preview' : 'Preview quiz'}
        </button>
      </div>
      {blocked && <p id="draft-reason" className="text-sm text-ink-soft">AI draft unavailable: {blocked}</p>}

      {preview && (
        <div id="quiz-preview"><QuizPreview questions={rows} note="This is how the quiz looks to learners, with your current edits." /></div>
      )}

      {count === 0 ? (
        <p className="rounded-sm border border-line bg-surface-low px-3 py-3 text-ink-soft">No questions yet. Add one, or draft the quiz with AI.</p>
      ) : (
        <ol className="space-y-4" aria-label="Quiz questions">
          {rows.map((row, i) => (
            <QuestionEditor key={row.key} row={row} index={i} total={count} disabled={pending} onChange={change} onMove={move} onRemove={remove} />
          ))}
        </ol>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <button type="button" id="quiz-add" onClick={add} disabled={pending || count >= LIMITS.max} className={secondaryButton}>
          <Icon name="add" />Add question
        </button>
        <span className="text-sm text-ink-soft">{count} of {LIMITS.max} questions{count >= LIMITS.max ? ' (the most allowed)' : ''}</span>
      </div>

      <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
        <button type="button" onClick={save} disabled={!!busy || pending || !dirty} className={primaryButton}>
          {busy === 'save' ? 'Saving…' : 'Save quiz'}
        </button>
        <button type="button" onClick={approve} disabled={!!busy || !canApprove} aria-describedby="approve-reason" className={secondaryButton}>
          <Icon name="check_circle" />{busy === 'approve' ? 'Approving…' : 'Approve quiz'}
        </button>
        <span id="approve-reason" className="text-sm text-ink-soft">
          {quiz.status === 'approved' && !dirty ? 'This quiz is approved.' : reason || 'Approve when you have checked every question and answer.'}
        </span>
      </div>

      {dialog && (
        <ConfirmDialog title="Replace the questions?" confirmLabel="Replace with an AI draft" busyLabel="Starting…" danger={false} onConfirm={startDraft} onClose={() => { setDialog(false); draftButton.current?.focus(); }}>
          <p>The AI draft replaces all {count} questions{dirty ? ', including changes you have not saved,' : ''} when it is ready{quiz.status === 'approved' ? ', and the approval is removed' : ''}.</p>
          <p className="text-ink-soft">Until it arrives your current questions stay as they are. Cancel to keep working on them.</p>
        </ConfirmDialog>
      )}
    </Shell>
  );
}
