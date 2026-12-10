import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { addMember, createUser, signedIn } from './helpers/accounts.js';
import { createTestApp } from './helpers/app.js';
import { approveQuiz, createCourse, createLesson, seedWorld } from './helpers/content.js';
import { race } from './helpers/race.js';
import { assign } from './helpers/training.js';

// Lesson quizzes, Task 1 (plan 2026-12-09, Q2 to Q5): leads write and approve a quiz; publishing needs one (FR-PUB-02).
let t, w, admin, leadA, leadB, learner, plainLead, holder, courseA, lessonId, versionId;
beforeAll(async () => {
  t = await createTestApp();
  w = await seedWorld(t.db);
  courseA = await createCourse(t.db, w.teamA.id);
  // A team lead who is only a member (not a lead) of team A, and a learner of team B who holds course A.
  const plain = await createUser(t.db, { role: 'team_lead' });
  await addMember(t.db, w.teamA.id, plain.id, false);
  const other = await createUser(t.db, { role: 'learner' });
  await addMember(t.db, w.teamB.id, other.id, false);
  await assign(t.db, other.id, courseA);
  [admin, leadA, leadB, learner, plainLead, holder] = await Promise.all(
    [w.admin, w.leadA, w.leadB, w.learner, plain, other].map((u) => signedIn(t.app, u.email)));
});
afterAll(async () => { await t?.drop(); });
beforeEach(async () => {
  await t.db.query('DELETE FROM lessons');
  await t.db.query('DELETE FROM audit_log');
  await t.db.query('DELETE FROM jobs');
  ({ lessonId, versionId } = await createLesson(t.db, courseA, 'Verify the file', 'sop'));
});

const q = (sql, params) => t.db.query(sql, params);
const quizUrl = (v = versionId, tail = '') => `/api/versions/${v}/quiz${tail}`;
const versionUrl = (v = versionId, tail = '') => `/api/lessons/${lessonId}/versions/${v}${tail}`;
const one = (n, over = {}) => ({ question: `How do you check file ${n}?`, options: [`Open it ${n}`, 'Guess', 'Skip it', 'Ask a friend'], correctIndex: 0, explanation: `The SOP says so (${n}).`, ...over });
const three = () => [one(1), one(2), one(3)];
const setStatus = (status, v = versionId) => q('UPDATE lesson_versions SET status = ? WHERE id = ?', [status, v]);
const stored = (v = versionId) => q('SELECT position, question, options, correct_index, explanation, source_ref, ai_drafted FROM quiz_questions WHERE lesson_version_id = ? ORDER BY position', [v]);
const quizRow = async (v = versionId) => (await q('SELECT * FROM quizzes WHERE lesson_version_id = ?', [v]))[0];
const addSop = async (v) => {
  const row = await q("INSERT INTO materials (lesson_version_id, type, stored_name, original_name, mime, size, position, status) VALUES (?, 'sop', ?, 'sop.txt', 'text/plain', 1, 1, 'ready')",
    [v, `${String(v).padStart(32, 'c')}.txt`]);
  await q("INSERT INTO material_chunks (material_id, position, text) VALUES (?, 1, 'step one')", [row.insertId]);
};
const codes = async (v = versionId) => (await leadA.get(versionUrl(v))).body.version.problems.map((p) => p.code);

