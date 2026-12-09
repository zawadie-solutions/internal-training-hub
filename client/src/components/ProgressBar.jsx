/** Course progress: the figure in words, with a bar that only illustrates it (FR-PRG-03). */
export default function ProgressBar({ progress }) {
  if (!progress.total) return <p className="text-sm text-ink-soft">No required lessons.</p>;
  return (
    <div>
      <p className="text-sm font-semibold">{progress.completed} of {progress.total} required {progress.total === 1 ? 'lesson' : 'lessons'} complete ({progress.percent}%)</p>
      <div aria-hidden="true" className="mt-1 h-2 overflow-hidden rounded-full bg-surface-high">
        {/* A width class cannot be built at run time, and inline styles are blocked by the page's security policy. */}
        <progress value={progress.completed} max={progress.total} className="block h-2 w-full" />
      </div>
    </div>
  );
}
