import { mkdir, mkdtemp, readdir, symlink, utimes, lutimes, writeFile, access, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanupHandler } from '../server/handlers/cleanup.js';
import { courseStates } from '../server/services/progress.js';
import { report, reportCsv } from '../server/services/reports.js';
import { materialsDir, uploadTmpDir } from '../server/storage.js';
import { createUser } from './helpers/accounts.js';
import { createTestApp } from './helpers/app.js';
import { approveQuiz, createCourse, createLesson, seedWorld } from './helpers/content.js';

const hooks = vi.hoisted(() => ({ unlink: null, lstat: null }));
vi.mock('node:fs/promises', async (orig) => {
  const real = await orig();
  return {
    ...real,
    unlink: (...a) => (hooks.unlink ?? real.unlink)(...a),
    lstat: (...a) => (hooks.lstat ?? real.lstat)(...a),
    realUnlink: real.unlink,
    realLstat: real.lstat,
  };
});

let t, w, versionId, lessonId;
beforeAll(async () => {
  t = await createTestApp();
  w = await seedWorld(t.db);
  ({ versionId, lessonId } = await createLesson(t.db, await createCourse(t.db, w.teamA.id)));
});
afterAll(async () => { await t?.drop(); });
beforeEach(async () => {
  hooks.unlink = null; hooks.lstat = null;
  vi.spyOn(console, 'log').mockImplementation(() => {});
  await t.db.query('DELETE FROM materials');
  await t.db.query('DELETE FROM sessions');
  await t.db.query('DELETE FROM jobs');
  await t.db.query('DELETE FROM webhook_events');
  await t.db.query('DELETE FROM rate_limits');
  await t.db.query('DELETE FROM auth_tokens');
  for (const table of ['escalations', 'coach_messages', 'coach_requests', 'checkpoint_answers', 'checkpoints']) await t.db.query(`DELETE FROM ${table}`);
});

const q = (sql, params) => t.db.query(sql, params);
const clean = () => cleanupHandler({ uploadDir: t.config.uploadDir })({}, { db: t.db });
const age = (file, days) => { const when = new Date(Date.now() - days * 86400_000); return utimes(file, when, when); };
const put = async (dir, name, days) => { const p = path.join(dir, name); await writeFile(p, 'x'); await age(p, days); return p; };
const empty = async (dir) => { for (const n of await readdir(dir)) await rm(path.join(dir, n), { force: true }); };
const names = async (dir) => (await readdir(dir)).sort();

describe('cleanup job: database rows', () => {
  test('removes expired sessions and keeps live ones', async () => {
    const user = await createUser(t.db);
    await q("INSERT INTO sessions (session_id, user_id, expires_at) VALUES (REPEAT('a', 64), ?, UTC_TIMESTAMP(3) - INTERVAL 1 HOUR), (REPEAT('b', 64), ?, UTC_TIMESTAMP(3) + INTERVAL 1 HOUR)", [user.id, user.id]);
    await clean();
    expect((await q('SELECT session_id FROM sessions')).map((r) => r.session_id[0])).toEqual(['b']);
  });

  test('removes used or expired tokens only after 30 days, and never a live one', async () => {
    const user = await createUser(t.db, { status: 'invited' });
    const row = (hash, used, expires, createdDaysAgo) =>
      q(`INSERT INTO auth_tokens (user_id, type, token_hash, expires_at, used_at, created_at) VALUES (?, 'invite', ?, UTC_TIMESTAMP(3) + INTERVAL ? HOUR,
         ${used ? 'UTC_TIMESTAMP(3)' : 'NULL'}, UTC_TIMESTAMP(3) - INTERVAL ? DAY)`, [user.id, hash.repeat(64), expires, createdDaysAgo]);
    await row('1', true, 24, 40);          // used, old: removed
    await row('2', false, -1, 40);         // expired, old: removed
    await row('3', true, 24, 5);           // used, recent: kept (for the audit trail)
    await row('4', false, 24, 40);         // still live: kept
    await clean();
    expect((await q('SELECT token_hash FROM auth_tokens')).map((r) => r.token_hash[0]).sort()).toEqual(['3', '4']);
  });

  test('removes rate-limit windows older than a day', async () => {
    await q("INSERT INTO rate_limits (limit_key, window_start, request_count) VALUES ('old', UTC_TIMESTAMP(3) - INTERVAL 3 DAY, 1), ('new', UTC_TIMESTAMP(3), 1)");
    await clean();
    expect((await q('SELECT limit_key FROM rate_limits')).map((r) => r.limit_key)).toEqual(['new']);
  });

  test('keeps finished jobs for 7 days and failed ones for 30', async () => {
    const job = (status, days) => q('INSERT INTO jobs (type, status, created_at) VALUES (?, ?, UTC_TIMESTAMP(3) - INTERVAL ? DAY)', [`t_${status}_${days}`, status, days]);
    for (const [s, d] of [['done', 8], ['done', 2], ['failed', 31], ['failed', 10], ['queued', 90]]) await job(s, d);
    await clean();
    expect((await q('SELECT type FROM jobs ORDER BY type')).map((r) => r.type)).toEqual(['t_done_2', 't_failed_10', 't_queued_90']);
  });

  test('removes Mux event IDs older than 30 days', async () => {
    await q("INSERT INTO webhook_events (provider, event_id, received_at) VALUES ('mux', 'old', UTC_TIMESTAMP(3) - INTERVAL 40 DAY), ('mux', 'new', UTC_TIMESTAMP(3))");
    await clean();
    expect((await q('SELECT event_id FROM webhook_events')).map((r) => r.event_id)).toEqual(['new']);
  });

  test('running it again changes nothing more', async () => {
    await clean();
    await expect(clean()).resolves.toBeUndefined();
  });
});

