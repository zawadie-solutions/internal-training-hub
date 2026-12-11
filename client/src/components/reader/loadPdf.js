/**
 * Opens a PDF from its bytes and returns pdf.js's loading task (`.promise` gives the document, `.destroy()` stops it).
 * Loaded only when a PDF is opened, so other pages stay small. Everything pdf.js needs comes from our own address
 * (the files under /pdfjs/ are published by vite.config.js), with no eval and no WebAssembly, so the content security
 * policy (script-src 'self', no 'wasm-unsafe-eval') holds.
 */
export async function loadPdf(data) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')).default;
  return pdfjs.getDocument({
    data,
    isEvalSupported: false,
    useWasm: false,
    enableXfa: false,
    // Images larger than this many pixels (width x height) are left out of the page rather than decoded, so one huge
    // image cannot exhaust the browser's memory. 2^26 is about 67 million pixels: an A4 page scanned at 600 dpi
    // (4960 x 7016, about 35 million) is drawn normally; a 1200 dpi A4 scan (about 139 million) would be left blank.
    maxImageSize: 2 ** 26,
    cMapUrl: '/pdfjs/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: '/pdfjs/standard_fonts/',
    wasmUrl: '/pdfjs/wasm/',
  });
}
