import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { courseStates } from '../server/services/progress.js';
import { overview, report, teamProgress } from '../server/services/reports.js';
import { addMember, createTeam, createUser, signedIn } from './helpers/accounts.js';
import { createTestApp } from './helpers/app.js';
import { approveQuiz, createCourse, createLesson, seedWorld } from './helpers/content.js';
import { addVideo, assign, day, publish, watch } from './helpers/training.js';

let t, w, admin, learner, leadA, leadB;
let invited, gone, outsider, memberB;
const q = (sql, params) => t.db.query(sql, params);
let n = 0;

/** A published course with one video lesson per title. */
async function course(teamId, title, lessons = ['One']) {
  const id = await createCourse(t.db, teamId, title);
  const made = [];
  for (const name of lessons) {
    n += 1;
    const lesson = await createLesson(t.db, id, name);
    await addVideo(t.db, lesson.versionId, `as_${n}`);
    await publish(t.db, lesson);
    made.push({ ...lesson, assetId: `as_${n}` });
  }
  return { id, lessons: made };
}

const get = async (client, url) => (await client.get(url).expect(200)).body;
const reportFor = (client, query = '') => get(client, `/api/progress/report${query}`);
const overviewFor = (client) => get(client, '/api/progress/overview');
const teamsFor = async (client) => (await get(client, '/api/progress/teams')).teams;

/** "person: course" for every row of a report, sorted. */
const rows = (body) => body.people.flatMap((p) => p.courses.map((c) => `${p.name}: ${c.title}`)).sort();
const summary = (people, enrolments, completed, overdue, percent) => ({ people, enrolments, completed, overdue, percent });
const NO_QUIZ = { passed: 0, required: 0, average: null, lessons: [] };

async function named(user, name) {
  await q('UPDATE users SET name = ? WHERE id = ?', [name, user.id]);
  return Object.assign(user, { name });
}

beforeAll(async () => {
  t = await createTestApp();
  w = await seedWorld(t.db);
  await named(w.admin, 'Ada Admin');
  await named(w.leadA, 'Alan Lead');
  await named(w.leadB, 'Bea Lead');
  await named(w.learner, 'Lena Learner');
  await q("UPDATE teams SET name = 'Accounts' WHERE id = ?", [w.teamA.id]);
  await q("UPDATE teams SET name = 'Builders' WHERE id = ?", [w.teamB.id]);
  // An invited person has no name yet, so their email stands in for it.
  invited = await createUser(t.db, { email: 'ivy.invited@example.com', status: 'invited' });
  gone = await createUser(t.db, { email: 'dee.gone@example.com', name: 'Dee Gone', status: 'deactivated' });
  outsider = await createUser(t.db, { email: 'otto@elsewhere.example', name: 'Otto Outsider' });
  memberB = await createUser(t.db, { email: 'ben@example.com', name: 'Ben Member' });
  await addMember(t.db, w.teamA.id, invited.id);
  await addMember(t.db, w.teamA.id, gone.id);
  await addMember(t.db, w.teamB.id, memberB.id);
  [admin, learner, leadA, leadB] = await Promise.all([w.admin, w.learner, w.leadA, w.leadB].map((u) => signedIn(t.app, u.email)));
});
afterAll(async () => { await t?.drop(); });
beforeEach(async () => {
  // rate_limits is cleared so that no test meets the progress limit of 120 requests a minute per person.
  for (const table of ['assignments', 'user_bundles', 'bundles', 'courses', 'video_progress', 'material_reads', 'lesson_progress', 'rate_limits']) {
    await q(`DELETE FROM ${table}`);
  }
});

/**
 * Alpha (team A): learner, invited, outsider (assigned), deactivated.
 * Bravo (team B): memberB, learner (assigned).
 * Secret (team B): memberB, Bea Lead (assigned). Nobody of team A is on it.
 * Extra (team A): no required lesson.
 */
async function mixed() {
  const alpha = await course(w.teamA.id, 'Alpha');
  const bravo = await course(w.teamB.id, 'Bravo');
  const secret = await course(w.teamB.id, 'Secret');
  const extra = await course(w.teamA.id, 'Extra');
  await q('UPDATE lessons SET is_required = 0 WHERE course_id = ?', [extra.id]);
  await assign(t.db, outsider.id, alpha.id);
  await assign(t.db, gone.id, bravo.id, day(-9));
  await assign(t.db, w.learner.id, bravo.id);
  await assign(t.db, w.leadB.id, secret.id, day(-5));
  return { alpha, bravo, secret, extra };
}

