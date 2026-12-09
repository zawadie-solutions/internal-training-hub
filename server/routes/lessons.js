import { Router } from 'express';
import { loadAccess } from '../middleware/content.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { audit } from '../services/audit.js';

const KINDS = ['video', 'sop'];
class KindLockedError extends Error {
  constructor() { super('The type can only be changed while the lesson is a single draft with no video or document.'); }
}

export const lessonJson = (lesson, versions) => ({
  id: lesson.id, courseId: lesson.course_id, kind: lesson.kind, position: lesson.position, isRequired: Boolean(lesson.is_required),
  publishedVersionId: lesson.published_version_id ?? null,
  versions: versions.map((v) => ({ id: v.id, versionNo: v.version_no, title: v.title, status: v.status, publishedAt: v.published_at ?? null })),
});

/** Lessons of one course in order, each with its versions (newest first). */
export async function lessonsOfCourse(db, courseId, onlyLessonId = null) {
  const lessons = await db.query(
    `SELECT id, course_id, kind, position, is_required, published_version_id FROM lessons
     WHERE course_id = ? ${onlyLessonId ? 'AND id = ?' : ''} ORDER BY position, id`,
    onlyLessonId ? [courseId, onlyLessonId] : [courseId]);
  if (!lessons.length) return [];
  const versions = await db.query(
    `SELECT id, lesson_id, version_no, title, status, published_at FROM lesson_versions
     WHERE lesson_id IN (${lessons.map(() => '?').join(',')}) ORDER BY version_no DESC`, lessons.map((l) => l.id));
  return lessons.map((l) => lessonJson(l, versions.filter((v) => v.lesson_id === l.id)));
}

export function lessonsRouter({ db }) {
  const router = Router();
  router.use(requireAuth, requireRole('admin', 'team_lead'));

  router.get('/:id', loadAccess('lesson'), async (req, res) => {
    const [lesson] = await lessonsOfCourse(db, req.access.courseId, req.access.lessonId);
    res.json({ lesson });
  });

  router.patch('/:id', loadAccess('lesson'), async (req, res) => {
    const { isRequired, kind } = req.body ?? {};
    if (isRequired === undefined && kind === undefined) return res.status(400).json({ error: 'Send isRequired or kind.' });
    if (isRequired !== undefined && typeof isRequired !== 'boolean') return res.status(400).json({ error: 'isRequired must be true or false.' });
    if (kind !== undefined && !KINDS.includes(kind)) return res.status(400).json({ error: 'Choose a video lesson or an SOP lesson.' });
    try {
      await db.transaction(async (tx) => {
        // Lock order: the lesson row, then its version rows. An upload holds a version row and reads the kind after it.
        await tx.query('SELECT id FROM lessons WHERE id = ? FOR UPDATE', [req.access.lessonId]);
        if (kind !== undefined) {
          const versions = await tx.query('SELECT id, status FROM lesson_versions WHERE lesson_id = ? FOR UPDATE', [req.access.lessonId]);
          const [{ media }] = await tx.query(
            `SELECT (SELECT COUNT(*) FROM videos WHERE lesson_version_id IN (SELECT id FROM lesson_versions WHERE lesson_id = ?))
                  + (SELECT COUNT(*) FROM materials WHERE type = 'sop' AND lesson_version_id IN (SELECT id FROM lesson_versions WHERE lesson_id = ?)) AS media`,
            [req.access.lessonId, req.access.lessonId]);
          if (versions.length !== 1 || versions[0].status !== 'draft' || Number(media) > 0) throw new KindLockedError();
          await tx.query('UPDATE lessons SET kind = ? WHERE id = ?', [kind, req.access.lessonId]);
        }
        if (isRequired !== undefined) await tx.query('UPDATE lessons SET is_required = ? WHERE id = ?', [isRequired ? 1 : 0, req.access.lessonId]);
        await audit(tx, req.auth.user.id, 'lesson.update', 'lesson', req.access.lessonId, { ...(isRequired === undefined ? {} : { isRequired }), ...(kind === undefined ? {} : { kind }) });
      });
    } catch (err) {
      if (err instanceof KindLockedError) return res.status(409).json({ error: err.message });
      throw err;
    }
    const [lesson] = await lessonsOfCourse(db, req.access.courseId, req.access.lessonId);
    res.json({ lesson });
  });

  return router;
}
