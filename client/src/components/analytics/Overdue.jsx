import Icon from '../Icon.jsx';

/** "N overdue": in the warning colours when there is something to warn about. */
export default function Overdue({ count }) {
  if (!count) return <span className="text-ink-soft">0 overdue</span>;
  return (
    <span className="inline-flex items-center gap-1 rounded-sm border border-amber-200 bg-amber-50 px-2 py-0.5 font-semibold text-amber-800">
      <Icon name="warning" className="text-amber-600" />
      {count} overdue
    </span>
  );
}
