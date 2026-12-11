import { afterAll, beforeAll, expect, test } from 'vitest';
import { courseStates, progressFor, recordMany } from '../server/services/progress.js';
import { createUser } from './helpers/accounts.js';
import { createTestApp } from './helpers/app.js';
import { approveQuiz, createCourse, createLesson, seedWorld } from './helpers/content.js';
import { addSop, addVideo, markFileRead, publish, watch } from './helpers/training.js';

let t, w, courseA, courseB, people, filmedLesson;

beforeAll(async () => {
  t = await createTestApp();
  w = await seedWorld(t.db);
  courseA = await createCourse(t.db, w.teamA.id, 'A');
  courseB = await createCourse(t.db, w.teamB.id, 'B');
  const filmed = await createLesson(t.db, courseA, 'Filmed');
  await addVideo(t.db, filmed.versionId, 'as_one');
  await approveQuiz(t.db, filmed.versionId, { count: 5 });          // the quiz takes part in the rule (Q6)
  await publish(t.db, filmed);
  const read = await createLesson(t.db, courseA, 'Read');
  const ownSop = await addSop(t.db, 'lesson_version_id', read.versionId);
  await publish(t.db, read);
  people = [];
  for (let i = 0; i < 4; i += 1) people.push(await createUser(t.db));
  await watch(t.db, people[1].id, 'as_one', 95);
  await markFileRead(t.db, people[2].id, ownSop);
  await watch(t.db, people[3].id, 'as_one', 100);
  await markFileRead(t.db, people[3].id, ownSop);
  const attempt = (person, score) => t.db.query(
    "INSERT INTO quiz_attempts (user_id, lesson_version_id, score_percent, passed, answers) VALUES (?, ?, ?, ?, '[]')",
    [person.id, filmed.versionId, score, score >= 80 ? 1 : 0]);
  await attempt(people[1], 40);                                       // watched, but the quiz is not passed
  await attempt(people[1], 60);
  await attempt(people[3], 20);
  await attempt(people[3], 100);
  filmedLesson = filmed.lessonId;
});
afterAll(async () => { await t?.drop(); });

const pairs = () => people.flatMap((p) => [courseA, courseB].map((courseId) => ({ userId: p.id, courseId })));

test('many people at once get what each would get alone (FR-PRG-03)', async () => {
  const bulk = await progressFor(t.db, pairs(), 90);
  expect(bulk.size).toBe(8);
  for (const { userId, courseId } of pairs()) {
    expect(bulk.get(`${userId}:${courseId}`)).toEqual(await courseStates(t.db, userId, courseId, 90));
  }
  expect(bulk.get(`${people[3].id}:${courseA}`).progress).toEqual({ completed: 2, total: 2, percent: 100 });
  expect(bulk.get(`${people[0].id}:${courseA}`).progress).toEqual({ completed: 0, total: 2, percent: 0 });
  expect(bulk.get(`${people[0].id}:${courseB}`).progress).toEqual({ completed: 0, total: 0, percent: null });
  // Quiz facts: the best attempt and the count, per person, the same in bulk as alone.
  expect(bulk.get(`${people[1].id}:${courseA}`).lessons.get(filmedLesson)).toMatchObject({ quizBest: 60, quizAttempts: 2, quizPassed: false, completed: false });
  expect(bulk.get(`${people[3].id}:${courseA}`).lessons.get(filmedLesson)).toMatchObject({ quizBest: 100, quizAttempts: 2, quizPassed: true, completed: true });
  expect(bulk.get(`${people[0].id}:${courseA}`).lessons.get(filmedLesson)).toMatchObject({ quizBest: null, quizAttempts: 0, quizPassed: false });
});

test('the number of queries does not grow with people or courses', async () => {
  let count = 0;
  const counting = { ...t.db, query: (...args) => { count += 1; return t.db.query(...args); } };
  await progressFor(counting, pairs().slice(0, 1), 90);
  const one = count;
  count = 0;
  await progressFor(counting, pairs(), 90);
  expect(count).toBe(one);
});

test('reading a report stores nothing; recording stores what is met now (N7)', async () => {
  const rows = () => t.db.query('SELECT lesson_id FROM lesson_progress WHERE user_id = ?', [people[3].id]);
  await progressFor(t.db, pairs(), 90);
  expect(await rows()).toHaveLength(0);
  const result = await recordMany(t.db, people[3].id, [courseA, courseB], 90);
  expect(result.get(courseA).progress.completed).toBe(2);
  expect(await rows()).toHaveLength(2);
});

test('courses asked for together keep their own lessons, SOPs and completions (FR-PRG-02)', async () => {
  const courseC = await createCourse(t.db, w.teamB.id, 'C');
  const kept = await createLesson(t.db, courseC, 'Kept');
  await addSop(t.db, 'lesson_version_id', kept.versionId);
  await publish(t.db, kept);
  const open = await createLesson(t.db, courseC, 'Open');
  await addSop(t.db, 'lesson_version_id', open.versionId);
  await publish(t.db, open);
  const [, , , finished] = people;
  const person = await createUser(t.db);
  await t.db.query('INSERT INTO lesson_progress (user_id, lesson_id, lesson_version_id) VALUES (?, ?, ?)', [person.id, kept.lessonId, kept.versionId]);

  const bulk = await progressFor(t.db, [finished, person].flatMap((p) => [courseA, courseC].map((courseId) => ({ userId: p.id, courseId }))), 90);

  // One person's completion is not another's, and course C's SOPs are not asked of course A.
  expect(bulk.get(`${person.id}:${courseC}`).progress).toEqual({ completed: 1, total: 2, percent: 50 });
  expect(bulk.get(`${finished.id}:${courseC}`).progress).toEqual({ completed: 0, total: 2, percent: 0 });
  expect(bulk.get(`${finished.id}:${courseA}`).progress).toEqual({ completed: 2, total: 2, percent: 100 });
  expect(bulk.get(`${finished.id}:${courseC}`).lessons.get(open.lessonId)).toMatchObject({ sopsRead: 0, sopsTotal: 1 });
});
