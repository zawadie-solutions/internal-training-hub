import { createHash } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { consumeToken } from '../server/services/tokens.js';
import { addMember, createTeam, createUser, queuedEmails, signedIn } from './helpers/accounts.js';
import { createTestApp } from './helpers/app.js';
import { createCourse, createLesson } from './helpers/content.js';
import { race } from './helpers/race.js';

let t, admin, adminClient;
beforeAll(async () => {
  t = await createTestApp({ allowedEmailDomains: ['example.com'] });
  admin = await createUser(t.db, { role: 'admin', name: 'Ada Admin' });
  adminClient = await signedIn(t.app, admin.email);
});
afterAll(async () => { await t?.drop(); });
beforeEach(async () => { await t.db.query('DELETE FROM rate_limits'); });

const audits = async (action) => t.db.query('SELECT actor_id, target_id, details FROM audit_log WHERE action = ? ORDER BY id', [action]);

describe('FR-ADM-01: invite', () => {
  test('creates a pending account, queues the email and audits it', async () => {
    const team = await createTeam(t.db);
    const before = (await queuedEmails(t.db)).length;
    const res = await adminClient.post('/api/users', { email: ' New.Person@Example.com ', role: 'team_lead', teams: [{ teamId: team.id, isLead: true }] });
    expect(res.status).toBe(201);
    expect(res.body.user).toMatchObject({
      email: 'new.person@example.com', name: '', role: 'team_lead', status: 'invited',
      teams: [{ id: team.id, name: team.name, isLead: true }],
    });
    expect(res.body.user.inviteExpiresAt).toBeTruthy();
    const emails = await queuedEmails(t.db);
    expect(emails).toHaveLength(before + 1);
    expect(emails.at(-1)).toMatchObject({ kind: 'invite', userId: res.body.user.id });
    expect(JSON.stringify(res.body)).not.toContain(emails.at(-1).token);
    const [entry] = (await audits('user.invite')).slice(-1);
    expect(entry).toMatchObject({ actor_id: admin.id, target_id: res.body.user.id });
  });

  test('defaults to a learner with no teams', async () => {
    const res = await adminClient.post('/api/users', { email: 'default@example.com' });
    expect(res.status).toBe(201);
    expect(res.body.user).toMatchObject({ role: 'learner', teams: [] });
  });

  test('refuses a repeated email, a bad email, another domain and a bad role', async () => {
    await createUser(t.db, { email: 'taken@example.com' });
    expect((await adminClient.post('/api/users', { email: 'taken@example.com' })).status).toBe(409);
    expect((await adminClient.post('/api/users', { email: 'not-an-email' })).status).toBe(400);
    const domain = await adminClient.post('/api/users', { email: 'x@elsewhere.org' });
    expect(domain.status).toBe(400);
    expect(domain.body.error).toMatch(/example\.com/);
    expect((await adminClient.post('/api/users', { email: 'role@example.com', role: 'owner' })).status).toBe(400);
  });

  test('only team leads can lead a team, and teams must exist', async () => {
    const team = await createTeam(t.db);
    expect((await adminClient.post('/api/users', { email: 'l1@example.com', role: 'learner', teams: [{ teamId: team.id, isLead: true }] })).status).toBe(400);
    expect((await adminClient.post('/api/users', { email: 'l2@example.com', teams: [{ teamId: 999999, isLead: false }] })).status).toBe(400);
    expect((await adminClient.post('/api/users', { email: 'l3@example.com', teams: 'all' })).status).toBe(400);
    expect((await adminClient.post('/api/users', { email: 'l4@example.com', teams: [{ teamId: team.id }, { teamId: team.id }] })).status).toBe(400);
    expect(await t.db.query("SELECT id FROM users WHERE email LIKE 'l_@example.com'")).toHaveLength(0);
  });
});

