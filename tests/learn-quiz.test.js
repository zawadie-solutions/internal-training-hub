import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { takeQuiz } from '../server/services/learning.js';
import { QUIZ_PASS_PERCENT } from '../server/services/progress.js';
import { addMember, createUser, signedIn } from './helpers/accounts.js';
import { createTestApp } from './helpers/app.js';
import { approveQuiz, createCourse, createLesson, seedWorld } from './helpers/content.js';
import { addSop, addVideo, assign, markFileRead, publish, watch } from './helpers/training.js';

// Lesson quizzes, Task 3 (plan 2026-12-09, Q6 to Q8; FR-PRG-02, FR-AI-02): the learner's quiz and the completion rule.
let t, w, admin, leadA, leadB, learner, outsider, holder, courseA, lesson;
let n = 0;
const q = (sql, params) => t.db.query(sql, params);

beforeAll(async () => {
  t = await createTestApp();
  w = await seedWorld(t.db);
  const other = await createUser(t.db, { role: 'learner' });
  await addMember(t.db, w.teamB.id, other.id, false);
  const held = await createUser(t.db, { role: 'learner' });
  await addMember(t.db, w.teamB.id, held.id, false);
  [admin, leadA, leadB, learner, outsider, holder] = await Promise.all(
    [w.admin, w.leadA, w.leadB, w.learner, other, held].map((u) => signedIn(t.app, u.email)));
  holder.id = held.id;
});
afterAll(async () => { await t?.drop(); });
beforeEach(async () => {
  for (const table of ['courses', 'assignments', 'video_progress', 'material_reads', 'audit_log', 'rate_limits']) await q(`DELETE FROM ${table}`);
  courseA = await createCourse(t.db, w.teamA.id);
  lesson = await videoLesson('Verify the file');
});

/** A published video lesson; its version has an approved quiz of `quiz` questions (option 0 is right) unless quiz is 0. */
async function videoLesson(title, { quiz = 5, courseId = courseA } = {}) {
  n += 1;
  const made = await createLesson(t.db, courseId, title);
  const assetId = `as_quiz_${n}`;
  await addVideo(t.db, made.versionId, assetId);
  if (quiz) await approveQuiz(t.db, made.versionId, { count: quiz });
  await publish(t.db, made);
  return { ...made, assetId };
}
const quizUrl = (l = lesson) => `/api/learn/lessons/${l.lessonId}/quiz`;
const attemptUrl = (l = lesson) => `${quizUrl(l)}/attempts`;
const questionIds = async (l = lesson) =>
  (await q('SELECT id FROM quiz_questions WHERE lesson_version_id = ? ORDER BY position', [l.versionId])).map((r) => r.id);
/** Answers with `right` questions right (option 0) and the rest wrong (option 1). */
async function answers(right, l = lesson) {
  return (await questionIds(l)).map((id, i) => ({ questionId: id, choice: i < right ? 0 : 1 }));
}
const attempt = async (right, client = learner, l = lesson) => client.post(attemptUrl(l), { answers: await answers(right, l) });
const watched = (percent, l = lesson, userId = w.learner.id) => watch(t.db, userId, l.assetId, percent);
const stored = () => q('SELECT * FROM quiz_attempts ORDER BY id');
const completions = async (l = lesson) => (await q('SELECT lesson_version_id FROM lesson_progress WHERE user_id = ? AND lesson_id = ?', [w.learner.id, l.lessonId]));
const courseProgress = async (client = learner) => (await client.get(`/api/learn/courses/${courseA}`).expect(200)).body.course.progress;