describe('reading and writing a quiz', () => {
  test('a version without a quiz reads as "none", with no questions', async () => {
    const res = await leadA.get(quizUrl());
    expect(res.status).toBe(200);
    // AI is off in this app, so the Draft button says why it cannot start; the pass mark comes from the server.
    expect(res.body.quiz).toEqual({
      versionId, status: 'none', draftStatus: 'none', draftError: null, draftNotice: null, approvedBy: null, approvedAt: null, editable: true, questions: [],
      draftBlocked: 'AI drafting is turned off on this server. Write the questions by hand.', passPercent: 80,
    });
  });

  test('a lead saves questions: cleaned, numbered in order, with the answers and explanations shown to the lead', async () => {
    const res = await leadA.put(quizUrl(), { questions: [one(1, { question: '  How   do you\ncheck it? ', sourceRef: ' Page 2 ' }), one(2, { correctIndex: 3 }), one(3)] });
    expect(res.status).toBe(200);
    expect(res.body.quiz).toMatchObject({ status: 'draft', editable: true });
    expect(res.body.quiz.questions).toHaveLength(3);
    expect(res.body.quiz.questions[0]).toEqual({
      id: expect.any(Number), position: 1, question: 'How do you check it?', options: ['Open it 1', 'Guess', 'Skip it', 'Ask a friend'],
      correctIndex: 0, explanation: 'The SOP says so (1).', sourceRef: 'Page 2', aiDrafted: false,
    });
    expect(res.body.quiz.questions[1].correctIndex).toBe(3);
    const rows = await stored();
    expect(rows.map((r) => r.position)).toEqual([1, 2, 3]);
    expect(JSON.parse(rows[0].options)).toEqual(['Open it 1', 'Guess', 'Skip it', 'Ask a friend']);
    expect((await leadA.get(quizUrl())).body.quiz.questions).toEqual(res.body.quiz.questions);
  });

  test('saving replaces every question, and an empty list clears them', async () => {
    await leadA.put(quizUrl(), { questions: three() });
    await leadA.put(quizUrl(), { questions: [one(9), one(8), one(7), one(6)] });
    expect((await stored()).map((r) => r.question)).toEqual(['How do you check file 9?', 'How do you check file 8?', 'How do you check file 7?', 'How do you check file 6?']);
    expect((await leadA.put(quizUrl(), { questions: [] })).status).toBe(200);
    expect(await stored()).toEqual([]);
  });

  test('an AI-drafted question keeps that mark when it is saved again by its id; a new one is the lead\'s own', async () => {
    await approveQuiz(t.db, versionId);
    await q("UPDATE quizzes SET status = 'draft' WHERE lesson_version_id = ?", [versionId]);
    await q("UPDATE quiz_questions SET ai_drafted = 1, source_ref = 'Page 1' WHERE lesson_version_id = ? AND position = 1", [versionId]);
    const before = (await leadA.get(quizUrl())).body.quiz.questions;
    expect(before[0]).toMatchObject({ aiDrafted: true, sourceRef: 'Page 1' });
    const res = await leadA.put(quizUrl(), { questions: [{ ...before[0], question: 'Edited by the lead?' }, one(2), one(3)] });
    expect(res.body.quiz.questions.map((x) => x.aiDrafted)).toEqual([true, false, false]);
  });

  test.each([
    ['no list', {}],
    ['a list that is not an array', { questions: 'many' }],
    ['more than 20 questions', { questions: Array.from({ length: 21 }, (_v, i) => one(i)) }],
    ['a question that is not an object', { questions: ['What?'] }],
    ['three options', { questions: [one(1, { options: ['a', 'b', 'c'] })] }],
    ['five options', { questions: [one(1, { options: ['a', 'b', 'c', 'd', 'e'] })] }],
    ['an empty option', { questions: [one(1, { options: ['a', '  ', 'c', 'd'] })] }],
    ['an option that is not text', { questions: [one(1, { options: ['a', 2, 'c', 'd'] })] }],
    ['two options that are the same', { questions: [one(1, { options: ['a', 'B', 'b ', 'd'] })] }],
    ['an option that is too long', { questions: [one(1, { options: ['a'.repeat(201), 'b', 'c', 'd'] })] }],
    ['correctIndex 4', { questions: [one(1, { correctIndex: 4 })] }],
    ['correctIndex -1', { questions: [one(1, { correctIndex: -1 })] }],
    ['correctIndex as text', { questions: [one(1, { correctIndex: '1' })] }],
    ['correctIndex 1.5', { questions: [one(1, { correctIndex: 1.5 })] }],
    ['no correctIndex', { questions: [one(1, { correctIndex: undefined })] }],
    ['an empty question', { questions: [one(1, { question: '   ' })] }],
    ['a question that is too long', { questions: [one(1, { question: 'q'.repeat(501) })] }],
    ['the same question twice', { questions: [one(1), one(1)] }],
    ['an explanation that is not text', { questions: [one(1, { explanation: 5 })] }],
    ['an explanation that is too long', { questions: [one(1, { explanation: 'e'.repeat(801) })] }],
    ['a source that is too long', { questions: [one(1, { sourceRef: 's'.repeat(101) })] }],
  ])('refuses %s (400) and keeps what was saved', async (_name, body) => {
    await leadA.put(quizUrl(), { questions: three() });
    const res = await leadA.put(quizUrl(), body);
    expect(res.status).toBe(400);
    expect(res.body.error).toEqual(expect.any(String));
    expect(await stored()).toHaveLength(3);
  });

  test('the limits themselves are accepted: 20 questions, and the longest question, option, explanation and source', async () => {
    const twenty = Array.from({ length: 20 }, (_v, i) => one(i));
    expect((await leadA.put(quizUrl(), { questions: twenty })).status).toBe(200);
    expect(await stored()).toHaveLength(20);
    const longest = one(1, { question: 'q'.repeat(500), options: ['a'.repeat(200), 'b', 'c', 'd'], explanation: 'e'.repeat(800), sourceRef: 's'.repeat(100) });
    const res = await leadA.put(quizUrl(), { questions: [longest] });
    expect(res.status).toBe(200);
    expect(res.body.quiz.questions[0]).toMatchObject({ question: 'q'.repeat(500), explanation: 'e'.repeat(800), sourceRef: 's'.repeat(100) });
    expect(res.body.quiz.questions[0].options[0]).toBe('a'.repeat(200));
  });

  test.each([
    ['a source that is not text', [one(1, { sourceRef: 5 })]],
    ['the same question twice in different letter case', [one(1), one(1, { question: 'HOW DO YOU CHECK FILE 1?' })]],
  ])('refuses %s (400)', async (_name, questions) => {
    expect((await leadA.put(quizUrl(), { questions })).status).toBe(400);
    expect(await stored()).toEqual([]);
  });

  test('a refused question is named by its number', async () => {
    const res = await leadA.put(quizUrl(), { questions: [one(1), one(2, { options: ['a', 'b', 'c'] })] });
    expect(res.body.error).toMatch(/^Question 2: /);
  });

  test('the explanation may be left empty', async () => {
    const res = await leadA.put(quizUrl(), { questions: [one(1, { explanation: undefined }), one(2, { explanation: '' }), one(3)] });
    expect(res.status).toBe(200);
    expect(res.body.quiz.questions[0].explanation).toBe('');
  });
});

