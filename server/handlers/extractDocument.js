import { MAX_RETRIES } from '../jobs.js';
import { extractChunks } from '../services/documents.js';
import { resolveStoredPath } from '../storage.js';

const NO_TEXT = 'No text was found. This may be a scanned document. Upload a version with selectable text, or accept it without searchable text.';

export function extractDocumentHandler({ uploadDir }) {
  return async (payload, { db, attempt = 1 }) => {
    const [row] = await db.query('SELECT id, type, stored_name FROM materials WHERE id = ?', [payload.materialId]);
    if (!row || row.type !== 'sop') return;                                   // deleted since it was queued, or nothing to extract
    const fail = async (message) => { await db.query("UPDATE materials SET status = 'failed', extract_error = ? WHERE id = ?", [message, row.id]); };

    let filePath;
    try {
      filePath = resolveStoredPath(uploadDir, row.stored_name);
    } catch {
      return fail('The stored file name is not valid.');
    }

    let result;
    try {
      result = await extractChunks(filePath, row.stored_name.split('.').pop());
    } catch (err) {
      if (err.code === 'ENOENT') return fail('The file is missing from the server. Upload it again.');
      // Anything else means the file is not a readable document: trying again would give the same answer.
      return fail('The server could not read text from this file. It may be damaged or protected. Upload it again or use another format.');
    }

    try {
      await db.transaction(async (tx) => {
        await tx.query('DELETE FROM material_chunks WHERE material_id = ?', [row.id]);
        for (const [i, c] of result.chunks.entries()) {
          await tx.query('INSERT INTO material_chunks (material_id, position, heading_or_page, text) VALUES (?, ?, ?, ?)', [row.id, i + 1, c.heading.slice(0, 200), c.text]);
        }
        await tx.query('UPDATE materials SET status = ?, extract_error = ? WHERE id = ?', [result.hasText ? 'ready' : 'no_text', result.hasText ? null : NO_TEXT, row.id]);
      });
    } catch (err) {
      if (attempt > MAX_RETRIES) await fail('The text could not be saved. Try again.');   // transient database trouble: the worker retries first
      throw err;
    }
  };
}
