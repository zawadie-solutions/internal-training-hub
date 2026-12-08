import { useState } from 'react';
import { api } from '../../api.js';
import Dialog from '../Dialog.jsx';
import { inputClass, labelClass, primaryButton, secondaryButton } from '../ui.js';
import { DueDateField, dueText, FormError, HiddenCoursesNote, isStale, nameOf } from './shared.jsx';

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
  const [dueDate, setDueDate] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const chosen = KINDS.find((k) => k.kind === kind);
  const targets = options[chosen.path];
  const target = targets.find((t) => String(t.id) === targetId);
  const held = target && person[chosen.path].find((h) => h[chosen.key] === target.id);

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
            <select id="assign-target" value={targetId} onChange={(e) => { setTargetId(e.target.value); setError(''); }} required className={inputClass}>
              <option value="">Choose a {chosen.kind}</option>
              {targets.map((t) => <option key={t.id} value={t.id}>{kind === 'course' ? courseLabel(t) : bundleLabel(t)}</option>)}
            </select>
          )}
        </div>
        {kind === 'bundle' && <HiddenCoursesNote bundle={target} />}
        {held?.canChange && (
          <p role="status" className="text-sm text-ink-soft">
            {nameOf(person)} already has this ({dueText(held.dueDate)}). Saving replaces the due date with the one below.
          </p>
        )}
        <DueDateField id="assign-due" value={dueDate} onChange={setDueDate} />
        <div className="flex flex-wrap justify-end gap-3 pt-2">
          <button type="button" onClick={onClose} className={secondaryButton}>Cancel</button>
          <button type="submit" disabled={busy || targets.length === 0} className={primaryButton}>{busy ? 'Assigning…' : 'Assign'}</button>
        </div>
      </form>
    </Dialog>
  );
}