describe('cleanup job: 12-month retention of coach chat and checkpoint answers (spec section 15)', () => {
  const ago = (months, extraDays = 0) => `UTC_TIMESTAMP(3) - INTERVAL ${months} MONTH - INTERVAL ${extraDays} DAY`;
  const message = async (role, when, questionId = null) => (await q(
    `INSERT INTO coach_messages (user_id, lesson_id, lesson_version_id, role, question_id, content, created_at) VALUES (?, ?, ?, ?, ?, 'x', ${when})`,
    [w.learner.id, lessonId, versionId, role, questionId])).insertId;
  const pair = async (when) => { const asked = await message('learner', when); return { asked, answered: await message('coach', when, asked) }; };
  const checkpoint = async () => (await q(
    "INSERT INTO checkpoints (lesson_version_id, video_seconds, question, expected_answer, source_refs, status) VALUES (?, 60, 'Q?', 'A.', '[]', 'approved')", [versionId])).insertId;
  const answer = async (checkpointId, status, when, userId = w.learner.id) => (await q(
    `INSERT INTO checkpoint_answers (checkpoint_id, user_id, answer, status, pending_key, created_at) VALUES (?, ?, 'x', ?, ?, ${when})`,
    [checkpointId, userId, status, status === 'pending' ? checkpointId : null])).insertId;

  test('deletes coach messages older than 12 months, both turns of a pair; an escalation keeps its own copy', async () => {
    const old = await pair(ago(12, 1));
    const recent = await pair(ago(11, 25));
    const esc = await q(
      "INSERT INTO escalations (user_id, lesson_id, lesson_version_id, message_id, type, question, answer) VALUES (?, ?, ?, ?, 'uncovered', 'Q', 'A')",
      [w.learner.id, lessonId, versionId, old.answered]);
    await clean();
    expect((await q('SELECT id FROM coach_messages ORDER BY id')).map((r) => r.id)).toEqual([recent.asked, recent.answered]);
    expect((await q('SELECT message_id, question FROM escalations WHERE id = ?', [esc.insertId]))[0]).toEqual({ message_id: null, question: 'Q' });
  });

  test('deletes escalations closed or answered more than 12 months ago; open ones and newer ones stay', async () => {
    const esc = async (status, replied, closed) => (await q(
      `INSERT INTO escalations (user_id, lesson_id, type, question, answer, status, replied_at, closed_at, created_at)
       VALUES (?, ?, 'uncovered', 'Q', 'A', ?, ${replied ?? 'NULL'}, ${closed ?? 'NULL'}, ${ago(24)})`, [w.learner.id, lessonId, status])).insertId;
    await esc('closed', null, ago(12, 1));                     // removed
    await esc('answered', ago(12, 1), null);                   // removed
    const open = await esc('open', null, null);                // kept: still waiting for a reply
    const closedRecently = await esc('closed', null, ago(1));
    const answeredRecently = await esc('answered', ago(1), null);
    await clean();
    expect((await q('SELECT id FROM escalations ORDER BY id')).map((r) => r.id)).toEqual([open, closedRecently, answeredRecently]);
  });

  test('deletes coach_requests days older than 12 months', async () => {
    await q(`INSERT INTO coach_requests (user_id, day, used) VALUES (?, DATE(${ago(12, 2)}), 3), (?, UTC_DATE(), 1), (?, DATE(${ago(11)}), 2)`,
      [w.learner.id, w.learner.id, w.leadA.id]);
    await clean();
    expect((await q('SELECT used FROM coach_requests ORDER BY used')).map((r) => r.used)).toEqual([1, 2]);
  });

  test('deletes assessed and failed checkpoint answers older than 12 months; newer ones and pending ones stay', async () => {
    const c1 = await checkpoint();
    const c2 = await checkpoint();
    await answer(c1, 'assessed', ago(12, 1));
    await answer(c1, 'failed', ago(12, 1));
    const recent = await answer(c1, 'assessed', ago(11));
    const pending = await answer(c2, 'pending', ago(12, 1));
    await q("INSERT INTO jobs (type, payload) VALUES ('assess_checkpoint', ?)", [JSON.stringify({ answerId: pending })]);   // still being looked at
    await clean();
    expect((await q('SELECT id FROM checkpoint_answers ORDER BY id')).map((r) => r.id)).toEqual([recent, pending]);
  });

  test('counts each purge in the log line', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await pair(ago(13));
    await clean();
    expect(log.mock.calls.at(-1).join(' ')).toMatch(/coachMessages 2.*escalations 0.*coachRequests 0.*answers 0.*stuckAnswers 0/);
  });
});