const LEAD_A_ROWS = ['Lena Learner: Alpha', 'Lena Learner: Bravo', 'Otto Outsider: Alpha', 'ivy.invited@example.com: Alpha'];

describe('who may ask (FR-PRG-04, spec section 4)', () => {
  const urls = ['/api/progress/overview', '/api/progress/report', '/api/progress/report.csv', '/api/progress/teams'];

  test('signed out gets 401 on all four', async () => {
    for (const url of urls) await request(t.app).get(url).expect(401);
  });

  test('a learner gets 403 on the overview, the report and the export; a lead gets 403 on the export', async () => {
    for (const url of urls.slice(0, 3)) {
      const res = await learner.get(url).expect(403);
      expect(res.body).toEqual({ error: 'You do not have access to this.' });
    }
    const res = await leadA.get('/api/progress/report.csv').expect(403);
    expect(res.body).toEqual({ error: 'You do not have access to this.' });
    expect(res.headers['content-disposition']).toBeUndefined();
  });

  test('a role of lead without a team to lead sees nothing', async () => {
    await mixed();
    const idle = await createUser(t.db, { role: 'team_lead' });
    await addMember(t.db, w.teamA.id, idle.id, false);
    const client = await signedIn(t.app, idle.email);
    try {
      expect(await reportFor(client)).toEqual({ people: [], courses: [], teams: [], options: { teams: [], courses: [] } });
      expect(await overviewFor(client)).toEqual({ totals: summary(0, 0, 0, 0, null), teams: [], overdue: [] });
    } finally {
      await q('DELETE FROM team_members WHERE user_id = ?', [idle.id]);
    }
  });
});

