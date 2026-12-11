import { unlink } from 'node:fs/promises';
import multer from 'multer';
import { Router } from 'express';
import { enqueue } from '../jobs.js';
import { loadAccess } from '../middleware/content.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { audit } from '../services/audit.js';
import { ALLOWED, DocumentError, inspectFile, LIMITS, MB, safeOriginalName } from '../services/documents.js';
import { materialJson, sendMaterial } from '../services/materialFiles.js';
import { rateLimit } from '../services/rateLimit.js';
import { deleteStoredFile, saveUploadedFile, uploadTmpDir } from '../storage.js';
import { lockDraftVersion } from '../services/versionLock.js';
import { toId } from '../validate.js';

const TYPES = Object.keys(ALLOWED);
const DESCRIPTION_MAX = 2000;
const bad = (res, error) => res.status(400).json({ error });
const needsDraft = (res) => res.status(409).json({ error: 'Only a draft can be changed. Start a new draft first.' });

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

  /** Where an upload goes. `lock` runs first in the transaction and also serialises the position count. */
  const versionOwner = (req) => ({
    column: 'lesson_version_id', id: req.access.versionId, types: TYPES, audit: { versionId: req.access.versionId },
    lock: (tx) => lockDraftVersion(tx, req.access.versionId),
  });

  const storeUpload = (ownerOf) => async (req, res) => {
    const owner = ownerOf(req);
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
          await owner.lock(tx);
          if (type === 'sop' && owner.column === 'lesson_version_id') {
            // Read after the version lock, so a change of kind that held it is seen.
            const [lesson] = await tx.query('SELECT l.kind FROM lessons l JOIN lesson_versions v ON v.lesson_id = l.id WHERE v.id = ?', [owner.id]);
            if (lesson.kind !== 'sop') throw new DocumentError(409, 'SOP documents go in an SOP lesson.');
            const [{ docs }] = await tx.query("SELECT COUNT(*) AS docs FROM materials WHERE lesson_version_id = ? AND type = 'sop'", [owner.id]);
            if (Number(docs) > 0) throw new DocumentError(409, 'This lesson already has a document. Delete it first.');
          }
          const [{ next }] = await tx.query(`SELECT COALESCE(MAX(position), 0) + 1 AS next FROM materials WHERE ${owner.column} = ? AND type = ?`, [owner.id, type]);
          const result = await tx.query(
            `INSERT INTO materials (${owner.column}, type, stored_name, original_name, mime, size, caption, position, status, pii_confirmed_at, uploaded_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [owner.id, type, storedName, originalName, mime, req.file.size, caption, next, type === 'sop' ? 'processing' : 'ready',
              type === 'screenshot' ? new Date() : null, req.auth.user.id]);
          if (type === 'sop') await enqueue(tx, 'extract_document', { materialId: result.insertId });
          await audit(tx, req.auth.user.id, 'material.upload', 'material', result.insertId, { ...owner.audit, type, size: req.file.size });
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
  };

  // The version is checked, and only a draft accepted, BEFORE multer runs: a refused request never writes a byte.
  router.post('/for-version/:versionId', loadAccess('version', 'versionId'), (req, res, next) => (
    req.access.versionStatus === 'draft' ? next() : needsDraft(res)
  ), uploadLimit, receiveFile, storeUpload(versionOwner));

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

  router.get('/:id/download', loadAccess('material'), async (req, res) =>
    sendMaterial(res, config.uploadDir, await readMaterial(db, req.access.materialId)));

  router.patch('/:id', loadAccess('material'), async (req, res) => {
    if (req.access.versionId && req.access.versionStatus !== 'draft') return needsDraft(res);
    if (req.body?.caption === undefined) return bad(res, 'Nothing to change.');
    const caption = typeof req.body.caption === 'string' ? req.body.caption.replace(/\s+/g, ' ').trim() : null;
    const row = await readMaterial(db, req.access.materialId);
    if (caption === null || caption.length > 300 || (row.type === 'screenshot' && !caption)) return bad(res, 'Enter a caption of up to 300 characters.');
    await db.transaction(async (tx) => {
      if (req.access.versionId) await lockDraftVersion(tx, req.access.versionId);
      await tx.query('UPDATE materials SET caption = ? WHERE id = ?', [caption, row.id]);
      await audit(tx, req.auth.user.id, 'material.update', 'material', row.id, { field: 'caption' });
    });
    return res.json({ material: materialJson(await readMaterial(db, row.id)) });
  });

  // A screenshot's description for the coach (C1, FR-AI-01): written by a lead, never by the AI from the image. Like a
  // transcript correction it may change on a version in review or published, without a new draft; not when archived.
  // Lock order as in publishing: the lesson row, then the version rows (state checked under the lock), then materials.
  // A correction on the published version also reaches newer drafts and versions in review that copied the old text
  // (same file, same text, compared exactly), so publishing one of them does not bring the old text back. A draft's
  // own edit is kept.
  router.put('/:id/description', loadAccess('material'), async (req, res) => {
    const raw = req.body?.description;
    if (typeof raw !== 'string') return bad(res, 'Enter a description.');
    const description = raw.replace(/\r\n?/g, '\n').trim();
    if (description.length > DESCRIPTION_MAX) return bad(res, `The description can have up to ${DESCRIPTION_MAX.toLocaleString('en-US')} characters.`);
    const row = await readMaterial(db, req.access.materialId);
    if (row.type !== 'screenshot' || !row.lesson_version_id) return bad(res, 'Only a screenshot has a description.');
    const changed = await db.transaction(async (tx) => {
      await tx.query('SELECT id FROM lessons WHERE id = ? FOR UPDATE', [req.access.lessonId]);
      const [version] = await tx.query('SELECT status, version_no FROM lesson_versions WHERE id = ? FOR UPDATE', [row.lesson_version_id]);
      if (!version || version.status === 'archived') return false;
      // Every version row before any material row, as a draft edit locks them (lesson, version, then its materials).
      const newer = version.status === 'published'
        ? (await tx.query(
          "SELECT id FROM lesson_versions WHERE lesson_id = ? AND version_no > ? AND status IN ('draft', 'in_review') ORDER BY id FOR UPDATE",
          [req.access.lessonId, version.version_no])).map((v) => v.id)
        : [];
      const [current] = await tx.query('SELECT description FROM materials WHERE id = ? FOR UPDATE', [row.id]);
      if (!current) return false;
      await tx.query('UPDATE materials SET description = ? WHERE id = ?', [description, row.id]);
      let alsoChanged = [];
      if (newer.length && current.description !== description) {
        const copies = await tx.query(
          `SELECT id, description FROM materials WHERE lesson_version_id IN (${newer.map(() => '?').join(',')})
             AND type = 'screenshot' AND stored_name = ? ORDER BY id FOR UPDATE`, [...newer, row.stored_name]);
        alsoChanged = copies.filter((c) => c.description === current.description).map((c) => c.id);
        if (alsoChanged.length) await tx.query(`UPDATE materials SET description = ? WHERE id IN (${alsoChanged.map(() => '?').join(',')})`, [description, ...alsoChanged]);
      }
      await audit(tx, req.auth.user.id, 'material.update', 'material', row.id, {
        field: 'description', versionId: row.lesson_version_id, ...(alsoChanged.length ? { alsoChanged } : {}),
      });
      return true;
    });
    if (!changed) return res.status(409).json({ error: 'An archived version cannot change.' });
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
    if (req.access.versionId && req.access.versionStatus !== 'draft') return needsDraft(res);
    const row = await readMaterial(db, req.access.materialId);
    await db.transaction(async (tx) => {
      if (req.access.versionId) await lockDraftVersion(tx, req.access.versionId);
      await tx.query('DELETE FROM materials WHERE id = ?', [row.id]);
      await audit(tx, req.auth.user.id, 'material.delete', 'material', row.id, { versionId: row.lesson_version_id, courseId: row.course_id, type: row.type });
    });
    // Delete the file only when no version refers to it any more.
    const [{ others }] = await db.query('SELECT COUNT(*) AS others FROM materials WHERE stored_name = ?', [row.stored_name]);
    if (Number(others) === 0) await deleteStoredFile(config.uploadDir, row.stored_name);
    return res.status(204).end();
  });

  return router;
}
