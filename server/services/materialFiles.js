import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { pipeline } from 'node:stream';
import { resolveStoredPath } from '../storage.js';

export const materialJson = (row) => ({
  id: row.id, versionId: row.lesson_version_id ?? null, courseId: row.course_id ?? null, type: row.type, originalName: row.original_name,
  mime: row.mime, size: row.size, caption: row.caption, description: row.description ?? '', position: row.position, status: row.status, extractError: row.extract_error ?? null,
});

/**
 * The one way a stored file leaves the server. Call only after the permission check.
 * `reader`: for the on-screen SOP reader, shown inline with no file name, so the browser offers nothing to save.
 */
export async function sendMaterial(res, uploadDir, row, { reader = false } = {}) {
  let filePath;
  let size;
  try {
    filePath = resolveStoredPath(uploadDir, row.stored_name);
    size = (await stat(filePath)).size;
  } catch {
    return res.status(404).json({ error: 'The file is missing.' });
  }
  const inline = row.type === 'screenshot';
  res.set({
    'Content-Type': row.mime,                                   // from our allowlist, never from the upload
    'Content-Length': String(size),
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cache-Control': 'private, no-store',
    'Content-Disposition': reader ? 'inline' : `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(row.original_name)}`,
  });
  // pipeline destroys the file stream when the client goes away, so no descriptor is left open.
  return pipeline(createReadStream(filePath), res, (err) => {
    if (err && err.code !== 'ERR_STREAM_PREMATURE_CLOSE') console.error('[materials] download stream failed:', err.code ?? err.name);
  });
}