describe('cleanup job: quiz attempts 3 months after the course was fully completed (spec section 15, FR-PRG-02, FR-PRG-04)', () => {
  const ago = (months, extraDays = 0) => `UTC_TIMESTAMP(3) - INTERVAL ${months} MONTH - INTERVAL ${extraDays} DAY`;
  /** A published lesson whose published version has an approved quiz. */
  const published = async (courseId, { required = true } = {}) => {
    const lesson = await createLesson(t.db, courseId);
    await q("UPDATE lesson_versions SET status = 'published', published_at = UTC_TIMESTAMP(3) WHERE id = ?", [lesson.versionId]);
    await q('UPDATE lessons SET published_version_id = ?, is_required = ? WHERE id = ?', [lesson.versionId, required ? 1 : 0, lesson.lessonId]);
    await approveQuiz(t.db, lesson.versionId);
    return lesson;
  };
  const attempt = async (userId, lesson, score = 100) => (await q(
    `INSERT INTO quiz_attempts (user_id, lesson_version_id, score_percent, passed, answers, created_at) VALUES (?, ?, ?, ?, '[]', ${ago(6)})`,
    [userId, lesson.versionId, score, score >= 80 ? 1 : 0])).insertId;
  const complete = (userId, lesson, when) =>
    q(`INSERT INTO lesson_progress (user_id, lesson_id, lesson_version_id, completed_at) VALUES (?, ?, ?, ${when})`, [userId, lesson.lessonId, lesson.versionId]);
  const attemptsOf = async (userId) => (await q('SELECT id FROM quiz_attempts WHERE user_id = ? ORDER BY id', [userId])).map((r) => r.id);

  beforeEach(async () => {
    await q('DELETE FROM quiz_attempts');
    await q('DELETE FROM lesson_progress');
  });

  test('deletes every quiz attempt on the course 3 months after it was fully completed; completions stay, so the course stays complete', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const course = await createCourse(t.db, w.teamA.id, 'Done long ago');
    const [one, two, extra] = [await published(course), await published(course), await published(course, { required: false })];
    await createLesson(t.db, course, 'Still a draft');               // a lesson with no published version is not asked for
    for (const lesson of [one, two, extra]) await attempt(w.learner.id, lesson);
    await attempt(w.learner.id, one, 40);                            // a failed try first, then a pass
    await complete(w.learner.id, one, ago(5));
    await complete(w.learner.id, two, ago(3, 1));                    // the course was fully complete from here
    await clean();
    expect(await attemptsOf(w.learner.id)).toEqual([]);
    expect((await q('SELECT COUNT(*) AS n FROM lesson_progress WHERE user_id = ?', [w.learner.id]))[0].n).toBe(2);
    const after = await courseStates(t.db, w.learner.id, course, 90);
    expect(after.progress).toEqual({ completed: 2, total: 2, percent: 100 });
    expect(after.lessons.get(one.lessonId)).toMatchObject({ completed: true, recorded: true, quizBest: null, quizAttempts: 0 });
    expect(log.mock.calls.at(-1).join(' ')).toMatch(/quizAttempts 4\b/);
  });

  test('keeps the attempts while the full completion is less than 3 months old (the latest required lesson counts)', async () => {
    const course = await createCourse(t.db, w.teamA.id, 'Done recently');
    const [one, two] = [await published(course), await published(course)];
    await attempt(w.learner.id, one); await attempt(w.learner.id, two);
    await complete(w.learner.id, one, ago(8));
    await complete(w.learner.id, two, ago(2));
    await clean();
    expect(await attemptsOf(w.learner.id)).toHaveLength(2);
  });

  test('keeps the attempts while a required lesson is not complete, however old the rest are', async () => {
    const course = await createCourse(t.db, w.teamA.id, 'Half done');
    const [one, two] = [await published(course), await published(course)];
    await attempt(w.learner.id, one); await attempt(w.learner.id, two, 50);
    await complete(w.learner.id, one, ago(10));
    await clean();
    expect(await attemptsOf(w.learner.id)).toHaveLength(2);
  });

  test('keeps the attempts when a required lesson added later took the full completion away', async () => {
    const course = await createCourse(t.db, w.teamA.id, 'Grew');
    const one = await published(course);
    await attempt(w.learner.id, one);
    await complete(w.learner.id, one, ago(6));
    await published(course);                                         // new required lesson, not done yet
    await clean();
    expect(await attemptsOf(w.learner.id)).toHaveLength(1);
  });

  test("only the person who completed the course loses attempts, and only on that course", async () => {
    const done = await createCourse(t.db, w.teamA.id, 'Done');
    const other = await createCourse(t.db, w.teamA.id, 'Other');
    const lesson = await published(done);
    const otherLesson = await published(other);
    await complete(w.learner.id, lesson, ago(4));
    await attempt(w.learner.id, lesson);
    const keptOtherCourse = await attempt(w.learner.id, otherLesson);   // other course, not complete
    const keptOtherPerson = await attempt(w.leadA.id, lesson, 60);      // another person, course not complete for them
    await clean();
    expect(await attemptsOf(w.learner.id)).toEqual([keptOtherCourse]);
    expect(await attemptsOf(w.leadA.id)).toEqual([keptOtherPerson]);
  });

  test('a course with only optional lessons is never purged', async () => {
    const course = await createCourse(t.db, w.teamA.id, 'Optional only');
    const lesson = await published(course, { required: false });
    await attempt(w.learner.id, lesson);
    await complete(w.learner.id, lesson, ago(6));
    await clean();
    expect(await attemptsOf(w.learner.id)).toHaveLength(1);
  });

  test('a required lesson unpublished after the rest were completed makes the course complete; the clock is the latest stored completion', async () => {
    const course = await createCourse(t.db, w.teamA.id, 'Shrank');
    const [done, dropped] = [await published(course), await published(course)];
    await attempt(w.learner.id, done); await attempt(w.learner.id, dropped, 40);
    await complete(w.learner.id, done, ago(4));
    await clean();
    expect(await attemptsOf(w.learner.id)).toHaveLength(2);           // not complete yet
    await q("UPDATE lesson_versions SET status = 'archived' WHERE id = ?", [dropped.versionId]);
    await q('UPDATE lessons SET published_version_id = NULL WHERE id = ?', [dropped.lessonId]);
    await clean();
    expect(await attemptsOf(w.learner.id)).toEqual([]);               // complete now, last completion 4 months ago
  });

  test('switching lessons between required and optional changes what must be complete', async () => {
    const course = await createCourse(t.db, w.teamA.id, 'Switched');
    const [done, other] = [await published(course), await published(course)];
    await attempt(w.learner.id, done);
    await complete(w.learner.id, done, ago(4));
    await clean();
    expect(await attemptsOf(w.learner.id)).toHaveLength(1);           // the other required lesson is not done
    await q('UPDATE lessons SET is_required = 0 WHERE id = ?', [other.lessonId]);
    await clean();
    expect(await attemptsOf(w.learner.id)).toEqual([]);               // made optional: the course is complete

    const course2 = await createCourse(t.db, w.teamA.id, 'Switched back');
    const [done2, extra] = [await published(course2), await published(course2, { required: false })];
    await attempt(w.learner.id, done2);
    await complete(w.learner.id, done2, ago(4));
    await q('UPDATE lessons SET is_required = 1 WHERE id = ?', [extra.lessonId]);   // made required, not done
    await clean();
    expect(await attemptsOf(w.learner.id)).toHaveLength(1);
  });

  test('a completion stored on an older version counts, and attempts on both versions go', async () => {
    const course = await createCourse(t.db, w.teamA.id, 'Revised');
    const old = await published(course);
    await attempt(w.learner.id, old);
    await complete(w.learner.id, old, ago(5));
    const v2 = (await q("INSERT INTO lesson_versions (lesson_id, version_no, title, status, published_at) VALUES (?, 2, 'v2', 'published', UTC_TIMESTAMP(3))",
      [old.lessonId])).insertId;
    await q("UPDATE lesson_versions SET status = 'archived' WHERE id = ?", [old.versionId]);
    await q('UPDATE lessons SET published_version_id = ? WHERE id = ?', [v2, old.lessonId]);
    await approveQuiz(t.db, v2);
    await attempt(w.learner.id, { versionId: v2 }, 30);
    await clean();
    expect(await attemptsOf(w.learner.id)).toEqual([]);
    expect((await courseStates(t.db, w.learner.id, course, 90)).progress).toEqual({ completed: 1, total: 1, percent: 100 });
  });

  test('a required lesson with nothing to watch, read or quiz is never stored, so its course is never purged', async () => {
    const course = await createCourse(t.db, w.teamA.id, 'Has an empty lesson');
    const done = await published(course);
    const empty = await createLesson(t.db, course, 'Empty');
    await q("UPDATE lesson_versions SET status = 'published' WHERE id = ?", [empty.versionId]);
    await q('UPDATE lessons SET published_version_id = ? WHERE id = ?', [empty.versionId, empty.lessonId]);
    await attempt(w.learner.id, done);
    await complete(w.learner.id, done, ago(6));
    expect((await courseStates(t.db, w.learner.id, course, 90)).progress).toEqual({ completed: 2, total: 2, percent: 100 });
    await clean();
    expect(await attemptsOf(w.learner.id)).toHaveLength(1);
  });

  test('after the purge the report counts the lesson as completed earlier, without failing', async () => {
    const course = await createCourse(t.db, w.teamA.id, 'Reported');
    const lesson = await published(course);
    await attempt(w.learner.id, lesson, 90);
    await complete(w.learner.id, lesson, ago(4));
    await clean();
    const admin = { id: w.admin.id, role: 'admin' };
    const { people } = await report(t.db, admin, { courseId: course }, 90);
    const row = people.find((p) => p.id === w.learner.id).courses[0];
    expect(row).toMatchObject({ status: 'completed', progress: { completed: 1, total: 1, percent: 100 }, quiz: { passed: 0, required: 0, average: null } });
    expect(row.quiz.lessons[0]).toMatchObject({ result: 'not_needed', best: null, attempts: 0 });
    const csv = await reportCsv(t.db, admin, { courseId: course }, 90);
    expect(csv.split('\r\n').find((line) => line.includes('"Reported"'))).toMatch(/"Completed","","0","0",""$/);
  });
});

