import { createReadStream } from 'node:fs';
import { stat, unlink } from 'node:fs/promises';
import { pipeline } from 'node:stream';
import multer from 'multer';
import { Router } from 'express';
import { enqueue } from '../jobs.js';
import { loadAccess } from '../middleware/content.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { audit } from '../services/audit.js';
import { ALLOWED, DocumentError, inspectFile, LIMITS, MB, safeOriginalName } from '../services/documents.js';
import { rateLimit } from '../services/rateLimit.js';
import { deleteStoredFile, resolveStoredPath, saveUploadedFile, uploadTmpDir } from '../storage.js';
import { lockDraftVersion } from '../services/versionLock.js';
import { toId } from '../validate.js';

const TYPES = Object.keys(ALLOWED);
const bad = (res, error) => res.status(400).json({ error });
const needsDraft = (res) => res.status(409).json({ error: 'Only a draft can be changed. Start a new draft first.' });

export const materialJson = (row) => ({
  id: row.id, versionId: row.lesson_version_id, type: row.type, originalName: row.original_name, mime: row.mime, size: row.size,
  caption: row.caption, position: row.position, status: row.status, extractError: row.extract_error ?? null,
});

const readMaterial = async (db, id) => (await db.query('SELECT * FROM materials WHERE id = ?', [id]))[0];