describe('approving (Q3, Q4)', () => {
  test('approval needs 3 to 20 valid questions, records who and when, and is audited', async () => {
    const none = await leadA.post(quizUrl(versionId, '/approve'), {});
    expect(none.status).toBe(422);
    expect(none.body.error).toBe('A quiz needs 3 to 20 questions before it can be approved.');
    await leadA.put(quizUrl(), { questions: [one(1), one(2)] });
    expect((await leadA.post(quizUrl(versionId, '/approve'), {})).status).toBe(422);
    expect((await quizRow()).status).toBe('draft');
    await leadA.put(quizUrl(), { questions: three() });
    const res = await leadA.post(quizUrl(versionId, '/approve'), {});
    expect(res.status).toBe(200);
    expect(res.body.quiz).toMatchObject({ status: 'approved', approvedBy: 'Test User', approvedAt: expect.any(String) });
    expect(await quizRow()).toMatchObject({ status: 'approved', approved_by: w.leadA.id });
    const audits = await q("SELECT actor_id, target_type, target_id, details FROM audit_log WHERE action = 'quiz.approve'");
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actor_id: w.leadA.id, target_type: 'version', target_id: versionId });
    expect(JSON.parse(audits[0].details)).toEqual({ lessonId, questions: 3 });
  });

  test('approval checks the stored questions again, not only what the screen sent (invalid rows are refused, 422)', async () => {
    await leadA.put(quizUrl(), { questions: three() });
    // Rows written by something other than the checked PUT (for example an AI draft): two options the same, then three options.
    await q("UPDATE quiz_questions SET options = ? WHERE lesson_version_id = ? AND position = 2", [JSON.stringify(['Same', 'same', 'Other', 'More']), versionId]);
    let res = await leadA.post(quizUrl(versionId, '/approve'), {});
    expect(res.status).toBe(422);
    expect(res.body.error).toBe('Question 2: The four options must all be different.');
    expect((await quizRow()).status).toBe('draft');
    await q("UPDATE quiz_questions SET options = ? WHERE lesson_version_id = ? AND position = 2", [JSON.stringify(['One', 'Two', 'Three']), versionId]);
    res = await leadA.post(quizUrl(versionId, '/approve'), {});
    expect(res.status).toBe(422);
    expect((await quizRow()).status).toBe('draft');
    expect(await q("SELECT 1 FROM audit_log WHERE action = 'quiz.approve'")).toHaveLength(0);
  });

  test('approving again changes nothing and is not audited twice', async () => {
    await leadA.put(quizUrl(), { questions: three() });
    await leadA.post(quizUrl(versionId, '/approve'), {});
    const first = await quizRow();
    expect((await admin.post(quizUrl(versionId, '/approve'), {})).status).toBe(200);
    expect((await quizRow()).approved_by).toBe(first.approved_by);
    expect(await q("SELECT 1 FROM audit_log WHERE action = 'quiz.approve'")).toHaveLength(1);
  });

  test('changing an approved quiz takes the approval away', async () => {
    await leadA.put(quizUrl(), { questions: three() });
    await leadA.post(quizUrl(versionId, '/approve'), {});
    const res = await leadA.put(quizUrl(), { questions: [...three(), one(4)] });
    expect(res.body.quiz).toMatchObject({ status: 'draft', approvedBy: null, approvedAt: null });
    expect(await quizRow()).toMatchObject({ status: 'draft', approved_by: null, approved_at: null });
    expect(await codes()).toContain('no_quiz');
    const updates = await q("SELECT details FROM audit_log WHERE action = 'quiz.update' ORDER BY id");
    expect(updates.map((r) => JSON.parse(r.details))).toEqual([{ lessonId, questions: 3 }, { lessonId, questions: 4, unapproved: true }]);
  });

  test('saving and approving are refused while an AI draft is being written', async () => {
    await leadA.put(quizUrl(), { questions: three() });
    await q("UPDATE quizzes SET draft_status = 'pending' WHERE lesson_version_id = ?", [versionId]);
    await q("INSERT INTO jobs (type, payload) VALUES ('draft_questions', ?)", [JSON.stringify({ versionId })]);
    for (const res of [await leadA.put(quizUrl(), { questions: three() }), await leadA.post(quizUrl(versionId, '/approve'), {})]) {
      expect(res.status).toBe(409);
      expect(res.body.error).toBe('Wait until the AI draft is ready.');
    }
    expect((await quizRow()).status).toBe('draft');
  });
});

