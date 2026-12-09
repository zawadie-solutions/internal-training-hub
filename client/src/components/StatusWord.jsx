const STYLES = {
  draft: 'bg-surface-high text-ink',
  in_review: 'bg-amber-50 border border-amber-200 text-amber-800',
  published: 'bg-success-soft text-success',
  archived: 'bg-surface-low border border-line text-ink-soft',
  none: 'bg-surface-low border border-line text-ink-soft',
  // A learner's progress through a lesson.
  not_started: 'bg-surface border border-line text-ink-soft',
  in_progress: 'bg-amber-50 border border-amber-200 text-amber-800',
  completed: 'bg-success-soft text-success',
};
const WORDS = {
  draft: 'Draft', in_review: 'In review', published: 'Published', archived: 'Archived', none: 'Not published',
  not_started: 'Not started', in_progress: 'In progress', completed: 'Completed',
};

export default function StatusWord({ status }) {
  return <span className={`inline-block rounded-sm px-2 py-0.5 text-xs font-semibold ${STYLES[status] ?? STYLES.none}`}>{WORDS[status] ?? WORDS.none}</span>;
}