describe('a lead\'s view (N1)', () => {
  test('holds every taker of their courses and every course their members take, and nothing else', async () => {
    const { alpha, bravo } = await mixed();
    const body = await reportFor(leadA);
    expect(rows(body)).toEqual(LEAD_A_ROWS);
    const one = { completed: 0, total: 1, percent: 0 };
    const inAlpha = { id: alpha.id, title: 'Alpha', teamName: 'Accounts', progress: one, dueDate: null, status: 'not_started', quiz: NO_QUIZ };
    const inBravo = { id: bravo.id, title: 'Bravo', teamName: 'Builders', progress: one, dueDate: null, status: 'not_started', quiz: NO_QUIZ };
    expect(body).toEqual({
      people: [
        { id: invited.id, name: invited.email, email: invited.email, invited: true, ...summary(1, 1, 0, 0, 0), courses: [inAlpha] },
        { id: w.learner.id, name: 'Lena Learner', email: w.learner.email, invited: false, ...summary(1, 2, 0, 0, 0), courses: [inAlpha, inBravo] },
        { id: outsider.id, name: 'Otto Outsider', email: outsider.email, invited: false, ...summary(1, 1, 0, 0, 0), courses: [inAlpha] },
      ].sort((a, b) => a.name.localeCompare(b.name)),
      // Bravo is counted for team A's member only, not for team B's own people.
      courses: [
        { id: alpha.id, title: 'Alpha', teamName: 'Accounts', ...summary(3, 3, 0, 0, 0) },
        { id: bravo.id, title: 'Bravo', teamName: 'Builders', ...summary(1, 1, 0, 0, 0) },
      ],
      teams: [
        { id: w.teamA.id, name: 'Accounts', ...summary(3, 3, 0, 0, 0) },
        { id: w.teamB.id, name: 'Builders', ...summary(1, 1, 0, 0, 0) },
      ],
      options: {
        teams: [{ id: w.teamA.id, name: 'Accounts' }, { id: w.teamB.id, name: 'Builders' }],
        courses: [{ id: alpha.id, title: 'Alpha', teamName: 'Accounts' }, { id: bravo.id, title: 'Bravo', teamName: 'Builders' }],
      },
    });
    const text = JSON.stringify(body);
    for (const hidden of ['Secret', 'Bea Lead', 'Ben Member', w.leadB.email, memberB.email, gone.email]) expect(text).not.toContain(hidden);
  });

  test('the other lead sees none of team A\'s people unless they are on a team B course', async () => {
    const { secret } = await mixed();
    const before = await reportFor(leadB);
    expect(rows(before)).toEqual(['Bea Lead: Secret', 'Ben Member: Bravo', 'Ben Member: Secret', 'Lena Learner: Bravo']);
    expect(before.options.courses.map((c) => c.title)).toEqual(['Bravo', 'Secret']);
    for (const hidden of ['Alpha', 'Accounts', 'Otto', invited.email, outsider.email]) expect(JSON.stringify(before)).not.toContain(hidden);

    await assign(t.db, outsider.id, secret.id);
    const after = await reportFor(leadB);
    expect(after.people.find((p) => p.id === outsider.id).courses.map((c) => c.title)).toEqual(['Secret']);
    expect(JSON.stringify(after)).not.toContain('Alpha');
  });

  test('being only a member of another team shows none of its other people', async () => {
    await mixed();
    await addMember(t.db, w.teamB.id, w.leadA.id, false);
    try {
      const body = await reportFor(leadA);
      // Their own team B courses appear, because they are a member of team A; Ben's and Bea's do not.
      expect(rows(body)).toEqual(['Alan Lead: Bravo', 'Alan Lead: Secret', ...LEAD_A_ROWS]);
      expect((await overviewFor(leadA)).teams.map((team) => team.name)).toEqual(['Accounts']);
      const teams = await teamsFor(leadA);
      expect(teams[w.teamB.id]).toEqual({ kind: 'own', completed: 0, total: 2, percent: 0 });
    } finally {
      await q('DELETE FROM team_members WHERE user_id = ? AND team_id = ?', [w.leadA.id, w.teamB.id]);
    }
  });

  test('the overview counts and names only what the lead may see', async () => {
    const { alpha, bravo } = await mixed();
    await assign(t.db, invited.id, alpha.id, day(-2));
    await assign(t.db, memberB.id, bravo.id, day(-20));   // older, but not lead A's business
    expect(await overviewFor(leadA)).toEqual({
      totals: summary(3, 4, 0, 1, 0),
      teams: [{ id: w.teamA.id, name: 'Accounts', ...summary(3, 3, 0, 1, 0) }],
      overdue: [{ userId: invited.id, name: invited.email, courseId: alpha.id, courseTitle: 'Alpha', dueDate: day(-2) }],
    });
  });

  test('filtering by a team or course outside the view gives empty lists, with the options unchanged', async () => {
    const { secret } = await mixed();
    const stranger = await createTeam(t.db, 'Cleaners');
    const elsewhere = await course(stranger.id, 'Elsewhere');
    await assign(t.db, memberB.id, elsewhere.id);
    const { options } = await reportFor(leadA);
    for (const query of [`?courseId=${secret.id}`, `?courseId=${elsewhere.id}`, `?teamId=${stranger.id}`, '?courseId=999999', '?q=ben', '?q=Bea']) {
      expect(await reportFor(leadA, query), query).toEqual({ people: [], courses: [], teams: [], options });
    }
    // Team B as a whole is only what team A's members take there.
    expect(rows(await reportFor(leadA, `?teamId=${w.teamB.id}`))).toEqual(['Lena Learner: Bravo']);
    await q('DELETE FROM courses WHERE id = ?', [elsewhere.id]);
    await q('DELETE FROM teams WHERE id = ?', [stranger.id]);
  });
});

describe('who is counted (N4, N5, N6)', () => {
  test('a lead is not a taker of their own team\'s course until assigned', async () => {
    const { alpha } = await mixed();
    for (const client of [leadA, admin]) {
      expect((await reportFor(client)).people.map((p) => p.id)).not.toContain(w.leadA.id);
    }
    await assign(t.db, w.leadA.id, alpha.id);
    for (const client of [leadA, admin]) {
      const person = (await reportFor(client)).people.find((p) => p.id === w.leadA.id);
      expect(person.courses.map((c) => c.title)).toEqual(['Alpha']);
    }
  });

  test('invited people are marked, deactivated people and courses with nothing required are left out', async () => {
    await mixed();
    const body = await reportFor(admin);
    expect(rows(body)).toEqual(['Bea Lead: Secret', 'Ben Member: Bravo', 'Ben Member: Secret', ...LEAD_A_ROWS].sort());
    expect(body.people.filter((p) => p.invited).map((p) => p.id)).toEqual([invited.id]);
    expect(body.people.map((p) => p.id)).not.toContain(gone.id);
    expect(body.courses.map((c) => c.title).sort()).toEqual(['Alpha', 'Bravo', 'Secret']);
    expect(body.options.courses.map((c) => c.title)).toEqual(['Alpha', 'Bravo', 'Secret']);
  });
});

/** One team A course: the learner has finished it, the invited person is a day late. */
async function halfDone() {
  const alpha = await course(w.teamA.id, 'Alpha');
  await watch(t.db, w.learner.id, alpha.lessons[0].assetId, 100);
  await assign(t.db, invited.id, alpha.id, day(-1));
  return alpha;
}

