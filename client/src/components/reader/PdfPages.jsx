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
// Limits on one drawn page, whatever the screen and zoom. A page that would pass one is drawn smaller (less sharp),
// never skipped. Browsers refuse canvases past about 16384 px a side or 2^24 to 2^28 pixels, depending on the engine.
const MAX_WIDTH = 2000;
const MAX_SIDE = 16384;
const MAX_AREA = 2 ** 24;
// An undrawn page's canvas: small, with the page's proportions, so it holds the page's place and costs almost nothing.
const PLACEHOLDER_WIDTH = 100;
const placeholderHeight = (page) => Math.max(1, Math.round((PLACEHOLDER_WIDTH * page.height) / page.width));

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** A page's text for screen readers, in reading order, keeping the PDF's line ends. */
const textOf = (content) => content.items.map((item) => (item.str ?? '') + (item.hasEOL ? '\n' : '')).join('').trim();

/** The scale to draw a page of `width` x `height` points at, for a canvas shown `shownWidth` CSS pixels wide. */
function drawScale(width, height, shownWidth, pixelRatio) {
  const wanted = Math.min(shownWidth * pixelRatio, MAX_WIDTH) / width;
  return Math.min(wanted, MAX_SIDE / width, MAX_SIDE / height, Math.sqrt(MAX_AREA / (width * height)));
}

/**
 * One page: a canvas that holds its place from the start (a small canvas with the page's proportions), drawn when it
 * comes within 600px of the screen, once per zoom level, and shrunk back (with pdf.js's page resources freed) when it
 * is far away again. The canvas is hidden from screen readers; its text is beside it.
 */
function PdfPage({ doc, page, total, zoom, onShown, anchor }) {
  const canvas = useRef(null);
  const pdfPage = useRef(null);
  const [nearRef, near] = useSeen({ rootMargin: '600px' });
  const [drawnAt, setDrawnAt] = useState(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!near) {
      // Far from the screen again: give back the drawing's memory, keeping the page's place (same proportions).
      // Also a page whose drawing was cancelled on the way: its canvas was already enlarged.
      const element = canvas.current;
      if (element && (element.width !== PLACEHOLDER_WIDTH || element.height !== placeholderHeight(page))) {
        element.width = PLACEHOLDER_WIDTH;
        element.height = placeholderHeight(page);
      }
      pdfPage.current?.cleanup();
      if (drawnAt !== null) setDrawnAt(null);
      return undefined;
    }
    if (drawnAt === zoom) return undefined;
    let cancelled = false;
    let task = null;
    (async () => {
      try {
        pdfPage.current ??= await doc.getPage(page.number);
        const element = canvas.current;
        if (cancelled || !element) return;
        const base = pdfPage.current.getViewport({ scale: 1 });
        const shownWidth = element.getBoundingClientRect().width || base.width;
        const scale = drawScale(base.width, base.height, shownWidth, window.devicePixelRatio || 1);
        const viewport = pdfPage.current.getViewport({ scale });
        element.width = Math.max(1, Math.floor(viewport.width));
        element.height = Math.max(1, Math.floor(viewport.height));
        const context = element.getContext('2d');
        if (!context) throw new Error('No canvas');      // the browser could not make the canvas
        task = pdfPage.current.render({ canvasContext: context, viewport });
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
    <div ref={nearRef} id={anchor ? `${anchor}-page-${page.number}` : undefined} tabIndex={anchor ? -1 : undefined}
      className="scroll-mt-20 rounded-sm border border-line bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-primary">
      <h3 className="sr-only">Page {page.number} of {total}</h3>
      <canvas ref={canvas} width={PLACEHOLDER_WIDTH} height={placeholderHeight(page)} className="block h-auto w-full rounded-sm" aria-hidden="true" />
      {failed && <p className="border-t border-line p-3 text-danger" role="alert">Page {page.number} could not be shown.</p>}
      <p className="sr-only">{page.text || 'This page has no text that can be read aloud.'}</p>
    </div>
  );
}

/**
 * The pages of a PDF, drawn by pdf.js, in the page flow (no inner vertical scroll). `onEnd` is called when the last
 * page has been drawn and the end of the document is on screen. `onUnreadable` (optional) is called when the file cannot be opened. Links inside the PDF are not clickable (R6).
 * `anchor` (optional) gives each page the id `<anchor>-page-<number>`, so the coach's sources can go to a page.
 */
export default function PdfPages({ data, onEnd, onUnreadable, anchor }) {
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
          page.cleanup();                         // drawn later, only when near the screen
          if (cancelled) return undefined;
          pages.push({ number, width: Math.max(1, width), height: Math.max(1, height), text });
        }
        if (!cancelled) setState(pages.length ? { phase: 'ok', doc, pages } : { phase: 'empty' });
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
  useEffect(() => { if ((lastShown && atEnd) || state.phase === 'empty') onEnd(); }, [lastShown, atEnd, state.phase, onEnd]);
  useEffect(() => { if (state.phase === 'error') onUnreadable?.(); }, [state.phase, onUnreadable]);

  // At the limits a zoom button stays focusable (aria-disabled) and does nothing, so focus is never lost.
  const atMin = zoom === 0;
  const atMax = zoom === ZOOMS.length - 1;
  const zoomButton = `${smallButton} aria-disabled:cursor-not-allowed aria-disabled:opacity-70`;

  if (state.phase === 'loading') return <Loading label="Opening the document…" />;
  if (state.phase === 'empty') {
    return <p className="rounded-md border border-line bg-surface p-5 text-ink-soft">This document is empty.</p>;
  }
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
          <button type="button" className={zoomButton} aria-disabled={atMin || undefined}
            onClick={() => { if (!atMin) setZoom((z) => z - 1); }}>
            <Icon name="zoom_out" />Zoom out
          </button>
          <span className="min-w-12 text-center text-sm text-ink-soft" aria-live="polite">
            <span className="sr-only">Zoom </span>{ZOOMS[zoom].label}
          </span>
          <button type="button" className={zoomButton} aria-disabled={atMax || undefined}
            onClick={() => { if (!atMax) setZoom((z) => z + 1); }}>
            <Icon name="zoom_in" />Zoom in
          </button>
        </div>
      </div>
      {/* Focusable when zoomed, so the keyboard can scroll it sideways. */}
      <div className="overflow-x-auto" tabIndex={zoom > 0 ? 0 : undefined} role={zoom > 0 ? 'region' : undefined}
        aria-label={zoom > 0 ? 'Document pages, scroll sideways' : undefined}>
        <div className={`${ZOOMS[zoom].width} space-y-4`}>
          {state.pages.map((page) => (
            <PdfPage key={page.number} doc={state.doc} page={page} total={total} zoom={zoom} onShown={onShown} anchor={anchor} />
          ))}
        </div>
      </div>
      <div ref={endRef} className="h-px" aria-hidden="true" />
    </div>
  );
}