describe('cleanup job: checkpoint answers stuck as pending (C5)', () => {
  const checkpoint = async () => (await q(
    "INSERT INTO checkpoints (lesson_version_id, video_seconds, question, expected_answer, source_refs, status) VALUES (?, 60, 'Q?', 'A.', '[]', 'approved')", [versionId])).insertId;
  const pending = async (checkpointId, hoursAgo) => (await q(
    "INSERT INTO checkpoint_answers (checkpoint_id, user_id, answer, status, pending_key, created_at) VALUES (?, ?, 'x', 'pending', ?, UTC_TIMESTAMP(3) - INTERVAL ? HOUR)",
    [checkpointId, w.learner.id, checkpointId, hoursAgo])).insertId;
  const job = (answerId, status, type = 'assess_checkpoint') => q('INSERT INTO jobs (type, status, payload) VALUES (?, ?, ?)', [type, status, JSON.stringify({ answerId })]);
  const row = async (id) => (await q('SELECT status, pending_key FROM checkpoint_answers WHERE id = ?', [id]))[0];

  test('an answer pending more than a day with no waiting or running job fails, frees its checkpoint and gives the request back', async () => {
    const [c1, c2, c3, c4, c5] = [await checkpoint(), await checkpoint(), await checkpoint(), await checkpoint(), await checkpoint()];
    const given = await pending(c1, 30);
    await job(given, 'failed');                                 // the worker gave up on it
    const orphan = await pending(c2, 30);                       // no job at all
    const waiting = await pending(c3, 30);
    await job(waiting, 'queued');                               // waiting for the budget: kept
    const running = await pending(c4, 30);
    await job(running, 'running');
    const young = await pending(c5, 2);                         // less than a day: kept
    await job(young, 'failed');
    await job(orphan, 'queued', 'draft_checkpoints');           // another type naming the same id does not count
    // The answers' day had 5 requests used; the two abandoned answers give back 2, leaving 3.
    await q('INSERT INTO coach_requests (user_id, day, used) VALUES (?, DATE(UTC_TIMESTAMP(3) - INTERVAL 30 HOUR), 5)', [w.learner.id]);
    await clean();
    expect(await row(given)).toEqual({ status: 'failed', pending_key: null });
    expect(await row(orphan)).toEqual({ status: 'failed', pending_key: null });
    for (const id of [waiting, running, young]) expect((await row(id)).status).toBe('pending');
    expect((await q('SELECT used FROM coach_requests WHERE user_id = ?', [w.learner.id]))[0].used).toBe(3);
    await clean();                                              // nothing given back twice
    expect((await q('SELECT used FROM coach_requests WHERE user_id = ?', [w.learner.id]))[0].used).toBe(3);
  });
});