describe('figures (N3)', () => {
  test('two enrolments, one complete and one overdue', async () => {
    const alpha = await halfDone();
    const expected = summary(2, 2, 1, 1, 50);
    for (const client of [admin, leadA]) {
      expect(await overviewFor(client)).toEqual({
        totals: expected,
        teams: [{ id: w.teamA.id, name: 'Accounts', ...expected }],
        overdue: [{ userId: invited.id, name: invited.email, courseId: alpha.id, courseTitle: 'Alpha', dueDate: day(-1) }],
      });
    }
    const body = await reportFor(admin);
    expect(body.courses).toEqual([{ id: alpha.id, title: 'Alpha', teamName: 'Accounts', ...expected }]);
    expect(body.teams).toEqual([{ id: w.teamA.id, name: 'Accounts', ...expected }]);
    // Most overdue first, although "ivy" sorts before "Lena" anyway; the next test proves the order.
    expect(body.people.map((p) => [p.id, p.overdue, p.percent])).toEqual([[invited.id, 1, 0], [w.learner.id, 0, 100]]);
  });

  test('people with the most overdue courses come first, then by name', async () => {
    const one = await course(w.teamB.id, 'One');
    const two = await course(w.teamB.id, 'Two');
    await assign(t.db, outsider.id, one.id, day(-1));
    await assign(t.db, outsider.id, two.id, day(-1));
    await assign(t.db, w.learner.id, one.id, day(-1));
    const body = await reportFor(admin);
    expect(body.people.map((p) => [p.name, p.overdue])).toEqual([['Otto Outsider', 2], ['Lena Learner', 1], ['Ben Member', 0]]);
    expect(body.courses.map((c) => [c.title, c.overdue])).toEqual([['One', 2], ['Two', 1]]);
  });

  test('the overview lists at most five overdue, the oldest due date first', async () => {
    const made = [];
    // Created newest first, so that the order cannot come from the ids.
    for (const days of [1, 2, 3, 4, 5, 6, 7]) {
      const one = await course(w.teamB.id, `Late ${days}`);
      await assign(t.db, outsider.id, one.id, day(-days));
      made.push({ id: one.id, days });
    }
    const body = await overviewFor(admin);
    expect(body.overdue).toEqual([7, 6, 5, 4, 3].map((days) => ({
      userId: outsider.id, name: 'Otto Outsider', courseId: made[days - 1].id, courseTitle: `Late ${days}`, dueDate: day(-days),
    })));
    expect(body.totals).toEqual(summary(2, 14, 0, 7, 0));
  });

  test('nothing to count gives a null percentage and empty lists', async () => {
    expect(await overviewFor(admin)).toEqual({ totals: summary(0, 0, 0, 0, null), teams: [], overdue: [] });
    expect(await reportFor(admin)).toEqual({ people: [], courses: [], teams: [], options: { teams: [], courses: [] } });
    expect(await teamsFor(admin)).toEqual({});
    expect(await teamsFor(learner)).toEqual({});
  });
});

describe('filters (N8)', () => {
  test('team, course, status and text each narrow the report', async () => {
    const { alpha, bravo } = await mixed();
    await assign(t.db, invited.id, alpha.id, day(-1));
    const everything = await reportFor(admin);

    const byTeam = await reportFor(admin, `?teamId=${w.teamA.id}`);
    expect(rows(byTeam)).toEqual(['Lena Learner: Alpha', 'Otto Outsider: Alpha', 'ivy.invited@example.com: Alpha']);
    // The course's team, not the person's: Lena is in team A but Bravo is team B's.
    expect(rows(await reportFor(admin, `?teamId=${w.teamB.id}`))).toEqual(['Bea Lead: Secret', 'Ben Member: Bravo', 'Ben Member: Secret', 'Lena Learner: Bravo']);
    expect(byTeam.teams.map((team) => team.name)).toEqual(['Accounts']);
    expect(byTeam.options).toEqual(everything.options);

    const byCourse = await reportFor(admin, `?courseId=${bravo.id}`);
    expect(rows(byCourse)).toEqual(['Ben Member: Bravo', 'Lena Learner: Bravo']);
    expect(byCourse.courses).toEqual([{ id: bravo.id, title: 'Bravo', teamName: 'Builders', ...summary(2, 2, 0, 0, 0) }]);

    const late = await reportFor(admin, '?status=overdue');
    expect(rows(late)).toEqual(['Bea Lead: Secret', 'ivy.invited@example.com: Alpha']);

    expect(rows(await reportFor(admin, '?q=TTO%20out'))).toEqual(['Otto Outsider: Alpha']);
    expect(rows(await reportFor(admin, '?q=ELSEWHERE.ex'))).toEqual(['Otto Outsider: Alpha']);
    expect(rows(await reportFor(admin, '?q=%20%20otto%20'))).toEqual(['Otto Outsider: Alpha']);

    expect(rows(await reportFor(admin, `?teamId=${w.teamB.id}&q=lena&status=not_started`))).toEqual(['Lena Learner: Bravo']);
    // An empty filter is no filter.
    expect(await reportFor(admin, '?teamId=&courseId=&status=&q=')).toEqual(everything);
  });

  test('a filter that is not understood answers 400, for the report and the export', async () => {
    const bad = ['status=nonsense', 'status=optional', 'status=overdue&status=completed', 'teamId=abc', 'teamId=0', 'teamId=1&teamId=2',
      'courseId=1.5', 'courseId=-1', `q=${'a'.repeat(101)}`, 'q=a&q=b'];
    for (const query of bad) {
      for (const url of ['/api/progress/report', '/api/progress/report.csv']) {
        const res = await admin.get(`${url}?${query}`).expect(400);
        expect(res.body, `${url}?${query}`).toEqual({ error: 'That filter was not understood.' });
        expect(res.headers['content-disposition']).toBeUndefined();
      }
    }
    await admin.get(`/api/progress/report?q=${'a'.repeat(100)}`).expect(200);
  });
});