describe('FR-ADM-01: list and change', () => {
  test('lists people with their teams and pending invite expiry', async () => {
    const team = await createTeam(t.db);
    const person = await createUser(t.db, { email: 'listed@example.com', role: 'team_lead' });
    await addMember(t.db, team.id, person.id, true);
    const res = await adminClient.get('/api/users');
    expect(res.status).toBe(200);
    const listed = res.body.users.find((u) => u.id === person.id);
    expect(listed).toMatchObject({ email: 'listed@example.com', status: 'active', inviteExpiresAt: null, teams: [{ id: team.id, isLead: true }] });
    expect(JSON.stringify(res.body)).not.toMatch(/password|token/i);
  });

  test('changes the role and teams, audits it, and applies on the next request', async () => {
    const team = await createTeam(t.db);
    const person = await createUser(t.db, { role: 'learner' });
    const personClient = await signedIn(t.app, person.email);
    const res = await adminClient.patch(`/api/users/${person.id}`, { role: 'team_lead', teams: [{ teamId: team.id, isLead: true }] });
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ role: 'team_lead', teams: [{ id: team.id, isLead: true }] });
    expect((await personClient.get('/api/auth/me')).body.user.role).toBe('team_lead');
    const [entry] = (await audits('user.update')).slice(-1);
    expect(JSON.parse(entry.details).role).toEqual({ from: 'learner', to: 'team_lead' });
  });

  test('stepping a lead down to learner removes their lead flag', async () => {
    const team = await createTeam(t.db);
    const lead = await createUser(t.db, { role: 'team_lead' });
    await addMember(t.db, team.id, lead.id, true);
    const res = await adminClient.patch(`/api/users/${lead.id}`, { role: 'learner' });
    expect(res.body.user).toMatchObject({ role: 'learner', teams: [{ id: team.id, isLead: false }] });
  });

  test('an admin cannot change their own role', async () => {
    const res = await adminClient.patch(`/api/users/${admin.id}`, { role: 'learner' });
    expect(res.status).toBe(409);
    expect((await t.db.query('SELECT role FROM users WHERE id = ?', [admin.id]))[0].role).toBe('admin');
  });

  test('refuses nothing-to-change, a bad role, a lead flag on a learner and unknown people', async () => {
    const person = await createUser(t.db);
    const team = await createTeam(t.db);
    expect((await adminClient.patch(`/api/users/${person.id}`, {})).status).toBe(400);
    expect((await adminClient.patch(`/api/users/${person.id}`, { role: 'owner' })).status).toBe(400);
    expect((await adminClient.patch(`/api/users/${person.id}`, { teams: [{ teamId: team.id, isLead: true }] })).status).toBe(400);
    expect((await adminClient.patch('/api/users/999999', { role: 'learner' })).status).toBe(404);
    expect((await adminClient.patch('/api/users/abc', { role: 'learner' })).status).toBe(404);
  });
});

describe('FR-ADM-01: resend', () => {
  test('sends a new link and cancels the old one', async () => {
    const created = await adminClient.post('/api/users', { email: 'resend@example.com' });
    const id = created.body.user.id;
    const [first] = (await queuedEmails(t.db)).filter((e) => e.userId === id);
    const res = await adminClient.post(`/api/users/${id}/resend`);
    expect(res.status).toBe(200);
    const sent = (await queuedEmails(t.db)).filter((e) => e.userId === id);
    expect(sent).toHaveLength(2);
    expect(await consumeToken(t.db, t.config.sessionSecret, 'invite', first.token)).toBeNull();
    expect(await consumeToken(t.db, t.config.sessionSecret, 'invite', sent[1].token)).toBe(id);
    expect((await audits('user.invite_resent')).length).toBeGreaterThan(0);
  });

  test('is only for people who have not accepted yet', async () => {
    const active = await createUser(t.db);
    expect((await adminClient.post(`/api/users/${active.id}/resend`)).status).toBe(409);
    expect((await adminClient.post('/api/users/999999/resend')).status).toBe(404);
  });
});

