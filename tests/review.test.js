import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { sendEmailHandler } from '../server/handlers/sendEmail.js';
import { addMember, createUser, queuedEmails, signedIn } from './helpers/accounts.js';
import { createTestApp } from './helpers/app.js';
import { createCourse, createLesson, seedWorld } from './helpers/content.js';

let t, w, admin, leadA, leadB, learner, coLead, courseId, lessonId, versionId;
beforeAll(async () => {
  t = await createTestApp();
  w = await seedWorld(t.db);
  coLead = await createUser(t.db, { role: 'team_lead' });
  await addMember(t.db, w.teamA.id, coLead.id, true);
  // None of these may be emailed: a deactivated admin, an invited lead, a lead who is only a member.
  await createUser(t.db, { role: 'admin', status: 'deactivated' });
  await addMember(t.db, w.teamA.id, (await createUser(t.db, { role: 'team_lead', status: 'invited' })).id, true);
  await addMember(t.db, w.teamA.id, (await createUser(t.db, { role: 'team_lead' })).id, false);
  [admin, leadA, leadB, learner] = await Promise.all([w.admin, w.leadA, w.leadB, w.learner].map((u) => signedIn(t.app, u.email)));
});
afterAll(async () => { await t?.drop(); });
beforeEach(async () => {
  await t.db.query('DELETE FROM courses');
  await t.db.query('DELETE FROM jobs');
  courseId = await createCourse(t.db, w.teamA.id, 'Pre-Setup basics');
  ({ lessonId, versionId } = await createLesson(t.db, courseId, 'Verify the file'));
});

const q = (sql, params) => t.db.query(sql, params);
const url = (tail = '') => `/api/lessons/${lessonId}/versions/${versionId}${tail}`;
const submit = (client = leadA) => client.post(url('/submit'), {});
const revert = (client, body = {}) => client.post(url('/revert'), body);
const note = async (client = leadA) => (await client.get(url())).body.version.reviewNote;

describe('returning a version with a comment (FR-PUB-04)', () => {
  test('the author sees the comment, who wrote it and when; it is audited without its text', async () => {
    await submit();
    const res = await revert(admin, { comment: '  Show the second screen too.\nThen resubmit.  ' });
    expect(res.status).toBe(200);
    expect(res.body.version.status).toBe('draft');
    expect(await note()).toEqual({ comment: 'Show the second screen too.\nThen resubmit.', by: w.admin.name, at: expect.any(String) });
    const [entry] = await q("SELECT details FROM audit_log WHERE action = 'version.revert' AND target_id = ? ORDER BY id DESC LIMIT 1", [versionId]);
    expect(String(entry.details)).toContain('hasComment');
    expect(String(entry.details)).not.toContain('second screen');
  });

  test('the comment is optional, and a blank one is no comment', async () => {
    await submit();
    expect((await revert(leadA)).status).toBe(200);
    expect(await note()).toBeNull();
    await submit();
    expect((await revert(leadA, { comment: '   ' })).status).toBe(200);
    expect(await note()).toBeNull();
  });

  test('submitting again clears the old comment', async () => {
    await submit();
    await revert(admin, { comment: 'Fix the title.' });
    await submit();
    expect(await note()).toBeNull();
  });

  test('a comment that is too long or not text is refused and the version stays in review', async () => {
    await submit();
    expect((await revert(leadA, { comment: 'x'.repeat(1001) })).status).toBe(400);
    expect((await revert(leadA, { comment: { a: 1 } })).status).toBe(400);
    expect((await q('SELECT status FROM lesson_versions WHERE id = ?', [versionId]))[0].status).toBe('in_review');
  });

  test('only those who manage the lesson can return it, and learners never receive the comment', async () => {
    await submit();
    expect((await revert(leadB, { comment: 'no' })).status).toBe(404);
    expect((await revert(learner, { comment: 'no' })).status).toBe(403);
    expect((await request(t.app).post(url('/revert')).send({ comment: 'no' })).status).toBe(401);
    await revert(admin, { comment: 'Private feedback' });
    await q("UPDATE lesson_versions SET status = 'published' WHERE id = ?", [versionId]);
    await q('UPDATE lessons SET published_version_id = ? WHERE id = ?', [versionId, lessonId]);
    const res = await learner.get(`/api/learn/lessons/${lessonId}`);
    expect(res.status).toBe(200);
    expect(res.text).not.toContain('Private feedback');
  });

  test('a version that is not in review cannot be returned, and no comment is stored', async () => {
    expect((await revert(admin, { comment: 'Too early' })).status).toBe(409);
    expect(await note()).toBeNull();
  });
});

describe('emailing reviewers when a version is submitted (FR-PUB-04)', () => {
  const recipients = async () => (await queuedEmails(t.db)).map((p) => p.userId).sort((a, b) => a - b);
  const sorted = (...users) => users.map((u) => u.id).sort((a, b) => a - b);

  test('active admins and the team\'s active leads are emailed, but not the person who submitted', async () => {
    expect((await submit(leadA)).status).toBe(200);
    expect(await recipients()).toEqual(sorted(w.admin, coLead));
    expect((await queuedEmails(t.db))[0]).toEqual({ kind: 'review', userId: expect.any(Number), versionId, submittedBy: w.leadA.id });
  });

  test('resubmitting before the first email has gone out does not email anyone twice', async () => {
    await submit(leadA);
    await revert(admin);
    await submit(leadA);
    expect(await recipients()).toEqual(sorted(w.admin, coLead));
  });

  test('a refused submission emails nobody', async () => {
    await submit(leadA);
    await q('DELETE FROM jobs');
    expect((await submit(leadA)).status).toBe(409);
    expect(await recipients()).toEqual([]);
  });

  const deliver = async (payload) => {
    const sent = [];
    await sendEmailHandler({ mailer: { send: async (m) => sent.push(m) }, config: t.config })(payload, { db: t.db });
    return sent;
  };
  const payload = (user) => ({ kind: 'review', userId: user.id, versionId, submittedBy: w.leadA.id });

  test('the email names the lesson, course and author and links to the lesson', async () => {
    await submit(leadA);
    const [message] = await deliver(payload(w.admin));
    expect(message.to).toBe(w.admin.email);
    expect(message.subject).toBe('A lesson is waiting for your review');
    expect(message.text).toContain('Verify the file');
    expect(message.text).toContain('Pre-Setup basics');
    expect(message.text).toContain(w.leadA.name);
    expect(message.text).toContain(`${t.config.appUrl}/manage/lessons/${lessonId}`);
  });

  test('nothing is sent if the review is over, or the person may no longer review it', async () => {
    await submit(leadA);
    expect(await deliver(payload(w.leadB))).toEqual([]);          // another team's lead
    expect(await deliver(payload(w.learner))).toEqual([]);
    await revert(admin);
    expect(await deliver(payload(w.admin))).toEqual([]);          // no longer in review
  });
});