describe('only a draft can be changed (Q4, versionLock)', () => {
  test.each(['in_review', 'published', 'archived'])('a %s version: reading works, saving and approving answer 409 and change nothing', async (state) => {
    await approveQuiz(t.db, versionId);
    await q("UPDATE quizzes SET status = 'draft' WHERE lesson_version_id = ?", [versionId]);
    await setStatus(state);
    expect((await leadA.get(quizUrl())).body.quiz).toMatchObject({ status: 'draft', editable: false });
    for (const res of [await leadA.put(quizUrl(), { questions: [one(9), one(8), one(7)] }), await leadA.post(quizUrl(versionId, '/approve'), {})]) {
      expect(res.status).toBe(409);
      expect(res.body.error).toBe('Only a draft can be changed. Start a new draft first.');
    }
    expect((await stored()).map((r) => r.question)).toEqual(['Question 1?', 'Question 2?', 'Question 3?']);
    expect((await quizRow()).status).toBe('draft');
  });

  test('a save that waited for a submission is refused once the version is in review', async () => {
    await addSop(versionId);
    await leadA.put(quizUrl(), { questions: three() });
    const [submitted, saved] = await race(t.dbConfig, [['SELECT id FROM lesson_versions WHERE id = ? FOR UPDATE', [versionId]]], [
      () => leadA.post(versionUrl(versionId, '/submit'), {}),
      () => leadA.put(quizUrl(), { questions: [one(9), one(8), one(7)] }),
    ], { inOrder: true });
    expect(submitted.status).toBe(200);
    expect(saved.status).toBe(409);
    expect((await stored()).map((r) => r.question)).toEqual(three().map((x) => x.question));
  });

  test('an approval that got the version first is what the submitted version carries', async () => {
    await addSop(versionId);
    await leadA.put(quizUrl(), { questions: three() });
    const [approved, submitted] = await race(t.dbConfig, [['SELECT id FROM lesson_versions WHERE id = ? FOR UPDATE', [versionId]]], [
      () => leadA.post(quizUrl(versionId, '/approve'), {}),
      () => leadA.post(versionUrl(versionId, '/submit'), {}),
    ], { inOrder: true });
    expect(approved.status).toBe(200);
    expect(submitted.status).toBe(200);
    expect((await quizRow()).status).toBe('approved');
    expect(await codes()).toEqual([]);
  });
});

