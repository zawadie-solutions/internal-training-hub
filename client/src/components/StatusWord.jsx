const STYLES = {
  draft: 'bg-surface-high text-ink',
  in_review: 'bg-amber-50 border border-amber-200 text-amber-800',
  published: 'bg-success-soft text-success',
  archived: 'bg-surface-low border border-line text-ink-soft',
  none: 'bg-surface-low border border-line text-ink-soft',
};
const WORDS = { draft: 'Draft', in_review: 'In review', published: 'Published', archived: 'Archived', none: 'Not published' };

export default function StatusWord({ status }) {
  return <span className={`inline-block rounded-sm px-2 py-0.5 text-xs font-semibold ${STYLES[status] ?? STYLES.none}`}>{WORDS[status] ?? WORDS.none}</span>;
}
