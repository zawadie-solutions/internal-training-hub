/**
 * A bar that only illustrates a figure given in words next to it, so it is hidden from screen readers. From half way
 * (50% or more) the filled part turns the success green; below that it stays the primary colour (FR-PRG-01).
 * A width class cannot be built at run time, and inline styles are blocked by the page's security policy, hence
 * `<progress>`, styled in theme.css.
 */
export function Meter({ value, max = 100, className = '' }) {
  const good = max > 0 && value / max >= 0.5;
  return <progress aria-hidden="true" value={value} max={max} className={`block h-2 w-full ${good ? 'progress-good' : ''} ${className}`} />;
}

/** Course progress: the figure in words, with a bar that only illustrates it (FR-PRG-03). */
export default function ProgressBar({ progress }) {
  if (!progress.total) return <p className="text-sm text-ink-soft">No required lessons.</p>;
  return (
    <div>
      <p className="text-sm font-semibold">{progress.completed} of {progress.total} required {progress.total === 1 ? 'lesson' : 'lessons'} complete ({progress.percent}%)</p>
      <div className="mt-1 h-2 overflow-hidden rounded-full bg-surface-high">
        <Meter value={progress.completed} max={progress.total} />
      </div>
    </div>
  );
}