describe('cleanup job: files (spec section 8: delete a file only when no version refers to it)', () => {
  test('deletes an old file no material refers to, and keeps referenced, young and foreign files', async () => {
    const dir = await materialsDir(t.config.uploadDir);
    const referenced = `${'1'.repeat(32)}.pdf`;
    await put(dir, referenced, 10);
    await q("INSERT INTO materials (lesson_version_id, type, stored_name, original_name, mime, size, position, status) VALUES (?, 'sop', ?, 'a.pdf', 'application/pdf', 1, 1, 'ready')", [versionId, referenced]);
    await put(dir, `${'2'.repeat(32)}.pdf`, 10);       // orphan and old: removed
    await put(dir, `${'3'.repeat(32)}.pdf`, 0);        // orphan but young (an upload may be mid-way): kept
    await put(dir, 'not-ours.txt', 10);                // does not look like a stored file: left alone
    await clean();
    expect(await names(dir)).toEqual(['not-ours.txt', referenced, `${'3'.repeat(32)}.pdf`].sort());
  });

  test('a file that two versions share is kept while either row remains', async () => {
    const dir = await materialsDir(t.config.uploadDir);
    const name = `${'4'.repeat(32)}.png`;
    await put(dir, name, 10);
    await q("INSERT INTO materials (lesson_version_id, type, stored_name, original_name, mime, size, position, status) VALUES (?, 'screenshot', ?, 'a.png', 'image/png', 1, 1, 'ready')", [versionId, name]);
    await clean();
    expect(await names(dir)).toContain(name);
  });

  test('clears old leftovers in the temporary upload folder', async () => {
    const tmp = await uploadTmpDir(t.config.uploadDir);
    await put(tmp, 'old-partial', 3);
    await put(tmp, 'fresh-partial', 0);
    await clean();
    expect(await names(tmp)).toEqual(['fresh-partial']);
  });

  test('never touches the storage marker or other folders in the upload directory', async () => {
    const root = t.config.uploadDir;
    await mkdir(path.join(root, 'dev-mail'), { recursive: true });
    await put(root, '.storage-marker', 100);
    await put(path.join(root, 'dev-mail'), 'old-mail.txt', 100);
    await clean();
    expect(await names(root)).toContain('.storage-marker');
    expect(await names(path.join(root, 'dev-mail'))).toContain('old-mail.txt');
  });

  test('a missing materials or tmp folder is not an error', async () => {
    const bare = await createTestApp();
    await expect(cleanupHandler({ uploadDir: bare.config.uploadDir })({}, { db: bare.db })).resolves.toBeUndefined();
    await bare.drop();
  });
});

