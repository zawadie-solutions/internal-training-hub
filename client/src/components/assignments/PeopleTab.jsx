import { useState } from 'react';
import { api } from '../../api.js';
import ConfirmDialog from '../lesson/ConfirmDialog.jsx';
import Icon from '../Icon.jsx';
import { EmptyState } from '../States.jsx';
import { inputClass, labelClass, smallButton, smallDangerButton } from '../ui.js';
import AssignDialog from './AssignDialog.jsx';
import { countOf, dueText, HiddenCoursesNote, isStale, nameOf } from './shared.jsx';

const assignId = (person) => `assign-${person.id}`;

/** Courses and bundles in one list, each knowing the address that removes it. */
const trainingOf = (person) => [
  ...person.courses.map((c) => ({ path: `courses/${c.courseId}`, kind: 'Course', title: c.title, dueDate: c.dueDate, canChange: c.canChange })),
  ...person.bundles.map((b) => ({ path: `bundles/${b.bundleId}`, bundleId: b.bundleId, kind: 'Bundle', title: b.name, dueDate: b.dueDate, canChange: b.canChange })),
];

/** A held bundle can hold courses the viewer is not told of. */
function hiddenText(bundles, item) {
  const hidden = bundles.find((b) => b.id === item.bundleId)?.hiddenCourses;
  return hidden ? ` · holds ${countOf(hidden, 'course')} you cannot see` : '';
}

function PersonCard({ person, bundles, onAssign, onRemove }) {
  const training = trainingOf(person);
  const headingId = `person-${person.id}`;
  return (
    <li aria-labelledby={headingId} className="rounded-md border border-line bg-surface p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id={headingId} className="break-words text-lg font-bold">{nameOf(person)}</h2>
          {person.name && <p className="break-all text-ink-soft">{person.email}</p>}
          {person.status === 'invited' && <p className="text-xs text-amber-800">Invited, has not signed in yet</p>}
          <p className="break-words text-sm text-ink-soft">
            {person.teams.length ? `${person.teams.length === 1 ? 'Team' : 'Teams'}: ${person.teams.join(', ')}` : 'No teams'}
          </p>
        </div>
        <button type="button" id={assignId(person)} onClick={() => onAssign(person)} className={smallButton}>
          <Icon name="add" />Assign<span className="sr-only"> to {nameOf(person)}</span>
        </button>
      </div>
      {training.length === 0 ? (
        <p className="mt-3 border-t border-line pt-3 text-ink-soft">No training assigned.</p>
      ) : (
        <ul aria-label={`Training for ${nameOf(person)}`} className="mt-3 divide-y divide-line border-t border-line">
          {training.map((item) => (
            <li key={item.path} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2">
              <div className="min-w-0">
                <p className="break-words font-semibold">{item.title}</p>
                <p className="text-sm text-ink-soft">{item.kind} · {dueText(item.dueDate)}{hiddenText(bundles, item)}</p>
              </div>
              {item.canChange ? (
                <button type="button" onClick={() => onRemove(person, item)} className={smallDangerButton}>
                  Remove<span className="sr-only"> {item.title} from {nameOf(person)}</span>
                </button>
              ) : (
                <p className="text-sm text-ink-soft">Assigned by an administrator</p>
              )}
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

/** Who holds what, and giving or removing it (FR-ASN-01). */
export default function PeopleTab({ people, options, onOpen, onChanged, onStale }) {
  const [search, setSearch] = useState('');
  const [dialog, setDialog] = useState(null); // { kind: 'assign' | 'remove', person, item? }

  if (people.length === 0) {
    return <EmptyState title="No people to assign yet" text="People appear here once they are members of a team you lead." />;
  }

  const wanted = search.trim().toLowerCase();
  const shown = wanted ? people.filter((p) => `${p.name} ${p.email}`.toLowerCase().includes(wanted)) : people;
  // Not before the last change has been read back: a dialog must not start from what it replaced.
  const open = async (next) => { if (await onOpen()) setDialog(next); };
  // The person as they are now: a reload behind the dialog (after a 409) changes what they hold.
  const person = dialog && (people.find((p) => p.id === dialog.person.id) ?? dialog.person);

  async function remove() {
    const { item } = dialog;
    try {
      await api(`/assignments/users/${person.id}/${item.path}`, { method: 'DELETE' });
    } catch (err) {
      if (isStale(err)) onStale();
      throw err; // ConfirmDialog shows the message
    }
    setDialog(null);
    onChanged(`Removed ${item.title} from ${nameOf(person)}`, assignId(person));
  }

  return (
    <>
      <div className="mb-4 max-w-sm">
        <label htmlFor="people-search" className={labelClass}>Search by name or email</label>
        <input id="people-search" type="search" value={search} onChange={(e) => setSearch(e.target.value)} autoComplete="off" className={inputClass} />
        <p role="status" className="mt-1 text-xs text-ink-soft">{wanted ? `${countOf(shown.length, 'person', 'people')} shown` : ''}</p>
      </div>
      {shown.length === 0 ? (
        <EmptyState title="No people match" text="Try a different name or email." />
      ) : (
        <ul className="space-y-3">
          {shown.map((p) => (
            <PersonCard
              key={p.id}
              person={p}
              bundles={options.bundles}
              onAssign={(person) => open({ kind: 'assign', person })}
              onRemove={(person, item) => open({ kind: 'remove', person, item })}
            />
          ))}
        </ul>
      )}

      {dialog?.kind === 'assign' && (
        <AssignDialog
          person={person}
          options={options}
          onClose={() => setDialog(null)}
          onStale={onStale}
          onSaved={(message) => { setDialog(null); onChanged(message, assignId(person)); }}
        />
      )}
      {dialog?.kind === 'remove' && (
        <ConfirmDialog
          title={`Remove ${dialog.item.title}?`}
          confirmLabel="Remove"
          busyLabel="Removing…"
          onConfirm={remove}
          onClose={() => setDialog(null)}
        >
          <p className="break-words">{nameOf(person)} will no longer see this training unless their team or another assignment gives it. Their progress is kept.</p>
          <HiddenCoursesNote bundle={options.bundles.find((b) => b.id === dialog.item.bundleId)} lost />
        </ConfirmDialog>
      )}
    </>
  );
}