const HEADER = '"Name","Email","Account","Course","Team","Required lessons completed","Required lessons","Status","Due date","Quizzes passed","Quizzes required","Average quiz score"';
const BOM = '﻿';
const csv = (query = '') => admin.get(`/api/progress/report.csv${query}`).expect(200);

describe('CSV export (FR-PRG-04)', () => {
  test('is a dated download that is not cached, with one line per person and course', async () => {
    await halfDone();
    const res = await csv();
    expect(res.headers['content-type']).toMatch(/^text\/csv/);
    expect(res.headers['content-disposition']).toBe(`attachment; filename="training-progress-${day(0)}.csv"`);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.text).toBe(`${BOM}${[
      HEADER,
      `"ivy.invited@example.com","ivy.invited@example.com","Invited","Alpha","Accounts","0","1","Overdue","${day(-1)}","0","0",""`,
      `"Lena Learner","${w.learner.email}","Active","Alpha","Accounts","1","1","Completed","","0","0",""`,
    ].join('\r\n')}\r\n`);
  });

  test('the filters apply', async () => {
    const { alpha } = await mixed();
    const otto = `"Otto Outsider","otto@elsewhere.example","Active","Alpha","Accounts","0","1","Not started","","0","0",""`;
    expect((await csv(`?courseId=${alpha.id}&q=otto`)).text).toBe(`${BOM}${HEADER}\r\n${otto}\r\n`);
    expect((await csv(`?teamId=${w.teamA.id}&q=otto`)).text).toBe(`${BOM}${HEADER}\r\n${otto}\r\n`);
    expect((await csv('?status=overdue')).text).toBe(
      `${BOM}${HEADER}\r\n"Bea Lead","${w.leadB.email}","Active","Secret","Builders","0","1","Overdue","${day(-5)}","0","0",""\r\n`);
    expect((await csv('?status=completed')).text).toBe(`${BOM}${HEADER}\r\n`);
  });

  test('no cell can be run as a formula by a spreadsheet', async () => {
    const one = await course(w.teamB.id, '=Course');
    await q("UPDATE teams SET name = '@Team' WHERE id = ?", [w.teamB.id]);
    // [stored name, the cell expected in the file]
    const cases = [
      ['=HYPERLINK("x")', `"'=HYPERLINK(""x"")"`],
      ['+1+1', `"'+1+1"`],
      ['-2+3', `"'-2+3"`],
      ['@SUM(A1)', `"'@SUM(A1)"`],
      ['\tTab', `"'\tTab"`],
      ['\rReturn', `"'\rReturn"`],
      ['\nFeed', `"'\nFeed"`],
      // Spaces and invisible characters that an import may trim away before reading the cell.
      ['  =1+1', `"'  =1+1"`],
      [' =2', `"' =2"`],
      ['​=3', `"'​=3"`],
      ['　+4', `"'　+4"`],
      // Full-width signs, which some East Asian spreadsheets read as the plain ones.
      ['＝5', `"'＝5"`],
      ['＋6', `"'＋6"`],
      ['－7', `"'－7"`],
      ['＠8', `"'＠8"`],
      // Where the list separator is a semicolon, a spreadsheet can start a new cell inside our quoted one.
      ['x;=9', `"x;'=9"`],
      ['x; -10', `"x;' -10"`],
      ['x\n=11', `"x\n'=11"`],
      // Harmless text is not touched.
      ['Anne-Marie = A+', '"Anne-Marie = A+"'],
      ['  Spaced', '"  Spaced"'],
      ['Smith; Jones', '"Smith; Jones"'],
    ];
    const people = [];
    for (const [index, [name]] of cases.entries()) {
      const user = await createUser(t.db, { email: `formula${index}@example.com`, name });
      await assign(t.db, user.id, one.id);
      people.push(user);
    }
    const sign = await createUser(t.db, { email: '=cmd@example.com', name: 'Plain Name' });
    await assign(t.db, sign.id, one.id);
    try {
      const { text } = await csv();
      for (const [index, [name, cell]] of cases.entries()) {
        expect(text, JSON.stringify(name)).toContain(`\r\n${cell},"formula${index}@example.com","Active","'=Course","'@Team",`);
      }
      expect(text).toContain(`"Plain Name","'=cmd@example.com"`);
    } finally {
      for (const user of [...people, sign]) await q("UPDATE users SET status = 'deactivated' WHERE id = ?", [user.id]);
      await q("UPDATE teams SET name = 'Builders' WHERE id = ?", [w.teamB.id]);
    }
  });
});

