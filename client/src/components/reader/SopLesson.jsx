import { useEffect, useState } from 'react';
import { useReadMarks } from '../lesson/useReadMarks.js';
import NextStep from '../lesson/NextStep.jsx';
import Icon from '../Icon.jsx';
import { card, smallButton } from '../ui.js';
import SopReader from './SopReader.jsx';

const viewHref = (id) => `/api/learn/materials/${id}/view`;
const FAILED = 'This document could not be opened, so it cannot be marked as read yet. Tell your team lead.';

/**
 * One document of an SOP lesson: the reader, then "Mark as read" (FR-PRG-02, FR-DOC-01). The button works once the end
 * has been shown; a document already read shows "Read" at once. Once the lesson is completed the way on is offered here
 * too, under "Read", so that it is next to where focus is. Key it by lesson, so nothing is carried over.
 */
function SopDocument({ sop, reads, completed, next, courseId }) {
  const [ended, setEnded] = useState(false);
  const [failed, setFailed] = useState(false);
  const { say } = reads;
  const read = sop.read === true || reads.marked.has(sop.id);
  const busy = reads.saving.has(sop.id);
  const hintId = `read-hint-${sop.id}`;
  return (
    <section id={`sop-${sop.id}`} tabIndex={-1} aria-label={`SOP: ${sop.originalName}`} className="scroll-mt-20 space-y-3 rounded-md focus:outline-none focus-visible:ring-2 focus-visible:ring-primary">
      <SopReader src={viewHref(sop.id)} mime={sop.mime} name={sop.originalName} onFailed={setFailed} anchor={`sop-${sop.id}`}
        onEnd={() => { setEnded(true); if (!read) say('You can now mark it as read'); }} />
      <div className={`${card} space-y-3`}>
        <div className="flex flex-wrap items-center gap-3">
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
              {!ended && (
                <p id={hintId} className="min-w-0 break-words text-sm text-ink-soft">
                  {failed ? FAILED : 'Read to the end to mark it as read'}
                </p>
              )}
            </>
          )}
        </div>
        {read && completed && <p><NextStep next={next} courseId={courseId} /></p>}
      </div>
    </section>
  );
}

/**
 * The documents of an SOP lesson with their read marks. `onRead(material)` saves a mark and rejects if it failed.
 * `completed`, `next` (the following lesson, if any) and `courseId` say where to go on.
 */
export default function SopLesson({ sops, onRead, completed, next, courseId }) {
  const reads = useReadMarks(onRead);
  const { say, marked } = reads;
  const nextText = next ? `Next lesson: ${next.title}.` : 'Back to the course is available.';
  // The mark is announced at once; the completion follows when the page has the new figures.
  useEffect(() => {
    if (marked.size > 0 && completed) say(`Marked as read. ${nextText}`);
  }, [marked.size, completed, nextText, say]);
  return (
    <div className="space-y-6">
      {sops.length === 0 ? (
        <p className={`${card} text-ink-soft`}>This lesson has no document yet.</p>
      ) : sops.map((sop) => <SopDocument key={sop.id} sop={sop} reads={reads} completed={completed} next={next} courseId={courseId} />)}
      {reads.error && <p role="alert" className="break-words font-semibold text-danger">{reads.error}</p>}
      {/* Always in the page, so that screen readers hear the text when it arrives. */}
      <p role="status" className="sr-only">{reads.said}</p>
    </div>
  );
}