describe('FR-PUB-02, Q5: publishing needs an approved quiz', () => {
  test('no quiz, or one not yet approved, blocks publishing with no_quiz; approving it lets the version publish', async () => {
    await addSop(versionId);
    const problems = (await leadA.get(versionUrl())).body.version.problems;
    expect(problems).toEqual([{ code: 'no_quiz', message: 'Write or draft the quiz and approve it.' }]);
    await leadA.put(quizUrl(), { questions: three() });
    expect(await codes()).toEqual(['no_quiz']);
    await leadA.post(versionUrl(versionId, '/submit'), {});
    const refused = await leadA.post(versionUrl(versionId, '/publish'), {});
    expect(refused.status).toBe(422);
    expect(refused.body.problems.map((p) => p.code)).toEqual(['no_quiz']);
    expect((await leadA.post(quizUrl(versionId, '/approve'), {})).status).toBe(409);   // in review: return it to draft first
    await leadA.post(versionUrl(versionId, '/revert'), {});
    expect((await leadA.post(quizUrl(versionId, '/approve'), {})).status).toBe(200);
    expect(await codes()).toEqual([]);
    await leadA.post(versionUrl(versionId, '/submit'), {});
    expect((await leadA.post(versionUrl(versionId, '/publish'), {})).status).toBe(200);
  });

  test('no_quiz comes after the content problems, for both kinds of lesson', async () => {
    expect(await codes()).toEqual(['no_document', 'no_quiz']);
    const video = await createLesson(t.db, courseA, 'Video lesson', 'video');
    expect((await leadA.get(`/api/lessons/${video.lessonId}/versions/${video.versionId}`)).body.version.problems.map((p) => p.code)).toEqual(['no_content', 'no_quiz']);
  });

  test('a version published before quizzes existed stays published and can still be read and archived', async () => {
    await addSop(versionId);
    await setStatus('published');
    await q('UPDATE lessons SET published_version_id = ? WHERE id = ?', [versionId, lessonId]);
    expect((await learner.get(`/api/learn/lessons/${lessonId}`)).status).toBe(200);
    expect((await leadA.post(versionUrl(versionId, '/archive'), {})).status).toBe(200);
  });
});

