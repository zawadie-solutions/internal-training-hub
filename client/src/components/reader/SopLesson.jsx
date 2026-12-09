import { useState } from 'react';
import { useReadMarks } from '../lesson/useReadMarks.js';
import Icon from '../Icon.jsx';
import { card, smallButton } from '../ui.js';
import SopReader from './SopReader.jsx';

const viewHref = (id) => `/api/learn/materials/${id}/view`;

/**
 * One document of an SOP lesson: the reader, then "Mark as read" (FR-PRG-02, FR-DOC-01). The button works once the end
 * has been shown; a document already read shows "Read" at once. Key it by lesson, so nothing is carried over.
 */
function SopDocument({ sop, reads }) {
  const [ended, setEnded] = useState(false);
  const read = sop.read === true || reads.marked.has(sop.id);
  const busy = reads.saving.has(sop.id);
  const hintId = `read-hint-${sop.id}`;
  return (
    <section aria-label={`SOP: ${sop.originalName}`} className="space-y-3">
      <SopReader src={viewHref(sop.id)} mime={sop.mime} name={sop.originalName} onEnd={() => setEnded(true)} />
      <div className={`${card} flex flex-wrap items-center gap-3`}>
        {read ? (
          <span ref={reads.markRef(sop.id)} tabIndex={-1} className="inline-flex items-center gap-1 rounded-sm px-2 py-1.5 font-semibold text-success focus:outline-none focus-visible:ring-2 focus-visible:ring-primary">
            <Icon name="check_circle" />Read<span className="sr-only">: {sop.originalName}</span>
          </span>
        ) : (
          <>
            {/* aria-disabled, not disabled: the button stays reachable by keyboard and explains itself. */}
            <button type="button" ref={reads.buttonRef(sop.id)} aria-disabled={!ended || busy}
              aria-describedby={ended ? undefined : hintId}
              onClick={() => { if (ended) reads.mark(sop); }}
              className={`${smallButton} aria-disabled:cursor-not-allowed aria-disabled:opacity-70`}>
              <Icon name="done" className="!text-base" />Mark as read
            </button>
            {!ended && <p id={hintId} className="min-w-0 break-words text-sm text-ink-soft">Read to the end to mark it as read</p>}
          </>
        )}
      </div>
    </section>
  );
}

/** The documents of an SOP lesson with their read marks. `onRead(material)` saves a mark and rejects if it failed. */
export default function SopLesson({ sops, onRead }) {
  const reads = useReadMarks(onRead);
  return (
    <div className="space-y-6">
      {sops.length === 0 ? (
        <p className={`${card} text-ink-soft`}>This lesson has no document yet.</p>
      ) : sops.map((sop) => <SopDocument key={sop.id} sop={sop} reads={reads} />)}
      {reads.error && <p role="alert" className="break-words font-semibold text-danger">{reads.error}</p>}
      {/* Always in the page, so that screen readers hear the text when it arrives. */}
      <p role="status" className="sr-only">{reads.said}</p>
    </div>
  );
}
