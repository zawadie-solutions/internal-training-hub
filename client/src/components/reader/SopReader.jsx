import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchBytes } from '../../api.js';
import Icon from '../Icon.jsx';
import { Loading } from '../States.jsx';
import PdfPages from './PdfPages.jsx';
import TextPages from './TextPages.jsx';

const box = 'rounded-md border border-line bg-surface p-8 text-center';

/**
 * An SOP read on screen, never downloaded (FR-DOC-01, R2). `src` is the reader address
 * (/api/learn/materials/:id/view), asked with the X-ITH-Reader header. A PDF's pages are drawn by pdf.js; TXT and MD
 * are shown as plain text. `onEnd` (optional) is called once, when the end of the document has been shown.
 * `onFailed(failed)` (optional) is called with true when the document cannot be shown (missing, not loaded, or an
 * unreadable file) and with false when it is loading or shown again; never for a document that is still loading.
 * Printing shows a line saying it is not available instead of the document. `anchor` (optional): see PdfPages.
 */
export default function SopReader({ src, mime, name, onEnd, onFailed, anchor }) {
  // The answer is kept with the address it is for: an answer for another address counts as loading, so an old
  // document is never shown with a new type, and onEnd never fires for the wrong document.
  const [answer, setAnswer] = useState({ phase: 'loading', src: null });
  const state = answer.src === src ? answer : { phase: 'loading' };
  const [attempt, setAttempt] = useState(0);
  const region = useRef(null);
  const retryButton = useRef(null);
  const retried = useRef(false);

  const onEndRef = useRef(onEnd);
  useEffect(() => { onEndRef.current = onEnd; });
  const ended = useRef(false);
  useEffect(() => { ended.current = false; }, [src]);
  const end = useCallback(() => {
    if (ended.current) return;
    ended.current = true;
    onEndRef.current?.();
  }, []);

  // An unreadable file is remembered with its address; a failed or missing fetch is part of `state`.
  const [unreadable, setUnreadable] = useState(null);
  const markUnreadable = useCallback(() => setUnreadable(src), [src]);
  const failed = state.phase === 'missing' || state.phase === 'error' || (state.phase === 'ok' && unreadable === src);
  const onFailedRef = useRef(onFailed);
  useEffect(() => { onFailedRef.current = onFailed; });
  useEffect(() => { onFailedRef.current?.(failed); }, [failed, src]);

  useEffect(() => {
    const controller = new AbortController();
    setAnswer({ phase: 'loading', src });
    fetchBytes(src, { headers: { 'X-ITH-Reader': '1' }, signal: controller.signal })
      .then((data) => setAnswer({ phase: 'ok', src, data }))
      .catch((err) => {
        if (err?.name === 'AbortError') return;
        setAnswer(err.status === 404 ? { phase: 'missing', src } : { phase: 'error', src, message: err.message });
      });
    return () => controller.abort();
  }, [src, attempt]);

  // "Try again" disappears while loading: focus waits on the reader, and comes back to the button if it fails again.
  useEffect(() => {
    if (retried.current && state.phase === 'error') retryButton.current?.focus();
  }, [state.phase]);
  const retry = () => {
    retried.current = true;
    region.current?.focus();
    setAttempt((n) => n + 1);
  };

  let body;
  if (state.phase === 'loading') {
    body = <Loading label="Loading the document…" />;
  } else if (state.phase === 'missing') {
    body = (
      <div className={box} role="alert">
        <Icon name="description" className="text-ink-soft" />
        <p className="mt-2 font-semibold">This document is not available.</p>
      </div>
    );
  } else if (state.phase === 'error') {
    body = (
      <div className={box} role="alert">
        <Icon name="error" className="text-danger" />
        <p className="mt-2 font-semibold text-danger">The document could not be loaded.</p>
        <p className="mt-1 text-ink-soft">{state.message}</p>
        <button ref={retryButton} type="button" onClick={retry} className="mt-4 rounded-sm bg-primary-fill px-4 py-2 font-semibold text-white">
          Try again
        </button>
      </div>
    );
  } else if (mime === 'application/pdf') {
    body = <PdfPages key={src} data={state.data} onEnd={end} onUnreadable={markUnreadable} anchor={anchor} />;
  } else {
    body = <TextPages key={src} data={state.data} onEnd={end} />;
  }

  return (
    <>
      <section ref={region} tabIndex={-1} aria-label={name ? `Document: ${name}` : 'Document'} className="outline-none print:hidden">
        {body}
      </section>
      <p className="hidden print:block">Printing is not available for SOPs.</p>
    </>
  );
}
