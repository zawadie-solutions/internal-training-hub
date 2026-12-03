import { open, readFile } from 'node:fs/promises';
import { fileTypeFromFile } from 'file-type';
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
  sop: { pdf: 'application/pdf', docx: DOCX, txt: 'text/plain', md: 'text/markdown' },
  screenshot: { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' },
};
const DETECTED = { pdf: 'application/pdf', docx: DOCX, png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };
const WORDS = { sop: 'PDF, DOCX, TXT or MD', screenshot: 'PNG, JPEG or WebP' };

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

/** Splits text at paragraph boundaries into pieces of at most CHUNK_MAX characters. */
function splitText(text) {
  const pieces = [];
  let current = '';
  const flush = () => { if (current.trim()) pieces.push(current.trim()); current = ''; };
  for (const paragraph of text.replace(/\r\n?/g, '\n').split(/\n{2,}/)) {
    const p = paragraph.trim();
    if (!p) continue;
    if (p.length > CHUNK_MAX) {
      flush();
      for (let rest = p; rest.length; ) {
        let cut = rest.length <= CHUNK_MAX ? rest.length : rest.lastIndexOf(' ', CHUNK_MAX);
        if (cut <= 0) cut = Math.min(CHUNK_MAX, rest.length);
        pieces.push(rest.slice(0, cut).trim());
        rest = rest.slice(cut).trim();
      }
    } else if (current && current.length + p.length + 2 > CHUNK_MAX) { flush(); current = p; }
    else current = current ? `${current}\n\n${p}` : p;
  }
  flush();
  return pieces;
}

function splitMarkdown(text) {
  const chunks = [];
  let heading = '';
  let body = [];
  const flush = () => {
    const joined = body.join('\n').trim();
    if (joined) for (const piece of splitText(joined)) chunks.push({ heading, text: piece });
    body = [];
  };
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    const match = /^#{1,6}\s+(.*\S)\s*$/.exec(line);
    if (match) { flush(); heading = match[1].slice(0, 200); } else body.push(line);
  }
  flush();
  return chunks;
}

/** Text of an uploaded SOP as { chunks: [{ heading, text }], hasText }. Throws when the file is not a readable document. */
export async function extractChunks(filePath, ext) {
  let chunks;
  if (ext === 'txt') chunks = splitText(await readFile(filePath, 'utf8')).map((text) => ({ heading: '', text }));
  else if (ext === 'md') chunks = splitMarkdown(await readFile(filePath, 'utf8'));
  else if (ext === 'docx') chunks = splitText((await mammoth.extractRawText({ path: filePath })).value).map((text) => ({ heading: '', text }));
  else if (ext === 'pdf') {
    const parser = new PDFParse({ data: await readFile(filePath) });
    try {
      const result = await parser.getText();
      chunks = result.pages.flatMap((page) => splitText(page.text ?? '').map((text) => ({ heading: `Page ${page.num}`, text })));
    } finally { await parser.destroy(); }
  } else throw new Error(`No text extraction for .${ext}`);
  return { chunks, hasText: chunks.length > 0 };
}
