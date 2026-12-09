import { open, readFile } from 'node:fs/promises';
import { fileTypeFromFile } from 'file-type';
import JSZip from 'jszip';
import mammoth from 'mammoth';
import { PDFParse } from 'pdf-parse';

export class DocumentError extends Error {
  constructor(status, publicMessage) {
    super(publicMessage);
    this.status = status;
    this.publicMessage = publicMessage;
  }
}

export const MB = 1024 * 1024;
export const LIMITS = { sop: 20 * MB, screenshot: 5 * MB };
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const ALLOWED = {
  sop: { pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown' },
  screenshot: { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' },
};
const DETECTED = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };
const WORDS = { sop: 'PDF, TXT or MD', screenshot: 'PNG, JPEG or WebP' };

/** A display name that is safe to store and to put in a header: no paths, no control characters. */
export function safeOriginalName(name) {
  const base = String(name ?? '').split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 255);
  return base || 'file';
}

async function looksLikeText(filePath) {
  const handle = await open(filePath, 'r');
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(8192), 0, 8192, 0);
    const sample = buffer.subarray(0, bytesRead);
    if (sample.includes(0)) return false;
    // stream: true tolerates only a character cut off by the end of the sample; anything else that is not UTF-8 is refused.
    try { new TextDecoder('utf-8', { fatal: true }).decode(sample, { stream: bytesRead === buffer.length }); return true; } catch { return false; }
  } finally { await handle.close(); }
}

/** Checks the extension AND the content. Returns { ext, mime } or throws a DocumentError(400). */
export async function inspectFile(filePath, originalName, type) {
  const allowed = ALLOWED[type];
  const ext = safeOriginalName(originalName).toLowerCase().match(/\.([a-z0-9]+)$/)?.[1]?.replace('jpeg', 'jpg');
  if (type === 'sop' && ext === 'docx') throw new DocumentError(400, 'Use a PDF, TXT or MD file. Save a Word document as PDF first.');
  if (!allowed || !ext || !Object.hasOwn(allowed, ext)) throw new DocumentError(400, `Use a ${WORDS[type] ?? 'supported'} file.`);
  const detected = await fileTypeFromFile(filePath);
  if (DETECTED[ext]) {
    if (detected?.mime !== DETECTED[ext]) throw new DocumentError(400, `That file is not really a ${ext.toUpperCase()}. Use a ${WORDS[type]} file.`);
  } else if (detected || !(await looksLikeText(filePath))) {
    throw new DocumentError(400, `That file is not plain text. Use a ${WORDS[type]} file.`);
  }
  return { ext, mime: allowed[ext] };
}

const CHUNK_MAX = 2000;

/** Bounds on one extraction. An object so tests can lower them; nothing else changes it. */
export const EXTRACT_LIMITS = { pages: 300, chars: 2_000_000, chunks: 5000, millis: 60_000, docxBytes: 100 * 1024 * 1024 };

/** A document the system will not read (too big, too slow, not readable): failed at once, never retried. */
export class ExtractError extends Error {}

const tooMuchText = () => {
  const n = EXTRACT_LIMITS.chars;
  return new ExtractError(`It has more text than the system can read (limit about ${n >= 1_000_000 ? `${n / 1_000_000} million` : n} characters).`);
};

