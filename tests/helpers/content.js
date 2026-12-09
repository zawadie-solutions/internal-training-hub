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

/** Gives a version an approved quiz of `count` questions (option 0 is right), replacing any it had. Publishing needs one (Q5). */
export async function approveQuiz(db, versionId, { count = 3, approvedBy = null } = {}) {
  await db.query('DELETE FROM quizzes WHERE lesson_version_id = ?', [versionId]);
  await db.query("INSERT INTO quizzes (lesson_version_id, status, approved_by, approved_at) VALUES (?, 'approved', ?, UTC_TIMESTAMP(3))", [versionId, approvedBy]);
  for (let i = 1; i <= count; i += 1) {
    await db.query('INSERT INTO quiz_questions (lesson_version_id, position, question, options, correct_index, explanation) VALUES (?, ?, ?, ?, 0, ?)',
      [versionId, i, `Question ${i}?`, JSON.stringify([`Right ${i}`, `Wrong ${i}a`, `Wrong ${i}b`, `Wrong ${i}c`]), `Because ${i}.`]);
  }
}

/** A video or SOP lesson with a draft version 1, the same shape POST /api/courses/:id/lessons makes. */
export async function createLesson(db, courseId, title = 'Verify the file', kind = 'video') {
  const [{ next }] = await db.query('SELECT COALESCE(MAX(position), 0) + 1 AS next FROM lessons WHERE course_id = ?', [courseId]);
  const lesson = await db.query('INSERT INTO lessons (course_id, kind, position) VALUES (?, ?, ?)', [courseId, kind, next]);
  const version = await db.query("INSERT INTO lesson_versions (lesson_id, version_no, title) VALUES (?, 1, ?)", [lesson.insertId, title]);
  return { lessonId: lesson.insertId, versionId: version.insertId };
}