describe('FR-ADM-01: deactivate and reactivate', () => {
  test('deactivating ends their sessions and blocks their next request at once', async () => {
    const person = await createUser(t.db);
    const personClient = await signedIn(t.app, person.email);
    expect((await personClient.get('/api/auth/me')).status).toBe(200);
    const res = await adminClient.post(`/api/users/${person.id}/deactivate`);
    expect(res.status).toBe(200);
    expect(res.body.user.status).toBe('deactivated');
    expect((await personClient.get('/api/auth/me')).status).toBe(401);
    expect(await t.db.query('SELECT 1 FROM sessions WHERE user_id = ?', [person.id])).toHaveLength(0);
    expect((await audits('user.deactivate')).at(-1)).toMatchObject({ target_id: person.id });
  });

  test('keeps their data and memberships', async () => {
    const team = await createTeam(t.db);
    const person = await createUser(t.db);
    await addMember(t.db, team.id, person.id);
    await adminClient.post(`/api/users/${person.id}/deactivate`);
    expect(await t.db.query('SELECT 1 FROM team_members WHERE user_id = ?', [person.id])).toHaveLength(1);
  });

  test('cancels an unused invite link', async () => {
    const created = await adminClient.post('/api/users', { email: 'withdrawn@example.com' });
    const [{ token }] = (await queuedEmails(t.db)).filter((e) => e.userId === created.body.user.id);
    await adminClient.post(`/api/users/${created.body.user.id}/deactivate`);
    expect(await consumeToken(t.db, t.config.sessionSecret, 'invite', token)).toBeNull();
  });

  test('an admin cannot deactivate themselves, or someone already deactivated', async () => {
    expect((await adminClient.post(`/api/users/${admin.id}/deactivate`)).status).toBe(409);
    const gone = await createUser(t.db, { status: 'deactivated' });
    expect((await adminClient.post(`/api/users/${gone.id}/deactivate`)).status).toBe(409);
    expect((await adminClient.post('/api/users/999999/deactivate')).status).toBe(404);
  });

  test('reactivating restores sign-in for someone who had a password', async () => {
    const person = await createUser(t.db, { status: 'deactivated' });
    const res = await adminClient.post(`/api/users/${person.id}/reactivate`);
    expect(res.status).toBe(200);
    expect(res.body.user.status).toBe('active');
    expect((await signedIn(t.app, person.email)).user.id).toBe(person.id);
    expect((await audits('user.reactivate')).at(-1)).toMatchObject({ target_id: person.id });
  });

  test('reactivating someone who never set a password sends a new invite instead', async () => {
    const created = await adminClient.post('/api/users', { email: 'never@example.com' });
    const id = created.body.user.id;
    await adminClient.post(`/api/users/${id}/deactivate`);
    const before = (await queuedEmails(t.db)).length;
    const res = await adminClient.post(`/api/users/${id}/reactivate`);
    expect(res.body.user.status).toBe('invited');
    expect(await queuedEmails(t.db)).toHaveLength(before + 1);
  });

  test('reactivating someone who is not deactivated is refused', async () => {
    const active = await createUser(t.db);
    expect((await adminClient.post(`/api/users/${active.id}/reactivate`)).status).toBe(409);
  });
});

describe('FR-ADM-01: invite rate limit', () => {
  test('refuses invites and resends with 429 and Retry-After after 60 attempts an hour', async () => {
    const created = await adminClient.post('/api/users', { email: 'limited@example.com' });
    expect(created.status).toBe(201);
    const windowMs = 3600 * 1000;
    const start = new Date(Math.floor(Date.now() / windowMs) * windowMs);
    const key = `invite:${createHash('sha256').update(String(admin.id)).digest('hex')}`;
    await t.db.query(
      `INSERT INTO rate_limits (limit_key, window_start, request_count) VALUES (?, ?, 60)
       ON DUPLICATE KEY UPDATE request_count = 60`,
      [key, start],
    );
    const invite = await adminClient.post('/api/users', { email: 'over@example.com' });
    expect(invite.status).toBe(429);
    expect(Number(invite.headers['retry-after'])).toBeGreaterThan(0);
    const resend = await adminClient.post(`/api/users/${created.body.user.id}/resend`);
    expect(resend.status).toBe(429);
    expect(Number(resend.headers['retry-after'])).toBeGreaterThan(0);
    expect(await t.db.query("SELECT id FROM users WHERE email = 'over@example.com'")).toHaveLength(0);
  });
});