/**
 * Quizzed (team A): First and Second have a quiz and are required, Plain has none, Extra has a quiz but is optional.
 * Lena (member) tried First twice and passed, Second once and failed, Extra once. Otto (assigned) completed Second
 * before it had a quiz, so it is never asked of him (FR-PRG-02). Ivy (invited member) did nothing.
 */
async function quizCourse(teamId = w.teamA.id, title = 'Quizzed') {
  const id = await createCourse(t.db, teamId, title);
  const make = async (name, { quiz = true, required = true } = {}) => {
    n += 1;
    const lesson = await createLesson(t.db, id, name);
    await addVideo(t.db, lesson.versionId, `as_${n}`);
    if (quiz) await approveQuiz(t.db, lesson.versionId);
    await publish(t.db, lesson);
    if (!required) await q('UPDATE lessons SET is_required = 0 WHERE id = ?', [lesson.lessonId]);
    return { ...lesson, assetId: `as_${n}` };
  };
  return { id, first: await make('First'), second: await make('Second'), plain: await make('Plain', { quiz: false }), extra: await make('Extra', { required: false }) };
}
const attempt = (user, lesson, score) => q(
  "INSERT INTO quiz_attempts (user_id, lesson_version_id, score_percent, passed, answers) VALUES (?, ?, ?, ?, '[]')",
  [user.id, lesson.versionId, score, score >= 80 ? 1 : 0]);

async function quizTakers() {
  const quizzed = await quizCourse();
  await attempt(w.learner, quizzed.first, 60);
  await attempt(w.learner, quizzed.first, 90);
  await attempt(w.learner, quizzed.second, 45);
  await attempt(w.learner, quizzed.extra, 100);
  await assign(t.db, outsider.id, quizzed.id);
  await q('INSERT INTO lesson_progress (user_id, lesson_id, lesson_version_id) VALUES (?, ?, ?)', [outsider.id, quizzed.second.lessonId, quizzed.second.versionId]);
  return quizzed;
}