describe('Q4: a new draft copies the quiz, unapproved', () => {
  const publishWithQuiz = async () => {
    await addSop(versionId);
    await approveQuiz(t.db, versionId, { count: 4, approvedBy: w.leadA.id });
    await q("UPDATE quiz_questions SET ai_drafted = 1, source_ref = 'Page 3' WHERE lesson_version_id = ? AND position = 2", [versionId]);
    await leadA.post(versionUrl(versionId, '/submit'), {});
    expect((await leadA.post(versionUrl(versionId, '/publish'), {})).status).toBe(200);
  };

  test('the questions are copied in order with their marks; the copy is a draft and must be approved again', async () => {
    await publishWithQuiz();
    const draftId = (await leadA.post(`/api/lessons/${lessonId}/versions`, {})).body.version.id;
    expect(await stored(draftId)).toEqual(await stored(versionId));
    expect(await quizRow(draftId)).toMatchObject({ status: 'draft', draft_status: 'none', draft_error: null, approved_by: null, approved_at: null });
    expect(await quizRow(versionId)).toMatchObject({ status: 'approved', approved_by: w.leadA.id });
    expect(await codes(draftId)).toEqual(['no_quiz']);
    expect((await leadA.post(quizUrl(draftId, '/approve'), {})).status).toBe(200);
    await leadA.post(versionUrl(draftId, '/submit'), {});
    expect((await leadA.post(versionUrl(draftId, '/publish'), {})).status).toBe(200);
    expect((await quizRow(versionId)).status).toBe('approved');                 // the archived version keeps its own
  });

  test('changing the copy leaves the published quiz alone', async () => {
    await publishWithQuiz();
    const draftId = (await leadA.post(`/api/lessons/${lessonId}/versions`, {})).body.version.id;
    await leadA.put(quizUrl(draftId), { questions: [one(9), one(8), one(7)] });
    expect((await stored(versionId)).map((r) => r.question)).toEqual(['Question 1?', 'Question 2?', 'Question 3?', 'Question 4?']);
  });

  test('a source without a quiz gives a draft without one', async () => {
    await addSop(versionId);
    await setStatus('published');
    await q('UPDATE lessons SET published_version_id = ? WHERE id = ?', [versionId, lessonId]);
    const draftId = (await leadA.post(`/api/lessons/${lessonId}/versions`, {})).body.version.id;
    expect(await quizRow(draftId)).toBeUndefined();
    expect((await leadA.get(quizUrl(draftId))).body.quiz.status).toBe('none');
  });

  test('an AI draft that was being written on the source is not carried over as pending', async () => {
    await publishWithQuiz();
    await q("UPDATE quizzes SET draft_status = 'failed', draft_error = 'No text' WHERE lesson_version_id = ?", [versionId]);
    const draftId = (await leadA.post(`/api/lessons/${lessonId}/versions`, {})).body.version.id;
    expect(await quizRow(draftId)).toMatchObject({ draft_status: 'none', draft_error: null });
  });

  test('deleting the draft deletes its quiz and keeps the published one', async () => {
    await publishWithQuiz();
    const draftId = (await leadA.post(`/api/lessons/${lessonId}/versions`, {})).body.version.id;
    expect((await leadA.delete(versionUrl(draftId), { confirm: true })).status).toBe(204);
    expect(await quizRow(draftId)).toBeUndefined();
    expect(await stored(draftId)).toEqual([]);
    expect(await stored(versionId)).toHaveLength(4);
  });
});

describe('who may do what (spec section 4)', () => {
  const calls = () => [['get', quizUrl()], ['put', quizUrl(), { questions: [one(9), one(8), one(7)] }], ['post', quizUrl(versionId, '/approve'), {}]];
  const send = (client, [method, path, body]) => (method === 'get' ? client.get(path) : client[method](path, body));

  test('admins and the team\'s lead may; another team\'s lead and a lead who is only a member get 404; learners 403; anonymous 401', async () => {
    await leadA.put(quizUrl(), { questions: three() });
    for (const call of calls()) {
      expect((await send(leadB, call)).status, `leadB ${call[0]}`).toBe(404);
      expect((await send(plainLead, call)).status, `member lead ${call[0]}`).toBe(404);
      expect((await send(learner, call)).status, `team learner ${call[0]}`).toBe(403);
      expect((await send(holder, call)).status, `learner holding the course ${call[0]}`).toBe(403);
      expect((await request(t.app)[call[0]](call[1]).send(call[2] ?? {})).status, `anonymous ${call[0]}`).toBe(401);
    }
    expect((await stored()).map((r) => r.question)).toEqual(three().map((x) => x.question));
    expect((await quizRow()).status).toBe('draft');
    for (const call of calls()) expect((await send(admin, call)).status, `admin ${call[0]}`).toBe(200);
    expect((await quizRow()).status).toBe('approved');
  });

  test('an unknown or malformed version id is not found', async () => {
    for (const id of ['999999', 'abc', '1.5']) {
      expect((await leadA.get(`/api/versions/${id}/quiz`)).status).toBe(404);
      expect((await leadA.put(`/api/versions/${id}/quiz`, { questions: three() })).status).toBe(404);
    }
  });

  test('a change without the CSRF token is refused', async () => {
    expect((await leadA.agent.put(quizUrl()).send({ questions: three() })).status).toBe(403);
    expect((await leadA.agent.post(quizUrl(versionId, '/approve')).send({})).status).toBe(403);
    expect(await quizRow()).toBeUndefined();
  });

  test('the quiz text stays out of the audit log', async () => {
    await leadA.put(quizUrl(), { questions: three() });
    await leadA.post(quizUrl(versionId, '/approve'), {});
    const details = JSON.stringify(await q("SELECT details FROM audit_log WHERE action LIKE 'quiz.%'"));
    expect(details).not.toMatch(/check file|Open it/);
  });
});
