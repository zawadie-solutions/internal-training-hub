import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { addMember, createTeam, createUser, signedIn } from './helpers/accounts.js';
import { createTestApp } from './helpers/app.js';
import { createCourse, createLesson } from './helpers/content.js';

let t, admin, lead, learner, outsider, team;
let adminClient, leadClient, learnerClient;
beforeAll(async () => {
  t = await createTestApp();
  admin = await createUser(t.db, { role: 'admin' });
  lead = await createUser(t.db, { role: 'team_lead', name: 'Lena Lead' });
  learner = await createUser(t.db, { role: 'learner', name: 'Lee Learner' });
  outsider = await createUser(t.db, { role: 'learner', name: 'Olu Outsider' });
  team = await createTeam(t.db, 'Customer Support');
  await addMember(t.db, team.id, lead.id, true);
  await addMember(t.db, team.id, learner.id, false);
  adminClient = await signedIn(t.app, admin.email);
  leadClient = await signedIn(t.app, lead.email);
  learnerClient = await signedIn(t.app, learner.email);
});
afterAll(async () => { await t?.drop(); });

const find = (res, id) => res.body.teams.find((x) => x.id === id);

describe('FR-TEAM-01: the directory', () => {
  test('members see their team with its lead and member count', async () => {
    for (const client of [adminClient, leadClient, learnerClient]) {
      const res = await client.get('/api/teams');
      expect(res.status).toBe(200);
      expect(find(res, team.id)).toMatchObject({
        name: 'Customer Support', memberCount: 2, leads: [{ id: lead.id, name: 'Lena Lead' }],
      });
    }
  });

  test('only active people are counted, and no emails or other details are shown', async () => {
    const pending = await createUser(t.db, { status: 'invited' });
    const gone = await createUser(t.db, { status: 'deactivated' });
    await addMember(t.db, team.id, pending.id);
    await addMember(t.db, team.id, gone.id);
    const res = await learnerClient.get('/api/teams');
    expect(find(res, team.id).memberCount).toBe(2);
    expect(res.text).not.toContain('@example.com');
    await t.db.query('DELETE FROM team_members WHERE user_id IN (?, ?)', [pending.id, gone.id]);
  });

  test('an invited lead is counted in invitedLeads, not as a lead or member, with no personal details', async () => {
    const invitedTeam = await createTeam(t.db);
    const invited = await createUser(t.db, { role: 'team_lead', status: 'invited' });
    await addMember(t.db, invitedTeam.id, invited.id, true);
    const res = await adminClient.get('/api/teams');
    expect(find(res, invitedTeam.id)).toMatchObject({ invitedLeads: 1, leads: [], memberCount: 0 });
    expect(find(res, team.id)).toMatchObject({ invitedLeads: 0 });
    expect(res.text).not.toContain('@example.com');
  });

  test('a team with an active and an invited lead shows both; a deactivated lead counts as neither', async () => {
    const mixed = await createTeam(t.db);
    const active = await createUser(t.db, { role: 'team_lead', name: 'Ann Active' });
    const invited = await createUser(t.db, { role: 'team_lead', status: 'invited' });
    const gone = await createUser(t.db, { role: 'team_lead', status: 'deactivated' });
    await addMember(t.db, mixed.id, active.id, true);
    await addMember(t.db, mixed.id, invited.id, true);
    await addMember(t.db, mixed.id, gone.id, true);
    const res = await adminClient.get('/api/teams');
    expect(find(res, mixed.id)).toMatchObject({ invitedLeads: 1, leads: [{ id: active.id, name: 'Ann Active' }], memberCount: 1 });
    expect(res.text).not.toContain('@example.com');
  });

  test('a team is locked unless you are an admin or a member of it (S6)', async () => {
    expect(find(await adminClient.get('/api/teams'), team.id)).toMatchObject({ locked: false });
    expect(find(await leadClient.get('/api/teams'), team.id)).toMatchObject({ locked: false, isMember: true });
    expect(find(await learnerClient.get('/api/teams'), team.id)).toMatchObject({ locked: false, isMember: true });
  });

  test('a learner gets only the teams they belong to; nothing about other teams is sent (S6)', async () => {
    const secret = await createTeam(t.db, 'Secret Department');
    const res = await learnerClient.get('/api/teams');
    expect(res.body.teams.map((x) => x.id)).toEqual([team.id]);
    expect(res.text).not.toContain('Secret Department');
    const outsiderClient = await signedIn(t.app, outsider.email);
    expect((await outsiderClient.get('/api/teams')).body.teams).toEqual([]);
    expect(find(await leadClient.get('/api/teams'), secret.id)).toMatchObject({ locked: true, isMember: false });
    expect(find(await adminClient.get('/api/teams'), secret.id)).toMatchObject({ locked: false });
  });

  test('signed-out visitors get 401', async () => {
    const { default: request } = await import('supertest');
    expect((await request(t.app).get('/api/teams')).status).toBe(401);
  });
});