describe('quiz results (C7, FR-PRG-04, FR-AI-02)', () => {
  const quizOf = (body, userId, courseId) => body.people.find((p) => p.id === userId).courses.find((c) => c.id === courseId).quiz;

  test('per person and course: passed out of required, the average best score, and each lesson\'s best, attempts and result', async () => {
    const quizzed = await quizTakers();
    const lesson = (l, title, required, best, attempts, result) => ({ id: l.lessonId, title, required, best, attempts, result });
    for (const client of [admin, leadA]) {
      const body = await reportFor(client);
      // 90 and 45 average to 67.5, rounded down. Extra is optional, so it is listed but not counted.
      expect(quizOf(body, w.learner.id, quizzed.id)).toEqual({
        passed: 1, required: 2, average: 67,
        lessons: [lesson(quizzed.first, 'First', true, 90, 2, 'passed'), lesson(quizzed.second, 'Second', true, 45, 1, 'failed'),
          lesson(quizzed.extra, 'Extra', false, 100, 1, 'passed')],
      });
      expect(quizOf(body, outsider.id, quizzed.id)).toEqual({
        passed: 0, required: 1, average: null,
        lessons: [lesson(quizzed.first, 'First', true, null, 0, 'not_tried'), lesson(quizzed.second, 'Second', true, null, 0, 'not_needed'),
          lesson(quizzed.extra, 'Extra', false, null, 0, 'not_tried')],
      });
      expect(quizOf(body, invited.id, quizzed.id)).toMatchObject({ passed: 0, required: 2, average: null });
    }
  });

  test('agrees with the completion rule for every person and course (judgeCourse)', async () => {
    const quizzed = await quizTakers();
    await watch(t.db, w.learner.id, quizzed.first.assetId, 100);
    const body = await reportFor(admin);
    let checked = 0;
    for (const person of body.people) {
      for (const c of person.courses) {
        const { lessons } = await courseStates(t.db, person.id, c.id, 90);
        const quizzedStates = [...lessons.entries()].filter(([, s]) => s.hasQuiz);
        expect(c.quiz.lessons.map((l) => l.id)).toEqual(quizzedStates.map(([id]) => id));
        for (const [id, s] of quizzedStates) {
          const shown = c.quiz.lessons.find((l) => l.id === id);
          expect(shown).toMatchObject({ best: s.quizBest, attempts: s.quizAttempts, required: s.isRequired });
          expect(shown.result === 'passed').toBe(s.quizPassed);
          expect(shown.result === 'not_needed').toBe(s.completed && !s.quizPassed);
        }
        const counted = quizzedStates.filter(([, s]) => s.isRequired && !(s.completed && !s.quizPassed));
        expect(c.quiz.required).toBe(counted.length);
        expect(c.quiz.passed).toBe(counted.filter(([, s]) => s.quizPassed).length);
        checked += 1;
      }
    }
    expect(checked).toBe(3);
    // The pass the report shows is the one that completes the lesson.
    expect((await courseStates(t.db, w.learner.id, quizzed.id, 90)).lessons.get(quizzed.first.lessonId).completed).toBe(true);
  });

  test('follow the same scope: no other team\'s lessons or people', async () => {
    const quizzed = await quizTakers();
    const bravo = await quizCourse(w.teamB.id, 'Bravo quiz');
    await q("UPDATE lesson_versions SET title = 'Hidden lesson' WHERE id = ?", [bravo.plain.versionId]);
    await attempt(memberB, bravo.first, 30);
    await assign(t.db, w.learner.id, bravo.id);
    const forB = await reportFor(leadB);
    expect(JSON.stringify(forB)).not.toContain('Quizzed');
    expect(forB.people.map((p) => p.id)).not.toContain(outsider.id);
    expect(quizOf(forB, memberB.id, bravo.id)).toMatchObject({ passed: 0, required: 2, average: 30 });
    const forA = await reportFor(leadA);
    // Lead A sees their member on a team B course, with its lessons, but not team B's own people there.
    expect(forA.people.find((p) => p.id === w.learner.id).courses.map((c) => c.title).sort()).toEqual(['Bravo quiz', 'Quizzed']);
    expect(forA.people.map((p) => p.id)).not.toContain(memberB.id);
    // Only lessons with a quiz are listed.
    expect(JSON.stringify(forA)).not.toContain('Hidden lesson');
    expect(quizOf(forA, w.learner.id, quizzed.id).average).toBe(67);
  });

  test('are in the CSV: quizzes passed, required and the average score', async () => {
    const quizzed = await quizTakers();
    const { text } = await csv(`?courseId=${quizzed.id}`);
    expect(text).toBe(`${BOM}${[
      HEADER,
      `"ivy.invited@example.com","ivy.invited@example.com","Invited","Quizzed","Accounts","0","3","Not started","","0","2",""`,
      `"Lena Learner","${w.learner.email}","Active","Quizzed","Accounts","0","3","In progress","","1","2","67"`,
      `"Otto Outsider","otto@elsewhere.example","Active","Quizzed","Accounts","1","3","In progress","","0","1",""`,
    ].join('\r\n')}\r\n`);
  });
});