describe('reading the quiz: GET /api/learn/lessons/:id/quiz (Q7, Q8)', () => {
  test('questions and options only: never the right answer or the explanation', async () => {
    await watched(90);
    const res = await learner.get(quizUrl());
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      lessonId: lesson.lessonId, locked: false, lockedReason: null, passPercent: QUIZ_PASS_PERCENT,
      bestScore: null, attempts: 0, passed: false, completed: false,
      questions: (await questionIds()).map((id, i) => ({ id, question: `Question ${i + 1}?`, options: [`Right ${i + 1}`, `Wrong ${i + 1}a`, `Wrong ${i + 1}b`, `Wrong ${i + 1}c`] })),
    });
    expect(res.text).not.toMatch(/correct|explanation|Because/i);
  });

  test('locked until the video is watched to the threshold, with the reason in words', async () => {
    await watched(89);
    const res = await learner.get(quizUrl());
    expect(res.body).toMatchObject({ locked: true, lockedReason: 'Watch at least 90% of the video to open the quiz.' });
    expect(res.body.questions).toHaveLength(5);
  });

  test('an SOP lesson is locked until its SOP is read; a lesson with both names both', async () => {
    const sopLesson = await createLesson(t.db, courseA, 'Read it', 'sop');
    const storedName = await addSop(t.db, 'lesson_version_id', sopLesson.versionId);
    await approveQuiz(t.db, sopLesson.versionId);
    await publish(t.db, sopLesson);
    expect((await learner.get(quizUrl(sopLesson))).body).toMatchObject({ locked: true, lockedReason: 'Read the SOP to open the quiz.' });
    await markFileRead(t.db, w.learner.id, storedName);
    expect((await learner.get(quizUrl(sopLesson))).body).toMatchObject({ locked: false, lockedReason: null });

    await addSop(t.db, 'lesson_version_id', lesson.versionId);
    await addSop(t.db, 'lesson_version_id', lesson.versionId);
    expect((await learner.get(quizUrl())).body.lockedReason).toBe('Watch at least 90% of the video and read the SOPs to open the quiz.');
  });
});

describe('taking the quiz: POST /api/learn/lessons/:id/quiz/attempts (Q7, Q8)', () => {
  test('refused while locked (409, locked) and nothing is stored', async () => {
    await watched(50);
    const res = await attempt(5);
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'Watch at least 90% of the video to open the quiz.', code: 'locked' });
    expect(await stored()).toHaveLength(0);
  });

  test(`${QUIZ_PASS_PERCENT}% passes: 4 of 5 right completes the lesson; a wrong answer gets the explanation only, never the right option`, async () => {
    await watched(90);
    const ids = await questionIds();
    const res = await attempt(4);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ scorePercent: 80, passed: true, bestScore: 80, attempts: 1, completed: true, passPercent: 80 });
    expect(res.body.courseProgress).toEqual({ completed: 1, total: 1, percent: 100 });
    expect(res.body.results).toEqual([
      ...ids.slice(0, 4).map((id) => ({ questionId: id, correct: true })),
      { questionId: ids[4], correct: false, explanation: 'Because 5.' },
    ]);
    expect(res.text).not.toMatch(/correctIndex|correct_index|Right \d/);
    const [row] = await stored();
    expect(row).toMatchObject({ user_id: w.learner.id, lesson_version_id: lesson.versionId, score_percent: 80, passed: 1 });
    expect(JSON.parse(row.answers)).toEqual(ids.map((id, i) => ({ questionId: id, choice: i < 4 ? 0 : 1 })));
    expect((await completions()).map((r) => r.lesson_version_id)).toEqual([lesson.versionId]);
  });

  test('below the pass mark (3 of 4 is 75%) the lesson stays unfinished, though the video was watched', async () => {
    const four = await videoLesson('Four', { quiz: 4 });
    await watched(100, four);
    const res = await attempt(3, learner, four);
    expect(res.body).toMatchObject({ scorePercent: 75, passed: false, bestScore: 75, completed: false });
    expect(await completions(four)).toHaveLength(0);
    expect((await learner.get(`/api/learn/lessons/${four.lessonId}`)).body.lesson).toMatchObject({ completed: false, hasQuiz: true });
  });

  test('no attempt ever tells the learner the right option (decision of 10 December): all wrong, some, all right', async () => {
    await watched(90);
    for (const right of [0, 2, 5]) {
      const res = await attempt(right);
      expect(res.status).toBe(201);
      expect(res.text).not.toMatch(/correctIndex|correct_index|Right \d/);
      for (const r of res.body.results) {
        expect(Object.keys(r).sort()).toEqual(r.correct ? ['correct', 'questionId'] : ['correct', 'explanation', 'questionId']);
      }
      expect(res.body.results.filter((r) => !r.correct)).toHaveLength(5 - right);
    }
  });

  test('the best score counts; retries are free and every attempt is stored', async () => {
    await watched(90);
    expect((await attempt(1)).body).toMatchObject({ scorePercent: 20, passed: false, bestScore: 20, completed: false });
    expect((await attempt(5)).body).toMatchObject({ scorePercent: 100, passed: true, bestScore: 100, completed: true });
    expect((await attempt(0)).body).toMatchObject({ scorePercent: 0, passed: false, bestScore: 100, attempts: 3, completed: true });
    for (let i = 0; i < 12; i += 1) expect((await attempt(2)).status).toBe(201);     // not throttled
    expect((await learner.get(quizUrl())).body).toMatchObject({ bestScore: 100, attempts: 15, passed: true, completed: true });
    expect(await stored()).toHaveLength(15);
  });

  test.each([
    ['no answers', () => undefined],
    ['one missing', async () => (await answers(5)).slice(1)],
    ['a question twice', async () => { const a = await answers(5); a[1] = { ...a[0] }; return a; }],
    ['a choice out of range', async () => { const a = await answers(5); a[0].choice = 4; return a; }],
    ['a choice that is not a number', async () => { const a = await answers(5); a[0].choice = '0'; return a; }],
    ['an unknown question', async () => { const a = await answers(5); a[0].questionId = 999999; return a; }],
    ['a real question of another lesson\'s quiz', async () => {
      const other = await videoLesson('Other');
      const a = await answers(5);
      a[0].questionId = (await questionIds(other))[0];
      return a;
    }],
    ['a question id sent as text', async () => { const a = await answers(5); a[0].questionId = String(a[0].questionId); return a; }],
    ['every question id sent as text', async () => (await answers(5)).map((a) => ({ ...a, questionId: String(a.questionId) }))],
  ])('400 for %s, and nothing is stored', async (_name, make) => {
    await watched(90);
    const res = await learner.post(attemptUrl(), { answers: await make() });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Answer every question once, choosing one of its four options.');
    expect(await stored()).toHaveLength(0);
  });
});