export function materialsRouter({ db, config }) {
  const router = Router();
  router.use(requireAuth, requireRole('admin', 'team_lead'));

  const receive = multer({
    limits: { fileSize: LIMITS.sop, files: 1, fields: 10 },
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => uploadTmpDir(config.uploadDir).then((dir) => cb(null, dir), cb),
    }),
  }).single('file');
  const receiveFile = (req, res, next) => receive(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: `That file is too big. SOPs can be up to ${LIMITS.sop / MB} MB and screenshots up to ${LIMITS.screenshot / MB} MB.` });
    return res.status(400).json({ error: 'The upload could not be read.' });
  });
  const uploadLimit = rateLimit(db, { name: 'upload', limit: 60, windowSeconds: 3600, by: (req) => req.auth.user.id });

  // The version is checked, and only a draft accepted, BEFORE multer runs: a refused request never writes a byte.
  router.post('/for-version/:versionId', loadAccess('version', 'versionId'), (req, res, next) => (
    req.access.versionStatus === 'draft' ? next() : needsDraft(res)
  ), uploadLimit, receiveFile, async (req, res) => {
    const tmpPath = req.file?.path;
    const discard = () => (tmpPath ? unlink(tmpPath).catch(() => {}) : undefined);
    try {
      const type = req.body?.type;
      if (!TYPES.includes(type)) return bad(res, 'Choose SOP or screenshot.');
      if (!req.file) return bad(res, 'Choose a file.');
      if (req.file.size > LIMITS[type]) return res.status(413).json({ error: `That file is too big. ${type === 'sop' ? 'SOPs' : 'Screenshots'} can be up to ${LIMITS[type] / MB} MB.` });
      const caption = String(req.body?.caption ?? '').replace(/\s+/g, ' ').trim();
      if (caption.length > 300) return bad(res, 'The caption can have up to 300 characters.');
      if (type === 'screenshot') {
        if (!caption) return bad(res, 'Add a caption that says what the screenshot shows.');
        if (req.body?.piiConfirmed !== 'true') return bad(res, 'Confirm that customer and personal data is hidden in the screenshot.');
      }
      const { ext, mime } = await inspectFile(tmpPath, req.file.originalname, type);
      const originalName = safeOriginalName(req.file.originalname);

      const storedName = await saveUploadedFile(config.uploadDir, tmpPath, ext);
      let materialId;
      try {
        materialId = await db.transaction(async (tx) => {
          await lockDraftVersion(tx, req.access.versionId);   // also serialises the position count below
          const [{ next }] = await tx.query('SELECT COALESCE(MAX(position), 0) + 1 AS next FROM materials WHERE lesson_version_id = ? AND type = ?', [req.access.versionId, type]);
          const result = await tx.query(
            `INSERT INTO materials (lesson_version_id, type, stored_name, original_name, mime, size, caption, position, status, pii_confirmed_at, uploaded_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [req.access.versionId, type, storedName, originalName, mime, req.file.size, caption, next, type === 'sop' ? 'processing' : 'ready',
              type === 'screenshot' ? new Date() : null, req.auth.user.id]);
          if (type === 'sop') await enqueue(tx, 'extract_document', { materialId: result.insertId });
          await audit(tx, req.auth.user.id, 'material.upload', 'material', result.insertId, { versionId: req.access.versionId, type, size: req.file.size });
          return result.insertId;
        });
      } catch (err) {
        await deleteStoredFile(config.uploadDir, storedName);
        throw err;
      }
      // After the commit: a failure here must never delete the committed row's file.
      return res.status(201).json({ material: materialJson(await readMaterial(db, materialId)) });
    } catch (err) {
      if (err instanceof DocumentError) return res.status(err.status).json({ error: err.publicMessage });
      throw err;
    } finally {
      await discard();                  // after a successful save the temp file is already moved; this is then a no-op
    }
  });

  router.put('/order/:versionId', loadAccess('version', 'versionId'), async (req, res) => {
    if (req.access.versionStatus !== 'draft') return needsDraft(res);
    const { type } = req.body ?? {};
    if (!TYPES.includes(type)) return bad(res, 'Choose SOP or screenshot.');
    const wanted = Array.isArray(req.body?.materialIds) ? req.body.materialIds.map(toId) : null;
    let listed = true;
    await db.transaction(async (tx) => {
      await lockDraftVersion(tx, req.access.versionId);
      // Read after the lock: an upload that committed while this request waited is part of the list, so no position is duplicated.
      const current = (await tx.query('SELECT id FROM materials WHERE lesson_version_id = ? AND type = ?', [req.access.versionId, type])).map((r) => r.id);
      if (!wanted || wanted.length !== current.length || new Set(wanted).size !== wanted.length || !wanted.every((id) => current.includes(id))) { listed = false; return; }
      for (const [i, id] of wanted.entries()) await tx.query('UPDATE materials SET position = ? WHERE id = ?', [i + 1, id]);
      await audit(tx, req.auth.user.id, 'material.update', 'version', req.access.versionId, { reordered: type });
    });
    if (!listed) return bad(res, 'List every file of that type exactly once.');
    const rows = await db.query('SELECT * FROM materials WHERE lesson_version_id = ? AND type = ? ORDER BY position', [req.access.versionId, type]);
    return res.json({ materials: rows.map(materialJson) });
  });

  router.get('/:id/download', loadAccess('material'), async (req, res) => {
    const row = await readMaterial(db, req.access.materialId);
    let filePath;
    let size;
    try {
      filePath = resolveStoredPath(config.uploadDir, row.stored_name);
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
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(row.original_name)}`,
    });
    // pipeline destroys the file stream when the client goes away, so no descriptor is left open.
    return pipeline(createReadStream(filePath), res, (err) => {
      if (err && err.code !== 'ERR_STREAM_PREMATURE_CLOSE') console.error('[materials] download stream failed:', err.code ?? err.name);
    });
  });

  router.patch('/:id', loadAccess('material'), async (req, res) => {
    if (req.access.versionStatus !== 'draft') return needsDraft(res);
    if (req.body?.caption === undefined) return bad(res, 'Nothing to change.');
    const caption = typeof req.body.caption === 'string' ? req.body.caption.replace(/\s+/g, ' ').trim() : null;
    const row = await readMaterial(db, req.access.materialId);
    if (caption === null || caption.length > 300 || (row.type === 'screenshot' && !caption)) return bad(res, 'Enter a caption of up to 300 characters.');
    await db.transaction(async (tx) => {
      await lockDraftVersion(tx, req.access.versionId);
      await tx.query('UPDATE materials SET caption = ? WHERE id = ?', [caption, row.id]);
      await audit(tx, req.auth.user.id, 'material.update', 'material', row.id, { field: 'caption' });
    });
    return res.json({ material: materialJson(await readMaterial(db, row.id)) });
  });

  // Extraction status is not content editing, so any version state is allowed. The UPDATE is the check: only one of two
  // simultaneous retries changes the row, and only that one queues the job.
  router.post('/:id/retry', loadAccess('material'), async (req, res) => {
    const id = req.access.materialId;
    const changed = await db.transaction(async (tx) => {
      const result = await tx.query("UPDATE materials SET status = 'processing', extract_error = NULL WHERE id = ? AND type = 'sop' AND status IN ('failed', 'no_text')", [id]);
      if (result.affectedRows !== 1) return false;
      await enqueue(tx, 'extract_document', { materialId: id });
      return true;
    });
    if (!changed) return res.status(409).json({ error: 'Only an SOP whose text extraction failed can be tried again.' });
    return res.json({ material: materialJson(await readMaterial(db, id)) });
  });

  router.delete('/:id', loadAccess('material'), async (req, res) => {
    if (req.access.versionStatus !== 'draft') return needsDraft(res);
    const row = await readMaterial(db, req.access.materialId);
    await db.transaction(async (tx) => {
      await lockDraftVersion(tx, req.access.versionId);
      await tx.query('DELETE FROM materials WHERE id = ?', [row.id]);
      await audit(tx, req.auth.user.id, 'material.delete', 'material', row.id, { versionId: row.lesson_version_id, type: row.type });
    });
    // Delete the file only when no version refers to it any more.
    const [{ others }] = await db.query('SELECT COUNT(*) AS others FROM materials WHERE stored_name = ?', [row.stored_name]);
    if (Number(others) === 0) await deleteStoredFile(config.uploadDir, row.stored_name);
    return res.status(204).end();
  });

  return router;
}
