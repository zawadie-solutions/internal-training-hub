import Icon from './Icon.jsx';

// A due date is a day, not a moment: read and shown in UTC so it never shifts by one.
export const dayText = (day) => new Date(day).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/** When a course is due, or nothing without a date. The server decides what is overdue (FR-ASN-01, L6). */
export default function DueDate({ dueDate, overdue }) {
  if (!dueDate) return null;
  if (!overdue) return <p className="text-sm font-semibold text-ink-soft">Due {dayText(dueDate)}</p>;
  return (
    <p className="flex w-fit max-w-full items-center gap-2 rounded-sm border border-amber-200 bg-amber-50 px-3 py-1 text-sm font-semibold text-amber-800">
      <Icon name="warning" className="shrink-0 text-amber-600" />
      <span>Overdue: was due {dayText(dueDate)}</span>
    </p>
  );
}
