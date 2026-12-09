import { useCallback, useEffect, useRef, useState } from 'react';
import Icon from '../Icon.jsx';
import { Loading } from '../States.jsx';
import { smallButton } from '../ui.js';
import { loadPdf } from './loadPdf.js';
import { useSeen } from './useSeen.js';

// Zoom widens the pages inside a box that scrolls sideways. Classes only: the policy allows no inline styles.
const ZOOMS = [
  { width: 'w-full', label: '100%' },
  { width: 'w-[150%]', label: '150%' },
  { width: 'w-[200%]', label: '200%' },
];
const MAX_PIXELS = 2000;     // widest a page is drawn, whatever the screen and zoom

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** A page's text for screen readers, in reading order, keeping the PDF's line ends. */
const textOf = (content) => content.items.map((item) => (item.str ?? '') + (item.hasEOL ? '\n' : '')).join('').trim();

/**
 * One page: a canvas that holds its place from the start (width and height from the page size), drawn when it comes
 * within 600px of the screen, once per zoom level, and cleared when it is far away again. The canvas is hidden from
 * screen readers; its text is beside it.
 */
function PdfPage({ doc, page, total, zoom, onShown }) {
  const canvas = useRef(null);
  const [nearRef, near] = useSeen({ rootMargin: '600px' });
  const [drawnAt, setDrawnAt] = useState(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!near) {
      // Far from the screen again: give back the drawing's memory, keeping the page's place (same proportions).
      if (drawnAt !== null && canvas.current) {
        canvas.current.width = page.width;
        canvas.current.height = page.height;
        setDrawnAt(null);
      }
      return undefined;
    }
    if (drawnAt === zoom) return undefined;
    let cancelled = false;
    let task = null;
    (async () => {
      try {
        const pdfPage = await doc.getPage(page.number);
        const element = canvas.current;
        if (cancelled || !element) return;
        const base = pdfPage.getViewport({ scale: 1 });
        const shownWidth = element.getBoundingClientRect().width || base.width;
        const pixels = Math.min(shownWidth * (window.devicePixelRatio || 1), MAX_PIXELS);
        const viewport = pdfPage.getViewport({ scale: pixels / base.width });
        element.width = Math.floor(viewport.width);
        element.height = Math.floor(viewport.height);
        task = pdfPage.render({ canvasContext: element.getContext('2d'), viewport });
        await task.promise;
        if (cancelled) return;
        setFailed(false);
        setDrawnAt(zoom);
        onShown(page.number);
      } catch (err) {
        if (cancelled || err?.name === 'RenderingCancelledException') return;
        setFailed(true);
        setDrawnAt(zoom);
        onShown(page.number);   // what cannot be drawn is said in words, so the reader is not stuck before the end
      }
    })();
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [near, zoom, drawnAt, doc, page, onShown]);

  return (
    <div ref={nearRef} className="rounded-sm border border-line bg-white">
      <h3 className="sr-only">Page {page.number} of {total}</h3>
      <canvas ref={canvas} width={page.width} height={page.height} className="block h-auto w-full rounded-sm" aria-hidden="true" />
      {failed && <p className="border-t border-line p-3 text-danger" role="alert">Page {page.number} could not be shown.</p>}
      <p className="sr-only">{page.text || 'This page has no text that can be read aloud.'}</p>
    </div>
  );
}

/**
 * The pages of a PDF, drawn by pdf.js, in the page flow (no inner vertical scroll). `onEnd` is called when the last
 * page has been drawn and the end of the document is on screen. Links inside the PDF are not clickable (R6).
 */
export default function PdfPages({ data, onEnd }) {
  const [state, setState] = useState({ phase: 'loading' });
  const [zoom, setZoom] = useState(0);
  const [lastShown, setLastShown] = useState(false);
  const [endRef, atEnd] = useSeen({ once: true });

  useEffect(() => {
    let cancelled = false;
    let task = null;
    setState({ phase: 'loading' });
    setLastShown(false);
    (async () => {
      try {
        task = await loadPdf(data.slice(0));     // pdf.js takes the buffer over: give it a copy
        if (cancelled) return task.destroy();
        const doc = await task.promise;
        const pages = [];
        for (let number = 1; number <= doc.numPages; number += 1) {
          const page = await doc.getPage(number);
          const { width, height } = page.getViewport({ scale: 1 });
          const text = await page.getTextContent().then(textOf, () => '');
          if (cancelled) return undefined;
          pages.push({ number, width: Math.round(width), height: Math.round(height), text });
        }
        if (!cancelled) setState({ phase: 'ok', doc, pages });
      } catch (err) {
        if (cancelled) return undefined;
        setState({ phase: 'error', password: err?.name === 'PasswordException' });
      }
      return undefined;
    })();
    return () => {
      cancelled = true;
      task?.destroy();
    };
  }, [data]);

  const total = state.phase === 'ok' ? state.pages.length : 0;
  const onShown = useCallback((number) => { if (number === total) setLastShown(true); }, [total]);
  useEffect(() => { if (lastShown && atEnd) onEnd(); }, [lastShown, atEnd, onEnd]);

  if (state.phase === 'loading') return <Loading label="Opening the document…" />;
  if (state.phase === 'error') {
    return (
      <div className="rounded-md border border-line bg-surface p-8 text-center" role="alert">
        <Icon name="error" className="text-danger" />
        <p className="mt-2 font-semibold">
          {state.password ? 'This PDF is protected with a password, so it cannot be shown.' : 'This document could not be opened.'}
        </p>
        <p className="mt-1 text-ink-soft">Tell your team lead.</p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-semibold">{plural(total, 'page')}</p>
        <div className="flex items-center gap-2">
          <button type="button" className={smallButton} onClick={() => setZoom((z) => z - 1)} disabled={zoom === 0}>
            <Icon name="zoom_out" />Zoom out
          </button>
          <span className="min-w-12 text-center text-sm text-ink-soft" aria-live="polite">
            <span className="sr-only">Zoom </span>{ZOOMS[zoom].label}
          </span>
          <button type="button" className={smallButton} onClick={() => setZoom((z) => z + 1)} disabled={zoom === ZOOMS.length - 1}>
            <Icon name="zoom_in" />Zoom in
          </button>
        </div>
      </div>
      {/* Focusable when zoomed, so the keyboard can scroll it sideways. */}
      <div className="overflow-x-auto" tabIndex={zoom > 0 ? 0 : undefined} role={zoom > 0 ? 'region' : undefined}
        aria-label={zoom > 0 ? 'Document pages, scroll sideways' : undefined}>
        <div className={`${ZOOMS[zoom].width} space-y-4`}>
          {state.pages.map((page) => (
            <PdfPage key={page.number} doc={state.doc} page={page} total={total} zoom={zoom} onShown={onShown} />
          ))}
        </div>
      </div>
      <div ref={endRef} className="h-px" aria-hidden="true" />
    </div>
  );
}