describe('a quiz that changed under the learner (409, changed)', () => {
  /** Publishes a version 2 of the lesson with its own approved quiz, as a lead would. */
  async function republish() {
    const v2 = (await q("INSERT INTO lesson_versions (lesson_id, version_no, title) VALUES (?, 2, 'Again')", [lesson.lessonId])).insertId;
    await addVideo(t.db, v2, lesson.assetId);
    await approveQuiz(t.db, v2, { count: 5 });
    await q("UPDATE lesson_versions SET status = 'archived' WHERE id = ?", [lesson.versionId]);
    await publish(t.db, { lessonId: lesson.lessonId, versionId: v2 });
    return v2;
  }

  test('a page still showing the old version\'s questions is told the quiz changed, and nothing is stored', async () => {
    await watched(90);
    const old = await answers(5);
    await republish();
    const res = await learner.post(attemptUrl(), { answers: old });
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'This quiz has changed. Reload it and answer the new questions.', code: 'changed' });
    expect(await stored()).toHaveLength(0);
  });

  test('a version published while the attempt was being marked: stored on the version answered, the answer is 409 changed', async () => {
    await watched(90);
    const given = await answers(5);
    let v2;
    // Publishes version 2 right after the attempt row is written, before the standing is read again.
    const racing = Object.create(t.db);
    racing.query = async (sql, params) => {
      const result = await t.db.query(sql, params);
      if (/^INSERT INTO quiz_attempts/.test(sql)) v2 = await republish();
      return result;
    };
    const result = await takeQuiz(racing, w.learner, String(lesson.lessonId), given, 90);
    expect(result).toEqual({ error: 'changed', message: 'This quiz has changed. Reload it and answer the new questions.' });
    const rows = await stored();
    expect(rows.map((r) => [r.lesson_version_id, r.score_percent])).toEqual([[lesson.versionId, 100]]);
    // The attempt counts for the version it was made on only.
    expect((await learner.get(quizUrl())).body).toMatchObject({ bestScore: null, attempts: 0, passed: false });
    expect(v2).toBeTruthy();
  });
});