describe('cleanup job: one bad file does not stop the sweep', () => {
  const errorWith = (code) => Object.assign(new Error(code), { code });

  test('a file that cannot be removed (EPERM) is counted, the rest and tmp are still swept, and one line is logged', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const dir = await materialsDir(t.config.uploadDir);
    const tmp = await uploadTmpDir(t.config.uploadDir);
    await empty(dir); await empty(tmp);
    const stuck = `${'a'.repeat(32)}.pdf`;
    await put(dir, stuck, 10);
    await put(dir, `${'b'.repeat(32)}.pdf`, 10);
    await put(dir, `${'c'.repeat(32)}.pdf`, 10);
    await put(tmp, 'old-partial', 3);
    const { unlink } = await vi.importActual('node:fs/promises');
    hooks.unlink = (p) => (p.includes(stuck) ? Promise.reject(errorWith('EPERM')) : unlink(p));
    await clean();
    expect(await names(dir)).toEqual([stuck]);
    expect(await names(tmp)).toEqual([]);
    const lines = log.mock.calls.map((c) => c.join(' '));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/failed 1\b/);
    expect(lines[0]).not.toContain('a'.repeat(32));
  });

  test('a file that vanishes between listing and stat does not stop the run', async () => {
    const dir = await materialsDir(t.config.uploadDir);
    await empty(dir);
    const gone = `${'d'.repeat(32)}.pdf`;
    await put(dir, gone, 10);
    await put(dir, `${'e'.repeat(32)}.pdf`, 10);
    const { lstat } = await vi.importActual('node:fs/promises');
    hooks.lstat = (p) => (p.includes(gone) ? Promise.reject(errorWith('ENOENT')) : lstat(p));
    await expect(clean()).resolves.toBeUndefined();
    expect(await names(dir)).toEqual([gone]);
  });

  test('materials being a regular file instead of a folder does not throw, and tmp is still swept', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const bare = await createTestApp();
    await writeFile(path.join(bare.config.uploadDir, 'materials'), 'x');
    const tmp = await uploadTmpDir(bare.config.uploadDir);
    await put(tmp, 'old-partial', 3);
    await expect(cleanupHandler({ uploadDir: bare.config.uploadDir })({}, { db: bare.db })).resolves.toBeUndefined();
    expect(await names(tmp)).toEqual([]);
    expect(log.mock.calls.map((c) => c.join(' ')).join(' ')).toMatch(/failed 1\b/);
    await bare.drop();
  });

  test('a symlink named like a stored file is neither followed nor removed', async (ctx) => {
    const dir = await materialsDir(t.config.uploadDir);
    const outside = await mkdtemp(path.join(os.tmpdir(), 'ith-outside-'));
    const target = await put(outside, 'precious.txt', 10);
    const link = path.join(dir, `${'f'.repeat(32)}.txt`);
    try { await symlink(target, link); } catch (err) { if (err.code === 'EPERM' || err.code === 'EACCES') return ctx.skip(); throw err; }
    await lutimes(link, new Date(Date.now() - 10 * 86400_000), new Date(Date.now() - 10 * 86400_000));
    await clean();
    await expect(access(target)).resolves.toBeUndefined();
    expect(await names(dir)).toContain(`${'f'.repeat(32)}.txt`);
  });
});

describe('cleanup job: logging', () => {
  test('writes one line of counts and nothing identifying', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const dir = await materialsDir(t.config.uploadDir);
    await put(dir, `${'5'.repeat(32)}.txt`, 10);
    await clean();
    const lines = log.mock.calls.map((c) => c.join(' '));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^\[cleanup\]/);
    expect(lines[0]).not.toContain('5'.repeat(32));
  });
});
