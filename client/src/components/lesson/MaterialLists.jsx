import { useEffect, useRef, useState } from 'react';
import Icon from '../Icon.jsx';
import { card, smallButton } from '../ui.js';

/**
 * Marking SOPs as read (FR-PRG-02). `onRead(material)` saves the mark and rejects if it could not.
 * A saved mark shows at once, without waiting for the page to be fetched again.
 */
function useReadMarks(onRead) {
  const [marked, setMarked] = useState(() => new Set());
  const [saving, setSaving] = useState(() => new Set());
  const [said, setSaid] = useState('');
  const [error, setError] = useState('');
  const [focusId, setFocusId] = useState(null);
  const buttons = useRef(new Map());
  const marks = useRef(new Map());

  useEffect(() => {
    if (focusId === null) return;
    marks.current.get(focusId)?.focus();
    setFocusId(null);
  }, [focusId]);

  const toggled = (id, on) => (old) => {
    const next = new Set(old);
    if (on) next.add(id); else next.delete(id);
    return next;
  };

  async function mark(material) {
    if (saving.has(material.id)) return;
    setSaving(toggled(material.id, true));
    setSaid(''); // emptied first, so that the same words are announced again
    setError('');
    try {
      await onRead(material);
      // The button is about to go: take focus along, unless the person has already moved elsewhere.
      const at = document.activeElement;
      if (at === document.body || at === buttons.current.get(material.id)) setFocusId(material.id);
      setMarked(toggled(material.id, true));
      setSaid('Marked as read');
    } catch (err) {
      setError(`${material.originalName} was not marked as read. ${err.message}`);
    } finally {
      setSaving(toggled(material.id, false));
    }
  }

  const keep = (map, id) => (node) => { if (node) map.current.set(id, node); else map.current.delete(id); };
  return { marked, saving, said, error, mark, buttonRef: (id) => keep(buttons, id), markRef: (id) => keep(marks, id) };
}

/**
 * `href(id)` gives the download address: the lead preview and the learner pages use different routes.
 * With `onRead`, unread SOPs can be marked as read. The lead preview passes none, and its materials have no `read`.
 */
export function SopList({ sops, href, onRead, id = 'lesson-sops', emptyText = 'This lesson has no SOPs.' }) {
  const reads = useReadMarks(onRead);
  return (
    <section aria-labelledby={id} className={card}>
      <h2 id={id} className="mb-3 text-lg font-bold">SOPs</h2>
      {sops.length === 0 ? (
        <p className="text-ink-soft">{emptyText}</p>
      ) : (
        <ul className="space-y-2">
          {sops.map((m) => (
            <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line bg-surface-low p-3">
              <span className="flex min-w-0 items-center gap-2 font-semibold"><Icon name="description" className="shrink-0 text-primary" /><span className="min-w-0 break-all">{m.originalName}</span></span>
              <span className="flex flex-wrap items-center gap-2">
                <a href={href(m.id)} className={smallButton}>
                  <Icon name="download" className="!text-base" />Download<span className="sr-only">: {m.originalName}</span>
                </a>
                {(m.read === true || reads.marked.has(m.id)) ? (
                  <span ref={reads.markRef(m.id)} tabIndex={-1} className="inline-flex items-center gap-1 rounded-sm px-2 py-1.5 text-sm font-semibold text-success">
                    <Icon name="check_circle" className="!text-base" />Read<span className="sr-only">: {m.originalName}</span>
                  </span>
                ) : onRead && m.read === false && (
                  // aria-disabled, not disabled: a disabled button loses keyboard focus while the mark is saved.
                  <button type="button" ref={reads.buttonRef(m.id)} onClick={() => reads.mark(m)} aria-disabled={reads.saving.has(m.id)}
                    className={`${smallButton} aria-disabled:cursor-wait aria-disabled:opacity-70`}>
                    <Icon name="done" className="!text-base" />Mark as read<span className="sr-only">: {m.originalName}</span>
                  </button>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      {reads.error && <p role="alert" className="mt-3 break-words font-semibold text-danger">{reads.error}</p>}
      {/* Always in the page, so that screen readers hear the text when it arrives. */}
      {onRead && <p role="status" className="sr-only">{reads.said}</p>}
    </section>
  );
}

export function ScreenshotList({ shots, href, id = 'lesson-shots' }) {
  return (
    <section aria-labelledby={id} className={card}>
      <h2 id={id} className="mb-3 text-lg font-bold">Screenshots</h2>
      {shots.length === 0 ? (
        <p className="text-ink-soft">This lesson has no screenshots.</p>
      ) : (
        <ol className="space-y-5">
          {shots.map((m) => (
            <li key={m.id}>
              <figure>
                <img src={href(m.id)} alt={m.caption} loading="lazy" className="max-h-[32rem] w-full rounded-sm border border-line bg-surface-low object-contain" />
                <figcaption className="mt-2 break-words font-semibold">{m.caption}</figcaption>
              </figure>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