/** Rejects with an ExtractError after `ms`. The timer is always cleared. A CPU-bound parse cannot be interrupted: this frees the job, not the CPU. */
export function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new ExtractError('This document took too long to read.')), ms); });
  promise.catch(() => {});                                   // a late failure after the timeout must not become an unhandled rejection
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Splits text at paragraph boundaries into pieces of at most CHUNK_MAX characters. `budget.count` counts pieces across the whole document. */
function splitText(text, budget) {
  const pieces = [];
  let current = '';
  const push = (piece) => {
    if (++budget.count > EXTRACT_LIMITS.chunks) throw tooMuchText();
    pieces.push(piece);
  };
  const flush = () => { if (current.trim()) push(current.trim()); current = ''; };
  for (const paragraph of text.replace(/\r\n?/g, '\n').split(/\n{2,}/)) {
    const p = paragraph.trim();
    if (!p) continue;
    if (p.length > CHUNK_MAX) {
      flush();
      for (let rest = p; rest.length; ) {
        let cut = rest.length <= CHUNK_MAX ? rest.length : rest.lastIndexOf(' ', CHUNK_MAX);
        if (cut <= 0) cut = Math.min(CHUNK_MAX, rest.length);
        push(rest.slice(0, cut).trim());
        rest = rest.slice(cut).trim();
      }
    } else if (current && current.length + p.length + 2 > CHUNK_MAX) { flush(); current = p; }
    else current = current ? `${current}\n\n${p}` : p;
  }
  flush();
  return pieces;
}

function splitMarkdown(text, budget) {
  const chunks = [];
  let heading = '';
  let body = [];
  let fence = null;                                           // the marker of an open code fence; # lines inside it are code
  const flush = () => {
    const joined = body.join('\n').trim();
    if (joined) for (const piece of splitText(joined, budget)) chunks.push({ heading, text: piece });
    body = [];
  };
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    const marker = /^ {0,3}(```|~~~)/.exec(line)?.[1];
    if (marker && (!fence || fence === marker)) { fence = fence ? null : marker; body.push(line); continue; }
    const match = fence ? null : /^#{1,6}\s+(.*\S)\s*$/.exec(line);
    if (match) { flush(); heading = match[1].replace(/\s+#+$/, '').slice(0, 200); } else body.push(line);
  }
  flush();
  return chunks;
}

const readText = async (filePath) => {
  const text = (await readFile(filePath, 'utf8')).replace(/^\uFEFF/, '');
  if (text.length > EXTRACT_LIMITS.chars) throw tooMuchText();
  return text;
};

async function extract(filePath, ext) {
  const budget = { count: 0 };
  let chunks;
  if (ext === 'txt') chunks = splitText(await readText(filePath), budget).map((text) => ({ heading: '', text }));
  else if (ext === 'md') chunks = splitMarkdown(await readText(filePath), budget);
  else if (ext === 'docx') {
    // A Word file is a zip: refuse one that would expand beyond the limit before anything is decompressed (zip bomb).
    const zip = await JSZip.loadAsync(await readFile(filePath));
    let expanded = 0;
    for (const entry of Object.values(zip.files)) expanded += entry._data?.uncompressedSize ?? 0;
    if (expanded > EXTRACT_LIMITS.docxBytes) throw new ExtractError('This document expands to more than the system can read.');
    const { value } = await mammoth.extractRawText({ path: filePath });
    if (value.length > EXTRACT_LIMITS.chars) throw tooMuchText();
    chunks = splitText(value, budget).map((text) => ({ heading: '', text }));
  } else if (ext === 'pdf') {
    const parser = new PDFParse({ data: await readFile(filePath) });
    try {
      const result = await parser.getText({ first: EXTRACT_LIMITS.pages + 1 });      // one page more than allowed, to tell "too long" from "just fits"
      if (result.pages.length > EXTRACT_LIMITS.pages) throw new ExtractError(`This document is too large to read (limit: ${EXTRACT_LIMITS.pages} pages).`);
      let total = 0;
      chunks = [];
      for (const page of result.pages) {
        total += (page.text ?? '').length;
        if (total > EXTRACT_LIMITS.chars) throw tooMuchText();
        for (const text of splitText(page.text ?? '', budget)) chunks.push({ heading: `Page ${page.num}`, text });
      }
    } finally { await parser.destroy(); }
  } else throw new Error(`No text extraction for .${ext}`);
  return { chunks, hasText: chunks.length > 0 };
}

/** Text of an uploaded SOP as { chunks: [{ heading, text }], hasText }. Throws when the file is not a readable document, or is beyond EXTRACT_LIMITS (ExtractError). */
export function extractChunks(filePath, ext) {
  return withTimeout(extract(filePath, ext), EXTRACT_LIMITS.millis);
}
