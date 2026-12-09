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
    cMapUrl: '/pdfjs/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: '/pdfjs/standard_fonts/',
    wasmUrl: '/pdfjs/wasm/',
  });
}
