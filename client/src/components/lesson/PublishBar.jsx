import { useEffect, useRef, useState } from 'react';
import { api } from '../../api.js';
import Icon from '../Icon.jsx';
import ConfirmDialog from './ConfirmDialog.jsx';
import { formatWhen } from './format.js';
import { inputClass, labelClass, primaryButton, secondaryButton, smallDangerButton } from '../ui.js';

const OPEN = ['draft', 'in_review'];
const WORDS = { draft: 'Draft', in_review: 'In review', published: 'Published', archived: 'Archived' };

const QUIZ_IN_REVIEW = 'This version has no approved quiz. Return it to draft to write or draft the quiz and approve it.';

function Problems({ id, problems, inReview = false }) {
  return (
    <div>
      <p className="font-semibold">Before you can publish:</p>
      <ul id={id} className="mt-2 space-y-1.5">
        {problems.map((p) => (
          <li key={p.code} className="flex items-start gap-2 text-ink-soft">
            <Icon name="radio_button_unchecked" className="mt-0.5 shrink-0 !text-base" />
            <span>{inReview && p.code === 'no_quiz' ? QUIZ_IN_REVIEW : p.message}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// Module-level on purpose: when a new draft is started the page may show its loading state for a moment, so this
// component is unmounted and a new one mounts; the new one must still move focus. (After a deletion the page moves focus.)
const moveFocus = { current: false };

/** What can happen to the selected version next. Every transition reloads the version and moves focus to the heading. */
export default function PublishBar({ lesson, version, detailsUnsaved = false, quizUnsaved = false, checkpointsUnsaved = false, onChanged, onSelect, onOpen, onGuarded, onRemoved }) {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [failedProblems, setFailedProblems] = useState([]);
  const [dialog, setDialog] = useState(null); // 'archive' | 'delete' | 'return'
  const [comment, setComment] = useState('');
  const heading = useRef(null);

  const open = lesson.versions.find((v) => OPEN.includes(v.status));
  const hasProblems = version.problems.length > 0;

  // After a transition the buttons change; focus goes to the heading of the new state so keyboard and screen reader users land somewhere sensible.
  useEffect(() => {
    if (moveFocus.current) {
      moveFocus.current = false;
      heading.current?.focus();
    }
  }, [version.id, version.status]);

  async function run(key, task) {
    setBusy(key);
    setError('');
    setFailedProblems([]);
    moveFocus.current = true; // before the request: the heading effect runs as soon as the reloaded version arrives
    try {
      await task();
    } catch (err) {
      moveFocus.current = false;
      setError(err.message);
      if (Array.isArray(err.data?.problems)) setFailedProblems(err.data.problems);
      await onChanged().catch(() => {}); // the version may have changed under us
    } finally {
      setBusy('');
    }
  }

  const transition = (path, key) => run(key, async () => {
    await api(`/lessons/${lesson.id}/versions/${version.id}/${path}`, { method: 'POST' });
    await onChanged();
  });

  const startDraft = () => run('draft', async () => {
    const { version: created } = await api(`/lessons/${lesson.id}/versions`, { method: 'POST' });
    await onChanged();
    onSelect(created.id);
  });

  async function removeDraft() { // a draft or an archived version
    await api(`/lessons/${lesson.id}/versions/${version.id}`, { method: 'DELETE', body: { confirm: true } });
    setDialog(null);
    // The page reloads the lesson, selects another version (for an archived one: the published version, else the newest),
    // announces it and moves focus to the lesson heading.
    await onRemoved({ message: `Version ${version.versionNo} deleted`, selectPublished: version.status === 'archived' });
  }

  async function archive() {
    moveFocus.current = true;
    try {
      await api(`/lessons/${lesson.id}/versions/${version.id}/archive`, { method: 'POST' });
    } catch (err) { moveFocus.current = false; throw err; }
    setDialog(null);
    await onChanged();
  }

  async function returnToDraft() {
    moveFocus.current = true;
    try {
      await api(`/lessons/${lesson.id}/versions/${version.id}/revert`, { method: 'POST', body: { comment } });
    } catch (err) { moveFocus.current = false; throw err; }
    setDialog(null);
    setComment('');
    await onChanged();
  }

  const who = version.publishedAt
    ? `${version.status === 'archived' ? 'Was published' : 'Published'} by ${version.publishedBy ?? 'a former team member'} on ${formatWhen(version.publishedAt)}`
    : null;

  const newDraftControl = open ? (
    <p className="text-ink-soft">
      A {open.status === 'in_review' ? 'version in review' : 'draft'} is in progress:{' '}
      <button type="button" onClick={() => onOpen(open.id)} className="font-semibold text-primary underline underline-offset-2">open it</button>
    </p>
  ) : (
    <button type="button" onClick={() => onGuarded(startDraft)} disabled={busy === 'draft'} className={secondaryButton}>
      <Icon name="edit_note" />{busy === 'draft' ? 'Starting a new draft…' : 'Start a new draft'}
    </button>
  );

  return (
    <section aria-labelledby="publish-heading" className="rounded-md border border-line bg-surface p-5">
      <h2 id="publish-heading" ref={heading} tabIndex={-1} className="text-lg font-bold focus:outline-none">
        Publishing: {WORDS[version.status]}
      </h2>
      {who && <p className="mt-1 text-ink-soft">{who}</p>}

      {error && (
        <div role="alert" className="mt-4 rounded-sm border border-danger bg-danger-soft px-3 py-2 text-danger">
          <p>{error}</p>
          {failedProblems.length > 0 && (
            <ul className="mt-1 list-disc pl-5">{failedProblems.map((p) => <li key={p.code}>{p.message}</li>)}</ul>
          )}
        </div>
      )}

      <div className="mt-4 space-y-4">
        {version.status === 'draft' && (
          <>
            {version.reviewNote && (
              <div className="rounded-sm border border-amber-200 bg-amber-50 px-3 py-2 text-amber-800">
                <p className="font-semibold text-amber-900">
                  Returned by {version.reviewNote.by ?? 'a former team member'} on {formatWhen(version.reviewNote.at)} with this comment:
                </p>
                <p className="mt-1 whitespace-pre-line break-words">{version.reviewNote.comment}</p>
              </div>
            )}
            {hasProblems ? <Problems problems={version.problems} /> : (
              <p className="flex items-center gap-2 font-semibold text-success"><Icon name="check_circle" />Ready to publish.</p>
            )}
            {(detailsUnsaved || quizUnsaved || checkpointsUnsaved) && <p id="submit-reason" className="font-semibold text-amber-800">{detailsUnsaved ? 'Save your details first.' : quizUnsaved ? 'Save your quiz first.' : 'Save or cancel the checkpoint you are editing first.'}</p>}
            <div className="flex flex-wrap gap-3">
              <button type="button" onClick={() => transition('submit', 'submit')} disabled={!!busy || detailsUnsaved || quizUnsaved || checkpointsUnsaved} aria-describedby={detailsUnsaved || quizUnsaved || checkpointsUnsaved ? 'submit-reason' : undefined} className={primaryButton}>
                <Icon name="send" />{busy === 'submit' ? 'Submitting…' : 'Submit for review'}
              </button>
              {lesson.versions.length > 1 && (
                <button type="button" onClick={() => setDialog('delete')} disabled={!!busy} className={smallDangerButton}>
                  <Icon name="delete" className="!text-base" />Delete this draft
                </button>
              )}
            </div>
          </>
        )}

        {version.status === 'in_review' && (
          <>
            <p className="text-ink-soft">This version is waiting to be published. Learners still see the published version, if there is one.</p>
            {hasProblems ? <Problems id="publish-problems" problems={version.problems} inReview /> : (
              <p className="flex items-center gap-2 font-semibold text-success"><Icon name="check_circle" />Ready to publish.</p>
            )}
            <div className="flex flex-wrap gap-3">
              <button type="button" onClick={() => transition('publish', 'publish')} disabled={!!busy || hasProblems} aria-describedby={hasProblems ? 'publish-problems' : undefined} className={primaryButton}>
                <Icon name="publish" />{busy === 'publish' ? 'Publishing…' : 'Publish'}
              </button>
              <button type="button" onClick={() => setDialog('return')} disabled={!!busy} className={secondaryButton}>
                <Icon name="undo" />Return to draft
              </button>
            </div>
          </>
        )}

        {version.status === 'published' && (
          <>
            <p className="text-ink-soft">Learners see this version. To change it, start a new draft; it opens with a copy of this lesson.</p>
            <div className="flex flex-wrap items-center gap-3">
              {newDraftControl}
              <button type="button" onClick={() => setDialog('archive')} disabled={!!busy} className={smallDangerButton}>
                <Icon name="archive" className="!text-base" />Archive
              </button>
            </div>
          </>
        )}

        {version.status === 'archived' && (
          <>
            <p className="text-ink-soft">This version is archived and read-only.</p>
            <div className="flex flex-wrap items-center gap-3">
              {newDraftControl}
              {lesson.versions.length > 1 && (
                <button type="button" onClick={() => setDialog('delete')} disabled={!!busy} className={smallDangerButton}>
                  <Icon name="delete" className="!text-base" />Delete this version
                </button>
              )}
            </div>
          </>
        )}
      </div>

      {dialog === 'return' && (
        <ConfirmDialog title="Return to draft?" confirmLabel="Return to draft" busyLabel="Returning…" danger={false} onConfirm={returnToDraft} onClose={() => setDialog(null)}>
          <p>The lesson goes back to draft so it can be changed.</p>
          <label htmlFor="return-comment" className={labelClass}>Comment for the author (optional)</label>
          <textarea id="return-comment" value={comment} onChange={(e) => setComment(e.target.value)} maxLength={1000} rows={4} className={inputClass} />
          <p className="text-xs text-ink-soft">Up to 1000 characters. Team leads and administrators see it on the draft until it is submitted again.</p>
        </ConfirmDialog>
      )}
      {dialog === 'archive' && (
        <ConfirmDialog title="Archive this version?" confirmLabel="Archive" busyLabel="Archiving…" onConfirm={archive} onClose={() => setDialog(null)}>
          <p>Archiving takes this lesson off the published list for learners.</p>
          <p className="text-ink-soft">Their progress is kept. You can start a new draft from it later.</p>
        </ConfirmDialog>
      )}
      {dialog === 'delete' && version.status === 'archived' && (
        <ConfirmDialog title="Delete this version?" confirmLabel="Delete version" busyLabel="Deleting…" onConfirm={removeDraft} onClose={() => setDialog(null)}>
          <p>This permanently deletes version {version.versionNo}. {lesson.kind === 'sop' ? 'Its files are deleted from the server' : 'Its video is deleted from Mux and its files from the server'} unless another version of this lesson still uses them.</p>
          <p>The published version and the other versions are not affected. This cannot be undone.</p>
        </ConfirmDialog>
      )}
      {dialog === 'delete' && version.status !== 'archived' && (
        <ConfirmDialog title="Delete this draft?" confirmLabel="Delete draft" busyLabel="Deleting…" onConfirm={removeDraft} onClose={() => setDialog(null)}>
          <p>This deletes Version {version.versionNo} with its details, {lesson.kind === 'sop' ? 'SOP document' : 'video, transcript corrections'} and screenshots. It cannot be undone.</p>
          <p className="text-ink-soft">{lesson.kind === 'sop' ? 'Files' : 'A video that no other version uses is deleted from Mux as well. Files'} that other versions share with this one are kept.</p>
        </ConfirmDialog>
      )}
    </section>
  );
}
