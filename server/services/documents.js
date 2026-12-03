import { open } from 'node:fs/promises';
import { fileTypeFromFile } from 'file-type';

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