describe('team cards (FR-TEAM-01)', () => {
  /** Alpha is half done in team A; Bravo (team B) is also held by the learner, who is not in team B. */
  async function cards() {
    await halfDone();
    const bravo = await course(w.teamB.id, 'Bravo', ['One', 'Two']);
    await watch(t.db, memberB.id, bravo.lessons[0].assetId, 100);
    await watch(t.db, memberB.id, bravo.lessons[1].assetId, 100);
    await assign(t.db, w.learner.id, bravo.id);
  }

  test('an admin gets every team with enrolments, a lead their team, a learner their own figures', async () => {
    const empty = await createTeam(t.db, 'Empty');
    await cards();
    try {
      expect(await teamsFor(admin)).toEqual({
        [w.teamA.id]: { kind: 'team', people: 2, percent: 50 },
        [w.teamB.id]: { kind: 'team', people: 2, percent: 50 },
      });
      expect(await teamsFor(leadA)).toEqual({ [w.teamA.id]: { kind: 'team', people: 2, percent: 50 } });
      expect(await teamsFor(learner)).toEqual({ [w.teamA.id]: { kind: 'own', completed: 1, total: 1, percent: 100 } });
      expect(await teamsFor(leadB)).toEqual({ [w.teamB.id]: { kind: 'team', people: 2, percent: 50 } });
    } finally {
      await q('DELETE FROM teams WHERE id = ?', [empty.id]);
    }
  });

  test('a lead flag left on a learner gives them no team figures, only their own (FR-TEAM-01)', async () => {
    await halfDone();
    await q('UPDATE team_members SET is_lead = 1 WHERE user_id = ?', [w.learner.id]);
    try {
      expect(await teamsFor(learner)).toEqual({ [w.teamA.id]: { kind: 'own', completed: 1, total: 1, percent: 100 } });
    } finally {
      await q('UPDATE team_members SET is_lead = 0 WHERE user_id = ?', [w.learner.id]);
    }
  });

  test('the team figure averages each person\'s progress, not finished courses (spec section 7)', async () => {
    const long = await course(w.teamA.id, 'Long', ['One', 'Two']);
    await watch(t.db, w.learner.id, long.lessons[0].assetId, 100);
    await watch(t.db, invited.id, long.lessons[0].assetId, 100);
    // Nobody has finished the course, and everybody is half way.
    expect(await teamsFor(admin)).toEqual({ [w.teamA.id]: { kind: 'team', people: 2, percent: 50 } });
    expect((await overviewFor(admin)).teams).toMatchObject([{ id: w.teamA.id, completed: 0, percent: 50 }]);
    expect((await get(leadA, '/api/progress/report')).teams).toMatchObject([{ id: w.teamA.id, percent: 50 }]);
    // Each person counts once, however many lessons they have: 0 of 3, 0 of 3 and 1 of 1 average to 33.
    const short = await course(w.teamA.id, 'Short');
    await assign(t.db, outsider.id, short.id);
    await q('DELETE FROM video_progress');
    await watch(t.db, outsider.id, short.lessons[0].assetId, 100);
    expect(await teamsFor(admin)).toEqual({ [w.teamA.id]: { kind: 'team', people: 3, percent: 33 } });
  });

  test('a member\'s own figures add up the required lessons of the team\'s courses', async () => {
    const first = await course(w.teamA.id, 'First', ['One', 'Two']);
    await course(w.teamA.id, 'Second');
    await watch(t.db, w.learner.id, first.lessons[0].assetId, 100);
    expect(await teamsFor(learner)).toEqual({ [w.teamA.id]: { kind: 'own', completed: 1, total: 3, percent: 33 } });
  });
});

test('reports only read: nothing is stored in lesson_progress (N7)', async () => {
  await halfDone();
  await overviewFor(admin);
  await overviewFor(leadA);
  await reportFor(admin);
  await reportFor(leadA);
  await csv();
  await teamsFor(admin);
  await teamsFor(learner);
  expect(await q('SELECT * FROM lesson_progress')).toEqual([]);
});

test('the number of queries does not grow with the people and courses', async () => {
  const count = async () => {
    let queries = 0;
    const db = { ...t.db, query: (sql, params) => { queries += 1; return t.db.query(sql, params); } };
    const lead = { id: w.leadA.id, role: 'team_lead' };
    await overview(db, lead, 90);
    await report(db, lead, {}, 90);
    await teamProgress(db, lead, 90);
    return queries;
  };
  await course(w.teamA.id, 'Only');
  const few = await count();
  const more = await course(w.teamB.id, 'More');
  await course(w.teamA.id, 'And more', ['One', 'Two']);
  await assign(t.db, w.learner.id, more.id);
  await assign(t.db, outsider.id, (await course(w.teamA.id, 'Third')).id);
  const quizzed = await quizCourse();
  await attempt(w.learner, quizzed.first, 50);
  await attempt(outsider, quizzed.second, 90);
  await assign(t.db, outsider.id, quizzed.id);
  expect(await count()).toBe(few);
});
