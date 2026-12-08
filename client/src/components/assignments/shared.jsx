/** Words and pieces shared by the Assignments screen and the invite dialog (FR-ASN-01, FR-ASN-02, FR-ADM-02). */
import { dayText } from '../DueDate.jsx';
import { inputClass, labelClass } from '../ui.js';

export const nameOf = (person) => person.name || person.email;

export const dueText = (dueDate) => (dueDate ? `Due ${dayText(dueDate)}` : 'No due date');

// How a course or bundle from GET /assignments/options is named where one is chosen.
export const courseLabel = (c) => `${c.title} (${c.teamName})${c.published ? '' : ', nothing published yet'}`;
export const bundleLabel = (b) => `${b.name} (${b.teamName ?? 'Company-wide'})`;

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
