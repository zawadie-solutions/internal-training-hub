import { useState } from 'react';
import { api } from '../../api.js';
import ConfirmDialog from '../lesson/ConfirmDialog.jsx';
import Icon from '../Icon.jsx';
import { EmptyState } from '../States.jsx';
import { primaryButton, smallButton, smallDangerButton } from '../ui.js';
import ApplyBundleDialog from './ApplyBundleDialog.jsx';
import BundleDialog, { UNKNOWN_COURSE } from './BundleDialog.jsx';
import { countOf, HiddenCoursesNote, isStale } from './shared.jsx';

const NEW_ID = 'new-bundle';
const editId = (id) => `edit-bundle-${id}`;
const applyId = (id) => `apply-bundle-${id}`;

function BundleCard({ bundle, courses, onApply, onEdit, onDelete }) {
  const headingId = `bundle-${bundle.id}`;
  const name = <span className="sr-only"> {bundle.name}</span>;
  const hidden = bundle.hiddenCourses;
  return (
    <li aria-labelledby={headingId} className="flex flex-col rounded-md border border-line bg-surface p-4">
      <h2 id={headingId} className="break-words text-lg font-bold">{bundle.name}</h2>
      <p className="break-words text-sm font-semibold text-ink-soft">{bundle.teamName ?? 'Company-wide'}</p>
      <div className="mt-3 flex-1">
        {bundle.courseIds.length > 0 && (
          <ol aria-label={`Courses in ${bundle.name}`} className="list-decimal space-y-1 pl-5">
            {bundle.courseIds.map((id) => <li key={id} className="break-words">{courses.find((c) => c.id === id)?.title ?? UNKNOWN_COURSE}</li>)}
          </ol>
        )}
        {hidden > 0 && (
          <p className="mt-1 text-sm text-ink-soft">{countOf(hidden, bundle.courseIds.length ? 'more course' : 'course')} you cannot see</p>
        )}
        {bundle.courseIds.length === 0 && hidden === 0 && <p className="text-ink-soft">No courses yet.</p>}
      </div>
      <div className="mt-3 flex flex-wrap gap-2 border-t border-line pt-3">
        <button type="button" id={applyId(bundle.id)} onClick={() => onApply(bundle)} className={smallButton}>
          <Icon name="group_add" />Apply to a team<span className="sr-only">: {bundle.name}</span>
        </button>
        {bundle.editable && (
          <>
            <button type="button" id={editId(bundle.id)} onClick={() => onEdit(bundle)} className={smallButton}>Edit{name}</button>
            <button type="button" onClick={() => onDelete(bundle)} className={smallDangerButton}>Delete{name}</button>
          </>
        )}
      </div>
    </li>
  );
}

/** Bundles: making them, changing them and giving them to a team (FR-ASN-02). */
export default function BundlesTab({ options, isAdmin, onOpen, onChanged, onStale }) {
  const [dialog, setDialog] = useState(null); // { kind: 'new' | 'edit' | 'apply' | 'delete', bundle? }
  const { bundles, courses, teams } = options;
  // Not before the last change has been read back: a dialog must not start from what it replaced.
  const open = async (next) => { if (await onOpen()) setDialog(next); };
  const current = dialog?.bundle && (bundles.find((b) => b.id === dialog.bundle.id) ?? dialog.bundle);

  async function remove() {
    const bundle = current;
    try {
      await api(`/bundles/${bundle.id}`, { method: 'DELETE', body: { confirm: true } });
    } catch (err) {
      if (isStale(err)) onStale();
      throw err; // ConfirmDialog shows the message
    }
    setDialog(null);
    onChanged(`Bundle ${bundle.name} deleted`, NEW_ID);
  }

  return (
    <>
      <div className="mb-4">
        <button type="button" id={NEW_ID} onClick={() => open({ kind: 'new' })} className={primaryButton}><Icon name="add" />New bundle</button>
      </div>
      {bundles.length === 0 ? (
        <EmptyState title="No bundles yet" text="A bundle is a set of courses that you can assign in one go." />
      ) : (
        <ul className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {bundles.map((b) => (
            <BundleCard
              key={b.id}
              bundle={b}
              courses={courses}
              onApply={(bundle) => open({ kind: 'apply', bundle })}
              onEdit={(bundle) => open({ kind: 'edit', bundle })}
              onDelete={(bundle) => open({ kind: 'delete', bundle })}
            />
          ))}
        </ul>
      )}

      {(dialog?.kind === 'new' || dialog?.kind === 'edit') && (
        <BundleDialog
          bundle={current}
          options={options}
          isAdmin={isAdmin}
          onClose={() => setDialog(null)}
          onStale={onStale}
          onSaved={(message) => { setDialog(null); onChanged(message, current ? editId(current.id) : NEW_ID); }}
        />
      )}
      {dialog?.kind === 'apply' && (
        <ApplyBundleDialog
          bundle={current}
          teams={teams}
          onClose={() => setDialog(null)}
          onStale={onStale}
          onApplied={(message) => { setDialog(null); onChanged(message, applyId(current.id)); }}
        />
      )}
      {dialog?.kind === 'delete' && (
        <ConfirmDialog
          title={`Delete ${current.name}?`}
          confirmLabel="Delete bundle"
          busyLabel="Deleting…"
          onConfirm={remove}
          onClose={() => setDialog(null)}
        >
          <p>People who hold this bundle lose access to its courses unless something else gives it. Their progress is kept.</p>
          <HiddenCoursesNote bundle={current} lost />
        </ConfirmDialog>
      )}
    </>
  );
}
