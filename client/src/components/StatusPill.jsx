import Icon from './Icon.jsx';

// The word always shows; colour only supports it. Amber is the warning colour.
const STATUSES = {
  overdue: ['Overdue', 'border-amber-200 bg-amber-50 text-amber-800'],
  due_soon: ['Due soon', 'border-line bg-surface-high text-ink'],
  in_progress: ['In progress', 'border-line bg-surface-low text-primary'],
  not_started: ['Not started', 'border-line bg-surface text-ink-soft'],
  completed: ['Completed', 'border-success-soft bg-success-soft text-success'],
  optional: ['No required lessons', 'border-line bg-surface-low text-ink-soft'],
};

/** Where a person stands on a course, as the server decides it (FR-PRG-04). */
export default function StatusPill({ status }) {
  const [word, colours] = STATUSES[status];
  return (
    <span className={`inline-flex items-center gap-1 rounded-sm border px-2 py-0.5 text-xs font-semibold ${colours}`}>
      {status === 'overdue' && <Icon name="warning" className="text-amber-600" />}
      {word}
    </span>
  );
}
