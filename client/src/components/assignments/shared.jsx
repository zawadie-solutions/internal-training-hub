/** Words and pieces shared by the Assignments screen (FR-ASN-01, FR-ASN-02). */
import { useEffect, useRef } from 'react';
import { inputClass, labelClass } from '../ui.js';

export const nameOf = (person) => person.name || person.email;

// A due date is a day, not a moment: read and shown in UTC so it never shifts by one.
export const dueText = (dueDate) => (dueDate
  ? `Due ${new Date(dueDate).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}`
  : 'No due date');

export const countOf = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** Takes focus when it appears: the button that sent the form was disabled meanwhile, and may be far below. */
function ErrorMessage({ children }) {
  const ref = useRef(null);
  useEffect(() => { ref.current.focus(); }, []);
  return <p ref={ref} tabIndex={-1} role="alert" className="rounded-sm border border-danger bg-danger-soft px-3 py-2 text-danger">{children}</p>;
}

export const FormError = ({ children }) => (children ? <ErrorMessage>{children}</ErrorMessage> : null);

/** For a team lead: a bundle can hold courses they are not told of, and giving the bundle gives those too. */
export function HiddenCoursesNote({ bundle }) {
  if (!bundle?.hiddenCourses) return null;
  const one = bundle.hiddenCourses === 1;
  return (
    <p role="status" className="rounded-sm border border-amber-200 bg-amber-50 px-3 py-2 text-amber-800">
      This bundle holds {countOf(bundle.hiddenCourses, 'course')} you cannot see. {one ? 'It is' : 'They are'} given too.
    </p>
  );
}

export function DueDateField({ id, value, onChange }) {
  return (
    <div>
      <label htmlFor={id} className={labelClass}>Due date (optional)</label>
      <input id={id} type="date" value={value} onChange={(e) => onChange(e.target.value)} max="9999-12-31" className={inputClass} />
    </div>
  );
}

/** The answer says the screen is out of date (gone, or changed by someone else): reload behind the dialog. */
export const isStale = (err) => err.status === 404 || err.status === 409;