describe('FR-TEAM-01: a team with training you can open is not locked', () => {
  const q = (sql, params) => t.db.query(sql, params);
  async function courseOf(name, { publish = true } = {}) {
    const other = await createTeam(t.db, name);
    const courseId = await createCourse(t.db, other.id, name);
    const { lessonId, versionId } = await createLesson(t.db, courseId);
    if (publish) {
      await q("UPDATE lesson_versions SET status = 'published' WHERE id = ?", [versionId]);
      await q('UPDATE lessons SET published_version_id = ? WHERE id = ?', [versionId, lessonId]);
    }
    return { teamId: other.id, courseId };
  }
  const assign = (userId, courseId, revokedAt = null) =>
    q('INSERT INTO assignments (user_id, course_id, revoked_at) VALUES (?, ?, ?)', [userId, courseId, revokedAt]);
  async function giveBundle(userId, courseId, revokedAt = null) {
    const { insertId } = await q("INSERT INTO bundles (name) VALUES ('Held')");
    await q('INSERT INTO bundle_courses (bundle_id, course_id, position) VALUES (?, ?, 1)', [insertId, courseId]);
    await q('INSERT INTO user_bundles (user_id, bundle_id, revoked_at) VALUES (?, ?, ?)', [userId, insertId, revokedAt]);
  }
  const lockedFor = async (client, teamId) => find(await client.get('/api/teams'), teamId).locked;

  test('held directly or through a bundle: open, and still not a member', async () => {
    const direct = await courseOf('Held directly');
    const bundled = await courseOf('Held in a bundle');
    expect(await lockedFor(leadClient, direct.teamId)).toBe(true);
    await assign(lead.id, direct.courseId);
    await giveBundle(lead.id, bundled.courseId);
    const res = await leadClient.get('/api/teams');
    for (const { teamId } of [direct, bundled]) expect(find(res, teamId)).toMatchObject({ locked: false, isMember: false });
  });

  test('a removed holding, a course with nothing published and an archived course open nothing', async () => {
    const revoked = await courseOf('Removed again');
    const revokedBundle = await courseOf('Bundle removed again');
    const unpublished = await courseOf('Nothing published', { publish: false });
    const archived = await courseOf('Archived course');
    await assign(lead.id, revoked.courseId, new Date());
    await giveBundle(lead.id, revokedBundle.courseId, new Date());
    await assign(lead.id, unpublished.courseId);
    await assign(lead.id, archived.courseId);
    await q("UPDATE courses SET status = 'archived' WHERE id = ?", [archived.courseId]);
    for (const { teamId } of [revoked, revokedBundle, unpublished, archived]) expect(await lockedFor(leadClient, teamId)).toBe(true);
  });

  test('a learner who holds another team\'s course is still sent only their own teams', async () => {
    const held = await courseOf('Not their team');
    await assign(learner.id, held.courseId);
    const res = await learnerClient.get('/api/teams');
    expect(res.body.teams.map((x) => x.id)).toEqual([team.id]);
    expect(res.text).not.toContain('Not their team');
  });
});

