import { useState } from 'react';
import { api } from '../../api.js';
import Dialog from '../Dialog.jsx';
import FormError from '../FormError.jsx';
import { inputClass, labelClass, primaryButton, secondaryButton } from '../ui.js';
import { DueDateField, dueText, HiddenCoursesNote, isStale, nameOf } from './shared.jsx';

const KINDS = [
  { kind: 'course', label: 'Course', path: 'courses', key: 'courseId' },
  { kind: 'bundle', label: 'Bundle', path: 'bundles', key: 'bundleId' },
];

const courseLabel = (c) => `${c.title} (${c.teamName})${c.published ? '' : ', nothing published yet'}`;
const bundleLabel = (b) => `${b.name} (${b.teamName ?? 'Company-wide'})`;

/** Gives one person one course or bundle (FR-ASN-01). Giving what they already have changes its due date. */
export default function AssignDialog({ person, options, onClose, onSaved, onStale }) {
  const [kind, setKind] = useState('course');
  const [targetId, setTargetId] = useState('');
  const [typedDate, setDueDate] = useState(null); // null until the field is used
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const chosen = KINDS.find((k) => k.kind === kind);
  const targets = options[chosen.path];
  const target = targets.find((t) => String(t.id) === targetId);
  const held = target && person[chosen.path].find((h) => h[chosen.key] === target.id);
  const locked = held ? !held.canChange : false;
  // What they already have is shown with its date, so saving does not clear it unasked.
  const dueDate = typedDate ?? held?.dueDate ?? '';

  async function onSubmit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api(`/assignments/users/${person.id}/${chosen.path}/${targetId}`, { method: 'PUT', body: { dueDate: dueDate || null } });
      onSaved(`Assigned to ${nameOf(person)}`);
    } catch (err) {
      setError(err.message);
      setBusy(false);
      if (isStale(err)) onStale();
    }
  }

  return (
    <Dialog title={`Assign to ${nameOf(person)}`} onClose={onClose}>
      <form onSubmit={onSubmit} className="space-y-4">
        <FormError>{error}</FormError>
        <fieldset className="min-w-0">
          <legend className={labelClass}>What to assign</legend>
          <div className="flex flex-wrap gap-x-6 gap-y-2">
            {KINDS.map((k) => (
              <label key={k.kind} className="flex items-center gap-2">
                <input
                  type="radio"
                  name="assign-kind"
                  value={k.kind}
                  checked={kind === k.kind}
                  onChange={() => { setKind(k.kind); setTargetId(''); setError(''); }}
                  className="size-4"
                />
                {k.label}
              </label>
            ))}
          </div>
        </fieldset>
        <div>
          <label htmlFor="assign-target" className={labelClass}>{chosen.label}</label>
          {targets.length === 0 ? (
            <p id="assign-target" className="text-ink-soft">There are no {chosen.path} you can assign yet.</p>
          ) : (
            <select id="assign-target" value={target ? targetId : ''} onChange={(e) => { setTargetId(e.target.value); setError(''); }} required className={inputClass}>
              <option value="">Choose a {chosen.kind}</option>
              {targets.map((t) => <option key={t.id} value={t.id}>{kind === 'course' ? courseLabel(t) : bundleLabel(t)}</option>)}
            </select>
          )}
        </div>
        {kind === 'bundle' && <HiddenCoursesNote bundle={target} />}
        {held && (
          <p id="assign-held" role="status" className={locked ? 'rounded-sm border border-amber-200 bg-amber-50 px-3 py-2 text-amber-800' : 'text-sm text-ink-soft'}>
            {nameOf(person)} already has this ({dueText(held.dueDate)}).{' '}
            {locked ? 'An administrator assigned it, so only an administrator can change it.' : 'Saving sets its due date to the one below.'}
          </p>
        )}
        <DueDateField id="assign-due" value={dueDate} onChange={setDueDate} describedBy={held ? 'assign-held' : undefined} />
        <div className="flex flex-wrap justify-end gap-3 pt-2">
          <button type="button" onClick={onClose} className={secondaryButton}>Cancel</button>
          <button type="submit" disabled={busy || locked || targets.length === 0} className={primaryButton}>{busy ? 'Assigning…' : 'Assign'}</button>
        </div>
      </form>
    </Dialog>
  );
}