describe('only the published version\'s approved quiz counts (Q5, Q6)', () => {
  test('a published version whose quiz is not approved: no quiz for the learner (404), and watching completes the lesson', async () => {
    await q("UPDATE quizzes SET status = 'draft' WHERE lesson_version_id = ?", [lesson.versionId]);
    await watched(90);
    expect((await learner.get(quizUrl())).status).toBe(404);
    expect((await attempt(5)).status).toBe(404);
    expect((await learner.get(`/api/learn/lessons/${lesson.lessonId}`)).body.lesson).toMatchObject({ completed: true, hasQuiz: false });
    expect(await stored()).toHaveLength(0);
  });

  test('a new draft\'s approved quiz is not the learner\'s: the published version without one is complete on watching', async () => {
    const plain = await videoLesson('Plain', { quiz: 0 });
    const draft = await q("INSERT INTO lesson_versions (lesson_id, version_no, title) VALUES (?, 2, 'Next')", [plain.lessonId]);
    await approveQuiz(t.db, draft.insertId);
    expect((await learner.get(quizUrl(plain))).status).toBe(404);
    await watched(90, plain);
    expect((await learner.get(`/api/learn/lessons/${plain.lessonId}`)).body.lesson).toMatchObject({ completed: true, hasQuiz: false });
    expect(await completions(plain)).toHaveLength(1);
  });

  test('attempts on an older version do not count for the version now published', async () => {
    await watched(90);
    await attempt(0);
    const v2 = await q("INSERT INTO lesson_versions (lesson_id, version_no, title) VALUES (?, 2, 'Again')", [lesson.lessonId]);
    await addVideo(t.db, v2.insertId, lesson.assetId);
    await approveQuiz(t.db, v2.insertId);
    await q("UPDATE lesson_versions SET status = 'archived' WHERE id = ?", [lesson.versionId]);
    await publish(t.db, { lessonId: lesson.lessonId, versionId: v2.insertId });
    expect((await learner.get(quizUrl())).body).toMatchObject({ locked: false, bestScore: null, attempts: 0 });
  });
});

describe('completed earlier stays completed (Q6)', () => {
  test('a lesson completed before a quiz existed stays complete when a new version with a quiz is published', async () => {
    const plain = await videoLesson('Plain', { quiz: 0 });
    await watched(90, plain);
    expect((await learner.get(`/api/learn/lessons/${plain.lessonId}`)).body.lesson.completed).toBe(true);   // stored here
    const v2 = (await q("INSERT INTO lesson_versions (lesson_id, version_no, title) VALUES (?, 2, 'With quiz')", [plain.lessonId])).insertId;
    await addVideo(t.db, v2, `${plain.assetId}_new`);
    await approveQuiz(t.db, v2);
    await q("UPDATE lesson_versions SET status = 'archived' WHERE id = ?", [plain.versionId]);
    await publish(t.db, { lessonId: plain.lessonId, versionId: v2 });

    expect((await learner.get(`/api/learn/lessons/${plain.lessonId}`)).body.lesson).toMatchObject({ completed: true, hasQuiz: true });
    // The quiz is there to practise, but the lesson is not taken back.
    expect((await learner.get(quizUrl(plain))).body).toMatchObject({ completed: true, passed: false, locked: true });
    const mine = (await learner.get('/api/progress/me')).body.courses.find((c) => c.id === courseA);
    expect(mine.progress).toMatchObject({ completed: 1 });
  });

  test('deleting an archived version takes its attempts with it, while the completion stays', async () => {
    await watched(90);
    await attempt(5);
    const v2 = (await q("INSERT INTO lesson_versions (lesson_id, version_no, title, status) VALUES (?, 2, 'Next', 'published')", [lesson.lessonId])).insertId;
    await addVideo(t.db, v2, lesson.assetId);
    await approveQuiz(t.db, v2);
    await q("UPDATE lesson_versions SET status = 'archived' WHERE id = ?", [lesson.versionId]);
    await q('UPDATE lessons SET published_version_id = ? WHERE id = ?', [v2, lesson.lessonId]);
    expect((await leadA.delete(`/api/lessons/${lesson.lessonId}/versions/${lesson.versionId}`, { confirm: true })).status).toBe(204);

    expect(await q('SELECT 1 FROM quiz_attempts WHERE lesson_version_id = ?', [lesson.versionId])).toHaveLength(0);
    expect(await q('SELECT 1 FROM quizzes WHERE lesson_version_id = ?', [lesson.versionId])).toHaveLength(0);
    expect((await completions()).map((r) => r.lesson_version_id)).toEqual([lesson.versionId]);
    expect((await learner.get(`/api/learn/lessons/${lesson.lessonId}`)).body.lesson.completed).toBe(true);
  });
});