describe('FR-TEAM-01: admin changes', () => {
  test('create, with an audit entry', async () => {
    const res = await adminClient.post('/api/teams', { name: '  Finance  ', description: 'Month end', colour: '#BB0045' });
    expect(res.status).toBe(201);
    expect(res.body.team).toMatchObject({ name: 'Finance', description: 'Month end', colour: '#bb0045', memberCount: 0, leads: [] });
    const [entry] = await t.db.query("SELECT actor_id, target_id FROM audit_log WHERE action = 'team.create'");
    expect(entry).toEqual({ actor_id: admin.id, target_id: res.body.team.id });
  });

  test('refuse a repeated name, an empty name and a bad colour', async () => {
    expect((await adminClient.post('/api/teams', { name: 'Customer Support' })).status).toBe(409);
    expect((await adminClient.post('/api/teams', { name: '   ' })).status).toBe(400);
    expect((await adminClient.post('/api/teams', { name: 'Colourful', colour: 'red' })).status).toBe(400);
    expect((await adminClient.post('/api/teams', { name: 'Wordy', description: 'x'.repeat(501) })).status).toBe(400);
  });

  test('a colour that is not a string is a 400, not a crash', async () => {
    const made = (await adminClient.post('/api/teams', { name: 'Odd colours' })).body.team;
    for (const colour of [['#aabbcc'], 5, {}]) {
      expect((await adminClient.post('/api/teams', { name: `Bad ${JSON.stringify(colour)}`, colour })).status).toBe(400);
      expect((await adminClient.patch(`/api/teams/${made.id}`, { colour })).status).toBe(400);
    }
  });

  test('update the name, description and colour', async () => {
    const made = await createTeam(t.db, 'Old name');
    const res = await adminClient.patch(`/api/teams/${made.id}`, { name: 'New name', colour: null });
    expect(res.status).toBe(200);
    expect(res.body.team).toMatchObject({ name: 'New name', colour: null });
    expect((await adminClient.patch(`/api/teams/${made.id}`, {})).status).toBe(400);
    expect((await adminClient.patch(`/api/teams/${made.id}`, { name: 'Customer Support' })).status).toBe(409);
    expect((await adminClient.patch('/api/teams/999999', { name: 'X' })).status).toBe(404);
  });

  test('set the members and appoint leads, replacing the old list', async () => {
    const made = await createTeam(t.db, 'Ops');
    const a = await createUser(t.db, { role: 'team_lead', name: 'Ann' });
    const b = await createUser(t.db, { role: 'learner', name: 'Ben' });
    const res = await adminClient.put(`/api/teams/${made.id}/members`, { members: [{ userId: a.id, isLead: true }, { userId: b.id }] });
    expect(res.status).toBe(200);
    expect(res.body.team).toMatchObject({ memberCount: 2, leads: [{ id: a.id, name: 'Ann' }] });
    const again = await adminClient.put(`/api/teams/${made.id}/members`, { members: [{ userId: b.id, isLead: false }] });
    expect(again.body.team).toMatchObject({ memberCount: 1, leads: [] });
    expect((await t.db.query("SELECT 1 FROM audit_log WHERE action = 'team.members_set'")).length).toBe(2);
  });

  test('refuse a lead who is not a team lead, a repeated person, a deactivated person and an unknown person', async () => {
    const made = await createTeam(t.db);
    const learnerOnly = await createUser(t.db, { role: 'learner' });
    const gone = await createUser(t.db, { status: 'deactivated' });
    const put = (members) => adminClient.put(`/api/teams/${made.id}/members`, { members });
    expect((await put([{ userId: learnerOnly.id, isLead: true }])).status).toBe(400);
    expect((await put([{ userId: learnerOnly.id }, { userId: learnerOnly.id }])).status).toBe(400);
    expect((await put([{ userId: gone.id }])).status).toBe(400);
    expect((await put([{ userId: 999999 }])).status).toBe(400);
    expect((await adminClient.put(`/api/teams/${made.id}/members`, { members: 'everyone' })).status).toBe(400);
    expect((await adminClient.put('/api/teams/999999/members', { members: [] })).status).toBe(404);
  });
});
