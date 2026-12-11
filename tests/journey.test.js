import request from 'supertest';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { queuedEmails, signedIn } from './helpers/accounts.js';
import { createTestApp } from './helpers/app.js';
import { createCourse, createLesson, seedWorld } from './helpers/content.js';
import { addSop, addVideo, day, publish } from './helpers/training.js';

let t, w, admin, lead;
beforeAll(async () => {
  t = await createTestApp();
  w = await seedWorld(t.db);
  [admin, lead] = await Promise.all([w.admin, w.leadA].map((u) => signedIn(t.app, u.email)));
});
afterAll(async () => { await t?.drop(); });

const get = async (client, url) => (await client.get(url).expect(200)).body;

test('a new hire completes an assigned course, and every screen agrees (M4 exit check, FR-PRG-02 to FR-PRG-04, FR-ADM-02)', async () => {
  // A course of team A with one video lesson (60 seconds) and one SOP lesson. The seeded learner is not part of this.
  await t.db.query('DELETE FROM team_members WHERE user_id = ?', [w.learner.id]);
  const courseId = await createCourse(t.db, w.teamA.id, 'First week');
  const lesson = await createLesson(t.db, courseId, 'Welcome');
  await addVideo(t.db, lesson.versionId, 'as_welcome');
  await publish(t.db, lesson);
  const reading = await createLesson(t.db, courseId, 'Read the guide', 'sop');
  await addSop(t.db, 'lesson_version_id', reading.versionId);
  await publish(t.db, reading);
  const due = day(-3);

  // The invitation, as the admin sends it and the person receives it.
  const email = 'new.hire@example.com';
  const password = 'a long enough password';
  const userId = (await admin.post('/api/users', {
    email, role: 'learner', teams: [{ teamId: w.teamA.id, isLead: false }], courseIds: [courseId], dueDate: due,
  }).expect(201)).body.user.id;
  const [invite] = (await queuedEmails(t.db)).filter((e) => e.kind === 'invite' && e.userId === userId);
  await request(t.app).post('/api/auth/accept-invite').send({ token: invite.token, name: 'Nia Newhire', password }).expect(204);
  const hire = await signedIn(t.app, email, password);

  /** The same progress, due date and status wherever they are shown. */
  const agree = async ({ lessons, status }) => {
    const progress = { completed: lessons, total: 2, percent: lessons * 50 };
    const completed = status === 'completed' ? 1 : 0;
    const overdue = status === 'overdue';

    const listed = (await get(hire, '/api/learn/courses')).courses;
    expect(listed.map((c) => c.id)).toEqual([courseId]);
    expect(listed[0]).toMatchObject({ progress, dueDate: due, overdue });
    expect((await get(hire, `/api/learn/courses/${courseId}`)).course).toMatchObject({ progress, dueDate: due, overdue });
    const mine = await get(hire, '/api/progress/me');
    expect(mine.courses.map((c) => c.id)).toEqual([courseId]);
    expect(mine.courses[0]).toMatchObject({ progress, dueDate: due, status });

    const row = { id: courseId, title: 'First week', teamName: w.teamA.name, progress, dueDate: due, status };
    for (const client of [admin, lead]) {
      const report = await get(client, '/api/progress/report');
      expect(report.people.map((p) => p.id)).toEqual([userId]);
      expect(report.people[0]).toMatchObject({ name: 'Nia Newhire', invited: false, completed, overdue: overdue ? 1 : 0, courses: [row] });
    }
    const words = { overdue: 'Overdue', completed: 'Completed' }[status];
    expect((await admin.get('/api/progress/report.csv').expect(200)).text.split('\r\n').slice(1)).toEqual([
      `"Nia Newhire","${email}","Active","First week","${w.teamA.name}","${lessons}","2","${words}","${due}","0","0",""`, '',
    ]);
    expect((await get(lead, '/api/progress/teams')).teams).toEqual({
      [w.teamA.id]: { kind: 'team', people: 1, percent: lessons * 50 },
    });
  };

  const watched = (range) => hire.post(`/api/progress/lessons/${lesson.lessonId}/watched`, { ranges: [range], position: range[1] });
  await agree({ lessons: 0, status: 'overdue' });

  expect((await watched([0, 30]).expect(200)).body).toEqual({ percent: 50, completed: false });
  await watched([30, 60]).expect(422);                  // the speed limit still holds
  await agree({ lessons: 0, status: 'overdue' });

  // As if a minute had passed since the last report.
  await t.db.query('UPDATE video_progress SET reported_at = reported_at - INTERVAL 60 SECOND WHERE user_id = ?', [userId]);
  expect((await watched([30, 60]).expect(200)).body).toEqual({ percent: 100, completed: true });
  await agree({ lessons: 1, status: 'overdue' });       // the SOP lesson is still to be read

  const [sop] = (await get(hire, `/api/learn/lessons/${reading.lessonId}`)).sops;
  await hire.post(`/api/progress/materials/${sop.id}/read`).expect(200);
  await agree({ lessons: 2, status: 'completed' });

  // A lead assigned a course of their own team is then expected to take it, and counted (N4).
  await admin.put(`/api/assignments/users/${w.leadA.id}/courses/${courseId}`, {}).expect(200);
  for (const client of [admin, lead]) {
    const report = await get(client, '/api/progress/report');
    expect(report.people.map((p) => p.id).sort()).toEqual([userId, w.leadA.id].sort());
    expect(report.courses).toMatchObject([{ id: courseId, people: 2, enrolments: 2, completed: 1, percent: 50 }]);
  }
  expect((await get(lead, '/api/progress/teams')).teams[w.teamA.id]).toEqual({ kind: 'team', people: 2, percent: 50 });
}, 30_000);
