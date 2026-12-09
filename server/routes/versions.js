import { Router } from 'express';
import { loadAccess } from '../middleware/content.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { archiveVersion, createDraft, deleteVersion, publishVersion, PublishError, revertVersion, submitVersion, versionDetail } from '../services/publishing.js';
import { contentAccess } from '../services/permissions.js';
import { DraftRequiredError, lockDraftVersion } from '../services/versionLock.js';
import { cleanName } from '../validate.js';

const bad = (res, error) => res.status(400).json({ error });

export function versionsRouter({ db, config, video }) {
  const router = Router();
  router.use(requireAuth, requireRole('admin', 'team_lead'));

  // The version must belong to the lesson in the address, and be one this person may manage.
  const loadVersion = async (req, res, next) => {
    const access = await contentAccess(db, req.auth.user, 'version', req.params.versionId);
    if (!access || String(access.lessonId) !== String(req.params.id)) return res.status(404).json({ error: 'Not found.' });
    req.access = access;
    return next();
  };
  const respond = async (res, versionId, status = 200) => res.status(status).json({ version: await versionDetail(db, versionId) });
  const refuse = (err, res, next) => {
    if (err instanceof PublishError) return res.status(err.status).json({ error: err.publicMessage, ...(err.problems ? { problems: err.problems } : {}) });
    if (err instanceof DraftRequiredError) return res.status(err.status).json({ error: err.publicMessage });
    return next(err);
  };

  router.post('/:id/versions', loadAccess('lesson'), async (req, res, next) => {
    try { return await respond(res, await createDraft(db, req.access.lessonId, req.auth.user.id), 201); } catch (err) { return refuse(err, res, next); }
  });

  router.get('/:id/versions/:versionId', loadVersion, (req, res) => respond(res, req.access.versionId));

  router.patch('/:id/versions/:versionId', loadVersion, async (req, res, next) => {
    const values = {};
    if (req.body?.title !== undefined) {
      const title = cleanName(req.body.title);
      if (!title || title.length > 200) return bad(res, 'Enter a title of up to 200 characters.');
      values.title = title;
    }
    if (req.body?.summary !== undefined) {
      if (typeof req.body.summary !== 'string' || req.body.summary.length > 2000) return bad(res, 'The summary can have up to 2000 characters.');
      values.summary = req.body.summary.trim();
    }
    const columns = Object.keys(values);
    if (!columns.length) return bad(res, 'Nothing to change.');
    try {
      await db.transaction(async (tx) => {
        await lockDraftVersion(tx, req.access.versionId);   // 409 unless still a draft
        await tx.query(`UPDATE lesson_versions SET ${columns.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, [...columns.map((c) => values[c]), req.access.versionId]);
      });
      return await respond(res, req.access.versionId);
    } catch (err) { return refuse(err, res, next); }
  });

  router.post('/:id/versions/:versionId/revert', loadVersion, async (req, res, next) => {
    const given = req.body?.comment ?? '';
    if (typeof given !== 'string' || given.trim().length > 1000) return bad(res, 'The comment can have up to 1000 characters.');
    try {
      await revertVersion(db, req.access, req.auth.user.id, given.trim());
      return await respond(res, req.access.versionId);
    } catch (err) { return refuse(err, res, next); }
  });

  for (const [path, action] of [['submit', submitVersion], ['publish', publishVersion], ['archive', archiveVersion]]) {
    router.post(`/:id/versions/:versionId/${path}`, loadVersion, async (req, res, next) => {
      try { await action(db, req.access, req.auth.user.id); return await respond(res, req.access.versionId); } catch (err) { return refuse(err, res, next); }
    });
  }

  router.delete('/:id/versions/:versionId', loadVersion, async (req, res, next) => {
    if (req.body?.confirm !== true) return bad(res, 'Confirm the deletion to continue.');
    try {
      await deleteVersion(db, req.access, req.auth.user.id, { video, uploadDir: config.uploadDir });
      return res.status(204).end();
    } catch (err) { return refuse(err, res, next); }
  });

  return router;
}
