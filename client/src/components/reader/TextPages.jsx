import { useEffect, useMemo } from 'react';
import { useSeen } from './useSeen.js';

/**
 * A TXT or MD document, shown as written, as plain text (R2). Never parsed as Markdown or HTML: React escapes it.
 * `onEnd` is called when the end of the text has been on screen.
 */
export default function TextPages({ data, onEnd }) {
  const text = useMemo(() => new TextDecoder('utf-8').decode(data), [data]);
  const [endRef, atEnd] = useSeen({ once: true });
  useEffect(() => { if (atEnd) onEnd(); }, [atEnd, onEnd]);

  return (
    <div className="rounded-md border border-line bg-surface p-5 sm:p-8">
      {text.trim()
        ? <div className="whitespace-pre-wrap break-words text-base leading-relaxed">{text}</div>
        : <p className="text-ink-soft">This document is empty.</p>}
      <div ref={endRef} className="h-px" aria-hidden="true" />
    </div>
  );
}
