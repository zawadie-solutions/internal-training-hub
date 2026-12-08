/** Words and pieces shared by the Assignments screen (FR-ASN-01, FR-ASN-02). */
import { inputClass, labelClass } from '../ui.js';

export const nameOf = (person) => person.name || person.email;

// A due date is a day, not a moment: read and shown in UTC so it never shifts by one.
export const dueText = (dueDate) => (dueDate
  ? `Due ${new Date(dueDate).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}`
  : 'No due date');

export const countOf = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/**
 * For a team lead: a bundle can hold courses they are not told of. Giving the bundle gives those too, and taking it away
 * (`lost`) takes them with it.
 */
export function HiddenCoursesNote({ bundle, lost = false }) {
  if (!bundle?.hiddenCourses) return null;
  const one = bundle.hiddenCourses === 1;
  return (
    <p role="status" className="rounded-sm border border-amber-200 bg-amber-50 px-3 py-2 text-amber-800">
      This bundle holds {countOf(bundle.hiddenCourses, 'course')} you cannot see.{' '}
      {lost ? `Access to ${one ? 'it' : 'them'} can be lost too.` : `${one ? 'It is' : 'They are'} given too.`}
    </p>
  );
}

export function DueDateField({ id, value, onChange, describedBy }) {
  return (
    <div>
      <label htmlFor={id} className={labelClass}>Due date (optional)</label>
      <input id={id} type="date" value={value} onChange={(e) => onChange(e.target.value)} aria-describedby={describedBy} max="9999-12-31" className={inputClass} />
    </div>
  );
}

/** The answer says the screen is out of date (gone, or changed by someone else): reload behind the dialog. */
export const isStale = (err) => err.status === 404 || err.status === 409;