describe('every screen agrees (judgeCourse)', () => {
  test('course page, dashboard, team cards and the lead\'s report give the same figures before and after passing', async () => {
    const second = await videoLesson('Second', { quiz: 0 });
    await watched(90, second);
    await watched(95);                                     // first lesson: watched, quiz not passed yet

    const lead = async () => (await leadA.get(`/api/progress/report?courseId=${courseA}`)).body;
    const check = async (completed, status) => {
      expect(await courseProgress()).toEqual({ completed, total: 2, percent: completed * 50 });
      const mine = (await learner.get('/api/progress/me')).body.courses.find((c) => c.id === courseA);
      expect(mine).toMatchObject({ progress: { completed, total: 2, percent: completed * 50 }, status });
      const row = JSON.stringify(await lead());
      expect(row).toContain(`"completed":${completed},"total":2`);
      expect((await learner.get('/api/progress/teams')).body.teams[w.teamA.id]).toMatchObject({ completed, total: 2 });
      // The admin's CSV: the learner's row shows the same count and the status in words.
      const csv = (await admin.get(`/api/progress/report.csv?courseId=${courseA}`).expect(200)).text.split('\r\n');
      const mineCsv = csv.filter((line) => line.includes(`"${w.learner.email}"`));
      expect(mineCsv).toHaveLength(1);
      expect(mineCsv[0]).toContain(`,"${completed}","2","${status === 'completed' ? 'Completed' : 'In progress'}",`);
    };
    await check(1, 'in_progress');
    const me = (await learner.get('/api/progress/me')).body;
    expect(me.resume).toMatchObject({ lessonId: lesson.lessonId });            // the lesson that waits for its quiz
    await attempt(4);
    await check(2, 'completed');
  });

  test('a quiz attempt counts as having started the course', async () => {
    const solo = await createCourse(t.db, w.teamA.id, 'Solo');
    const only = await videoLesson('Only', { courseId: solo });
    await watched(90, only);
    await attempt(1, learner, only);
    await q('DELETE FROM video_progress');
    const mine = (await learner.get('/api/progress/me')).body.courses.find((c) => c.id === solo);
    expect(mine).toMatchObject({ status: 'in_progress', started: true });
  });
});

describe('who may take the quiz (learner access rule, services/learning.js)', () => {
  test('a member of the team, its lead, an admin and a holder may; another team\'s learner and lead get 404', async () => {
    await assign(t.db, holder.id, courseA);
    for (const client of [learner, leadA, admin, holder]) {
      expect((await client.get(quizUrl())).status).toBe(200);
      expect((await client.post(attemptUrl(), { answers: await answers(5) })).status).toBe(409);   // found, but locked
    }
    for (const client of [outsider, leadB]) {
      expect((await client.get(quizUrl())).status).toBe(404);
      expect((await client.post(attemptUrl(), { answers: await answers(5) })).status).toBe(404);
    }
    expect(await stored()).toHaveLength(0);
  });

  test('a removed holding, an unpublished lesson, an inactive course and an unknown id answer 404', async () => {
    await assign(t.db, holder.id, courseA);
    await q('UPDATE assignments SET revoked_at = UTC_TIMESTAMP(3)');
    expect((await holder.get(quizUrl())).status).toBe(404);
    await watched(90);
    for (const id of ['999999', 'abc']) expect((await learner.get(`/api/learn/lessons/${id}/quiz`)).status).toBe(404);
    await q("UPDATE courses SET status = 'archived' WHERE id = ?", [courseA]);
    expect((await learner.get(quizUrl())).status).toBe(404);
    await q("UPDATE courses SET status = 'active' WHERE id = ?", [courseA]);
    await q('UPDATE lessons SET published_version_id = NULL WHERE id = ?', [lesson.lessonId]);
    expect((await learner.get(quizUrl())).status).toBe(404);
    expect((await attempt(5)).status).toBe(404);
  });

  test('signed out: 401; an attempt without the CSRF token: 403', async () => {
    expect((await request(t.app).get(quizUrl())).status).toBe(401);
    await watched(90);
    expect((await learner.agent.post(attemptUrl()).send({ answers: await answers(5) })).status).toBe(403);
    expect(await stored()).toHaveLength(0);
  });
});