describe('FR-ADM-01: non-admins learn nothing', () => {
  test('a learner gets 403 (not 404) and an anonymous visitor gets 401', async () => {
    const learner = await createUser(t.db, { role: 'learner' });
    const learnerClient = await signedIn(t.app, learner.email);
    expect((await learnerClient.patch('/api/users/999999', { role: 'learner' })).status).toBe(403);
    expect((await learnerClient.post('/api/users/999999/deactivate')).status).toBe(403);
    expect((await learnerClient.get('/api/users')).status).toBe(403);
    expect((await request(t.app).get('/api/users')).status).toBe(401);
  });
});

describe('FR-ADM-02: training chosen while inviting', () => {
  const q = (sql, params) => t.db.query(sql, params);
  let team;
  beforeAll(async () => { team = await createTeam(t.db); });

  async function publishedCourse(title) {
    const id = await createCourse(t.db, team.id, title);
    const { lessonId, versionId } = await createLesson(t.db, id);
    await q("UPDATE lesson_versions SET status = 'published' WHERE id = ?", [versionId]);
    await q('UPDATE lessons SET published_version_id = ? WHERE id = ?', [versionId, lessonId]);
    return id;
  }
  async function bundleOf(courseIds, name = 'Starter') {
    const { insertId } = await q('INSERT INTO bundles (name) VALUES (?)', [name]);
    for (const [index, courseId] of courseIds.entries()) {
      await q('INSERT INTO bundle_courses (bundle_id, course_id, position) VALUES (?, ?, ?)', [insertId, courseId, index + 1]);
    }
    return insertId;
  }
  const holdings = async (table, column, userId) => q(
    `SELECT ${column} AS target, DATE_FORMAT(due_date, '%Y-%m-%d') AS due, by_admin, assigned_by, revoked_at FROM ${table} WHERE user_id = ? ORDER BY ${column}`,
    [userId]);
  /** Everything an invite writes, so that a refused one can be shown to have written nothing. */
  async function written() {
    const [row] = await q(`SELECT (SELECT COUNT(*) FROM users) AS users, (SELECT COUNT(*) FROM jobs) AS jobs,
      (SELECT COUNT(*) FROM auth_tokens) AS tokens, (SELECT COUNT(*) FROM assignments) AS courses,
      (SELECT COUNT(*) FROM user_bundles) AS bundles, (SELECT COUNT(*) FROM audit_log) AS audits`);
    return row;
  }

  test('creates the holdings as an administrator\'s, with the due date, and audits each', async () => {
    const first = await publishedCourse('First');
    const second = await publishedCourse('Second');
    const bundle = await bundleOf([second]);
    const res = await adminClient.post('/api/users', { email: 'trained@example.com', courseIds: [first, second], bundleIds: [bundle], dueDate: '2027-03-01' });
    expect(res.status).toBe(201);
    const { id } = res.body.user;
    const given = { due: '2027-03-01', by_admin: 1, assigned_by: admin.id, revoked_at: null };
    expect(await holdings('assignments', 'course_id', id)).toEqual([{ target: first, ...given }, { target: second, ...given }]);
    expect(await holdings('user_bundles', 'bundle_id', id)).toEqual([{ target: bundle, ...given }]);
    const entries = (await audits('assignment.set')).filter((e) => e.target_id === id);
    expect(entries.map((e) => e.actor_id)).toEqual([admin.id, admin.id, admin.id]);
    expect(entries.map((e) => JSON.parse(e.details))).toEqual(expect.arrayContaining([
      { courseId: first, dueDate: '2027-03-01' }, { courseId: second, dueDate: '2027-03-01' }, { bundleId: bundle, dueDate: '2027-03-01' },
    ]));
  });

  test('the training is there at first sign-in', async () => {
    const direct = await publishedCourse('Direct');
    const bundled = await publishedCourse('Bundled');
    await publishedCourse('Not chosen');
    const bundle = await bundleOf([bundled]);
    const res = await adminClient.post('/api/users', { email: 'firstday@example.com', courseIds: [direct], bundleIds: [bundle], dueDate: '2027-03-01' });
    expect(res.status).toBe(201);
    const [{ token }] = (await queuedEmails(t.db)).filter((e) => e.userId === res.body.user.id);
    const password = 'a-long-new-password';
    expect((await request(t.app).post('/api/auth/accept-invite').send({ token, name: 'First Day', password })).status).toBe(204);
    const person = await signedIn(t.app, 'firstday@example.com', password);
    const listed = (await person.get('/api/learn/courses')).body.courses;
    expect(listed.map((c) => c.id).sort((a, b) => a - b)).toEqual([direct, bundled]);
    expect(listed.map((c) => c.dueDate)).toEqual(['2027-03-01', '2027-03-01']);
  });

  test('needs no due date, and empty or null lists give nothing', async () => {
    const course = await publishedCourse('Undated');
    const dated = await adminClient.post('/api/users', { email: 'undated@example.com', courseIds: [course] });
    expect(dated.status).toBe(201);
    expect(await holdings('assignments', 'course_id', dated.body.user.id)).toMatchObject([{ target: course, due: null }]);
    const none = await adminClient.post('/api/users', { email: 'nothing@example.com', courseIds: [], bundleIds: null, dueDate: '' });
    expect(none.status).toBe(201);
    expect(await holdings('assignments', 'course_id', none.body.user.id)).toEqual([]);
  });

  test('anything unknown, archived or malformed answers 400 and makes no account, email or holding', async () => {
    const course = await publishedCourse('Good');
    const archived = await publishedCourse('Old');
    await q("UPDATE courses SET status = 'archived' WHERE id = ?", [archived]);
    const bundle = await bundleOf([course]);
    const before = await written();
    const refused = [
      { courseIds: [course, 999999] }, { courseIds: [course, archived] }, { courseIds: [course], bundleIds: [bundle, 999999] },
      { courseIds: [course], dueDate: '2027-02-30' }, { courseIds: [course], dueDate: 'tomorrow' }, { dueDate: 20270101 },
      { courseIds: course }, { bundleIds: 'all' }, { courseIds: ['abc'] }, { bundleIds: [0] },
      { courseIds: [course, course] }, { bundleIds: [bundle, bundle] },
    ];
    for (const body of refused) {
      await q('DELETE FROM rate_limits');
      const res = await adminClient.post('/api/users', { email: 'refused@example.com', ...body });
      expect({ body, status: res.status }).toEqual({ body, status: 400 });
      expect(res.body.error).toBeTruthy();
    }
    expect(await written()).toEqual(before);
  });

  test('an email that already has an account is given nothing', async () => {
    const course = await publishedCourse('Taken');
    const existing = await createUser(t.db, { email: 'has-account@example.com' });
    const before = await written();
    const res = await adminClient.post('/api/users', { email: existing.email, courseIds: [course], bundleIds: [await bundleOf([course])] });
    expect(res.status).toBe(409);
    expect(await written()).toEqual(before);
  });

  test('team leads and learners get 403, and a signed-out visitor 401', async () => {
    const course = await publishedCourse('Not theirs to give');
    const lead = await createUser(t.db, { role: 'team_lead' });
    await addMember(t.db, team.id, lead.id, true);
    const clients = [await signedIn(t.app, lead.email), await signedIn(t.app, (await createUser(t.db)).email)];
    const before = await written();
    const body = { email: 'by-another@example.com', courseIds: [course] };
    for (const client of clients) expect((await client.post('/api/users', body)).status).toBe(403);
    expect((await request(t.app).post('/api/users').send(body)).status).toBe(401);
    expect(await written()).toEqual(before);
  });

  test('a course or bundle deleted after it was checked answers 400 and leaves no half-made invite', async () => {
    for (const kind of ['bundles', 'courses']) {
      const course = await publishedCourse(`Vanishing ${kind}`);
      const bundle = await bundleOf([await publishedCourse('Stays')]);
      const id = kind === 'bundles' ? bundle : course;
      const before = await written();
      let answered = false;
      const send = () => adminClient.post('/api/users', { email: `vanishing-${kind}@example.com`, courseIds: [course], bundleIds: [bundle] })
        .then((res) => { answered = true; return res; });
      // Deleted but not yet committed: the invite's checks still see it, and its locking read waits.
      const [res] = await race(t.dbConfig, [[`DELETE FROM ${kind} WHERE id = ?`, [id]]], [send],
        { whileWaiting: () => expect(answered).toBe(false) });
      expect(res.status).toBe(400);
      expect(await written()).toEqual(before);
    }
  });

  // Giving, applying and editing lock the bundle or course first and the acting person's row second. Saving the
  // invite share-locks that row too (assigned_by, audit), so the invite must not touch it before it has the others.
  test('waits for a bundle or course another request holds without holding the admin\'s row', async () => {
    const course = await publishedCourse('Busy');
    const bundle = await bundleOf([course]);
    for (const [table, id, body] of [['bundles', bundle, { bundleIds: [bundle] }], ['courses', course, { courseIds: [course] }]]) {
      const [res] = await race(t.dbConfig, [[`SELECT id FROM ${table} WHERE id = ? FOR UPDATE`, [id]]],
        [() => adminClient.post('/api/users', { email: `busy-${table}@example.com`, ...body })],
        // NOWAIT fails at once if the waiting invite holds the admin's row.
        { whileWaiting: (gate) => gate.execute('SELECT id FROM users WHERE id = ? FOR UPDATE NOWAIT', [admin.id]) });
      expect(res.status).toBe(201);
    }
  });

  // Keep this test last in the file. It is the heaviest, and a test that times out keeps running: nothing may be
  // counting rows after it.
  test('takes up to 100 of each and refuses more', async () => {
    const names = Array.from({ length: 101 }, (_, i) => `Many ${i}`);
    await q(`INSERT INTO courses (team_id, title) VALUES ${names.map(() => '(?, ?)').join(', ')}`, names.flatMap((name) => [team.id, name]));
    await q(`INSERT INTO bundles (name) VALUES ${names.map(() => '(?)').join(', ')}`, names);
    const courses = (await q("SELECT id FROM courses WHERE title LIKE 'Many %' ORDER BY id")).map((row) => row.id);
    const bundles = (await q("SELECT id FROM bundles WHERE name LIKE 'Many %' ORDER BY id")).map((row) => row.id);
    expect([courses.length, bundles.length]).toEqual([101, 101]);
    const before = await written();
    expect((await adminClient.post('/api/users', { email: 'many@example.com', courseIds: courses })).status).toBe(400);
    expect((await adminClient.post('/api/users', { email: 'many@example.com', bundleIds: bundles })).status).toBe(400);
    expect(await written()).toEqual(before);
    const res = await adminClient.post('/api/users', { email: 'many@example.com', courseIds: courses.slice(1), bundleIds: bundles.slice(1) });
    expect(res.status).toBe(201);
    expect(await holdings('assignments', 'course_id', res.body.user.id)).toHaveLength(100);
    expect(await holdings('user_bundles', 'bundle_id', res.body.user.id)).toHaveLength(100);
  }, 60_000);
});
