import { Router } from 'express';
import { loadAccess } from '../middleware/content.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { audit } from '../services/audit.js';
import { materialJson } from '../services/materialFiles.js';
import { leadsTeam, manageableTeamIds } from '../services/permissions.js';
import { cleanName, toId } from '../validate.js';
import { lessonsOfCourse } from './lessons.js';

const STATUSES = ['active', 'archived'];
const bad = (res, error) => res.status(400).json({ error });
const marks = (items) => items.map(() => '?').join(',');

const courseJson = (row) => ({
  id: row.id, teamId: row.team_id, teamName: row.team_name, title: row.title, description: row.description,
  status: row.status, lessonCount: Number(row.lesson_count),
});

async function readCourse(db, id) {
  const [row] = await db.query(
    `SELECT c.id, c.team_id, t.name AS team_name, c.title, c.description, c.status,
            (SELECT COUNT(*) FROM lessons l WHERE l.course_id = c.id) AS lesson_count
     FROM courses c JOIN teams t ON t.id = c.team_id WHERE c.id = ?`, [id]);
  return courseJson(row);
}

function readFields(body, { partial }) {
  const values = {};
  if (!partial || body.title !== undefined) {
    const title = cleanName(body.title);
    if (!title || title.length > 200) return { error: 'Enter a course title of up to 200 characters.' };
    values.title = title;
  }
  if (body.description !== undefined) {
    if (typeof body.description !== 'string' || body.description.length > 1000) return { error: 'The description can have up to 1000 characters.' };
    values.description = body.description.trim();
  }
  if (body.status !== undefined) {
    if (!STATUSES.includes(body.status)) return { error: 'Status must be active or archived.' };
    values.status = body.status;
  }
  return { values };
}

export function coursesRouter({ db }) {
  const router = Router();
  router.use(requireAuth, requireRole('admin', 'team_lead'));

  router.get('/', async (req, res) => {
    const teamIds = await manageableTeamIds(db, req.auth.user);
    if (!teamIds.length) return res.json({ courses: [] });
    const rows = await db.query(
      `SELECT c.id, c.team_id, t.name AS team_name, c.title, c.description, c.status,
              (SELECT COUNT(*) FROM lessons l WHERE l.course_id = c.id) AS lesson_count
       FROM courses c JOIN teams t ON t.id = c.team_id WHERE c.team_id IN (${marks(teamIds)}) ORDER BY t.name, c.title`, teamIds);
    return res.json({ courses: rows.map(courseJson) });
  });

  router.post('/', async (req, res) => {
    const { user } = req.auth;
    const teamId = toId(req.body?.teamId);
    const { values, error } = readFields(req.body ?? {}, { partial: false });
    if (error) return bad(res, error);
    if (!teamId) return bad(res, 'Choose a team.');
    const [team] = await db.query('SELECT id FROM teams WHERE id = ?', [teamId]);
    if (!team) return bad(res, 'That team does not exist.');
    if (user.role !== 'admin' && !(await leadsTeam(db, user.id, teamId))) {
      return res.status(403).json({ error: 'You can only create courses for teams you lead.' });
    }
    const id = await db.transaction(async (tx) => {
      const result = await tx.query('INSERT INTO courses (team_id, title, description, created_by) VALUES (?, ?, ?, ?)',
        [teamId, values.title, values.description ?? '', user.id]);
      await audit(tx, user.id, 'course.create', 'course', result.insertId, { teamId, title: values.title });
      return result.insertId;
    });
    return res.status(201).json({ course: await readCourse(db, id) });
  });

  router.get('/:id', loadAccess('course'), async (req, res) => {
    const materials = await db.query('SELECT * FROM materials WHERE course_id = ? ORDER BY position, id', [req.access.courseId]);
    res.json({ course: await readCourse(db, req.access.courseId), lessons: await lessonsOfCourse(db, req.access.courseId), materials: materials.map(materialJson) });
  });

  router.patch('/:id', loadAccess('course'), async (req, res) => {
    const { values, error } = readFields(req.body ?? {}, { partial: true });
    if (error) return bad(res, error);
    const columns = Object.keys(values);
    if (!columns.length) return bad(res, 'Nothing to change.');
    await db.transaction(async (tx) => {
      await tx.query(`UPDATE courses SET ${columns.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, [...columns.map((c) => values[c]), req.access.courseId]);
      await audit(tx, req.auth.user.id, 'course.update', 'course', req.access.courseId, { fields: columns });
    });
    return res.json({ course: await readCourse(db, req.access.courseId) });
  });

  router.post('/:id/lessons', loadAccess('course'), async (req, res) => {
    const title = cleanName(req.body?.title);
    if (!title || title.length > 200) return bad(res, 'Enter a lesson title of up to 200 characters.');
    const kind = req.body?.kind ?? 'video';
    if (!['video', 'sop'].includes(kind)) return bad(res, 'Choose a video lesson or an SOP lesson.');
    const lessonId = await db.transaction(async (tx) => {
      // Lock the course row first: with no lessons yet there is no row to lock in `lessons`, so concurrent adds would collide.
      await tx.query('SELECT id FROM courses WHERE id = ? FOR UPDATE', [req.access.courseId]);
      const [{ next }] = await tx.query('SELECT COALESCE(MAX(position), 0) + 1 AS next FROM lessons WHERE course_id = ?', [req.access.courseId]);
      const lesson = await tx.query('INSERT INTO lessons (course_id, kind, position) VALUES (?, ?, ?)', [req.access.courseId, kind, next]);
      await tx.query("INSERT INTO lesson_versions (lesson_id, version_no, title, created_by) VALUES (?, 1, ?, ?)", [lesson.insertId, title, req.auth.user.id]);
      await audit(tx, req.auth.user.id, 'lesson.create', 'lesson', lesson.insertId, { courseId: req.access.courseId, kind });
      return lesson.insertId;
    });
    const [lesson] = (await lessonsOfCourse(db, req.access.courseId)).filter((l) => l.id === lessonId);
    return res.status(201).json({ lesson });
  });

  router.put('/:id/lessons/order', loadAccess('course'), async (req, res) => {
    const ids = req.body?.lessonIds;
    if (!Array.isArray(ids) || ids.length > 500) return bad(res, 'lessonIds must be a list.');
    const wanted = ids.map(toId);
    const done = await db.transaction(async (tx) => {
      await tx.query('SELECT id FROM courses WHERE id = ? FOR UPDATE', [req.access.courseId]);
      const current = (await tx.query('SELECT id FROM lessons WHERE course_id = ?', [req.access.courseId])).map((r) => r.id);
      const sameSet = wanted.length === current.length && new Set(wanted).size === wanted.length && wanted.every((id) => current.includes(id));
      if (!sameSet) return false;
      for (const [index, id] of wanted.entries()) await tx.query('UPDATE lessons SET position = ? WHERE id = ?', [index + 1, id]);
      await audit(tx, req.auth.user.id, 'lesson.reorder', 'course', req.access.courseId, { lessonIds: wanted });
      return true;
    });
    if (!done) return bad(res, 'List every lesson of this course exactly once.');
    return res.json({ lessons: await lessonsOfCourse(db, req.access.courseId) });
  });

  return router;
}
