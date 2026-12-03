import { Router } from 'express';
import { loadAccess } from '../middleware/content.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { audit } from '../services/audit.js';

export const lessonJson = (lesson, versions) => ({
  id: lesson.id, courseId: lesson.course_id, position: lesson.position, isRequired: Boolean(lesson.is_required),
  publishedVersionId: lesson.published_version_id ?? null,
  versions: versions.map((v) => ({ id: v.id, versionNo: v.version_no, title: v.title, status: v.status, publishedAt: v.published_at ?? null })),
});

/** Lessons of one course in order, each with its versions (newest first). */
export async function lessonsOfCourse(db, courseId, onlyLessonId = null) {
  const lessons = await db.query(
    `SELECT id, course_id, position, is_required, published_version_id FROM lessons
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
    if (typeof req.body?.isRequired !== 'boolean') return res.status(400).json({ error: 'isRequired must be true or false.' });
    await db.transaction(async (tx) => {
      await tx.query('UPDATE lessons SET is_required = ? WHERE id = ?', [req.body.isRequired ? 1 : 0, req.access.lessonId]);
      await audit(tx, req.auth.user.id, 'lesson.update', 'lesson', req.access.lessonId, { isRequired: req.body.isRequired });
    });
    const [lesson] = await lessonsOfCourse(db, req.access.courseId, req.access.lessonId);
    res.json({ lesson });
  });

  return router;
}
