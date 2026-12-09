import { addMember, createTeam, createUser } from './accounts.js';

/** Two teams, an admin, a lead for each team and a learner who is a member of team A. */
export async function seedWorld(db) {
  const admin = await createUser(db, { role: 'admin' });
  const leadA = await createUser(db, { role: 'team_lead' });
  const leadB = await createUser(db, { role: 'team_lead' });
  const learner = await createUser(db, { role: 'learner' });
  const teamA = await createTeam(db);
  const teamB = await createTeam(db);
  await addMember(db, teamA.id, leadA.id, true);
  await addMember(db, teamB.id, leadB.id, true);
  await addMember(db, teamA.id, learner.id, false);
  return { admin, leadA, leadB, learner, teamA, teamB };
}

export async function createCourse(db, teamId, title = 'Onboarding') {
  const result = await db.query("INSERT INTO courses (team_id, title) VALUES (?, ?)", [teamId, title]);
  return result.insertId;
}

/** A video or SOP lesson with a draft version 1, the same shape POST /api/courses/:id/lessons makes. */
export async function createLesson(db, courseId, title = 'Verify the file', kind = 'video') {
  const [{ next }] = await db.query('SELECT COALESCE(MAX(position), 0) + 1 AS next FROM lessons WHERE course_id = ?', [courseId]);
  const lesson = await db.query('INSERT INTO lessons (course_id, kind, position) VALUES (?, ?, ?)', [courseId, kind, next]);
  const version = await db.query("INSERT INTO lesson_versions (lesson_id, version_no, title) VALUES (?, 1, ?)", [lesson.insertId, title]);
  return { lessonId: lesson.insertId, versionId: version.insertId };
}
