import mysql from 'mysql2/promise';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { sendEmailHandler } from '../server/handlers/sendEmail.js';
import { addMember, createTeam, createUser, queuedEmails, signedIn } from './helpers/accounts.js';
import { createTestApp } from './helpers/app.js';
import { testConfig } from './helpers/config.js';
import { createCourse, createLesson } from './helpers/content.js';
import { race } from './helpers/race.js';

let t, adminUser, admin2User, admin, admin2;
beforeAll(async () => {
  t = await createTestApp();
  adminUser = await createUser(t.db, { role: 'admin' });
  admin2User = await createUser(t.db, { role: 'admin' });
  await createUser(t.db, { role: 'admin', status: 'invited' });       // neither of these two is told
  await createUser(t.db, { role: 'admin', status: 'deactivated' });
  admin = await signedIn(t.app, adminUser.email);
  admin2 = await signedIn(t.app, admin2User.email);
});
afterAll(async () => { await t?.drop(); });
beforeEach(async () => {
  await t.db.query('DELETE FROM jobs');
  await t.db.query('DELETE FROM audit_log');
});

const leadUser = (status) => createUser(t.db, { role: 'team_lead', status });
/** A new team with these people as its leads. */
async function teamLedBy(...leads) {
  const team = await createTeam(t.db);
  for (const lead of leads) await addMember(t.db, team.id, lead.id, true);
  return team;
}

const deactivate = (user, by = admin) => by.post(`/api/users/${user.id}/deactivate`);
const patch = (user, body, by = admin) => by.patch(`/api/users/${user.id}`, body);
const putMembers = (team, members, by = admin) =>
  by.put(`/api/teams/${team.id}/members`, { members: members.map(([user, isLead]) => ({ userId: user.id, isLead })) });

/** Who was emailed about which team, in a fixed order. */
const told = async () => (await queuedEmails(t.db)).filter((e) => e.kind === 'handover')
  .map((e) => [e.teamId, e.userId]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
const bothAdmins = (...teams) => teams.flatMap((team) => [[team.id, adminUser.id], [team.id, admin2User.id]]);
const noLeadAudits = async () => (await t.db.query(
  "SELECT actor_id, target_type, target_id FROM audit_log WHERE action = 'team.no_lead' ORDER BY target_id, id"))
  .map((row) => [row.target_type, Number(row.target_id), Number(row.actor_id)]);

async function expectToldAbout(...teams) {
  expect(await told()).toEqual(bothAdmins(...teams));
  expect(await noLeadAudits()).toEqual(teams.map((team) => ['team', team.id, adminUser.id]));
}
async function expectNothing() {
  expect(await told()).toEqual([]);
  expect(await noLeadAudits()).toEqual([]);
}

const WAYS_TO_LOSE_A_LEAD = [
  ['deactivating them', (lead) => deactivate(lead)],
  ['removing them from the team on the People screen', (lead) => patch(lead, { teams: [] })],
  ['removing them from the team on the Teams screen', (_lead, team) => putMembers(team, [])],
  ['keeping them as a member but not lead, on the People screen', (lead, team) => patch(lead, { teams: [{ teamId: team.id, isLead: false }] })],
  ['keeping them as a member but not lead, on the Teams screen', (lead, team) => putMembers(team, [[lead, false]])],
  ['changing their role to learner', (lead) => patch(lead, { role: 'learner' })],
  ['changing their role and teams together', (lead, team) => patch(lead, { role: 'learner', teams: [{ teamId: team.id, isLead: false }] })],
];

describe('admins are told when a team is left without a lead (L11, FR-ADM-01, FR-TEAM-01)', () => {
  test.each(WAYS_TO_LOSE_A_LEAD)('%s: one email to each active admin and one audit entry', async (_name, send) => {
    const lead = await leadUser();
    const team = await teamLedBy(lead);
    expect((await send(lead, team)).status).toBe(200);
    await expectToldAbout(team);
  });

  test('a lead who is only invited counts, so deactivating them is told as well', async () => {
    const lead = await leadUser('invited');
    const team = await teamLedBy(lead);
    expect((await deactivate(lead)).status).toBe(200);
    await expectToldAbout(team);
  });

  test('a lead of two teams: each team left without a lead is told about, and no other', async () => {
    const lead = await leadUser();
    const first = await teamLedBy(lead);
    const second = await teamLedBy(lead);
    await teamLedBy(lead, await leadUser());
    expect((await deactivate(lead)).status).toBe(200);
    await expectToldAbout(first, second);
  });

  test('a lead who becomes an admin is told too', async () => {
    const lead = await leadUser();
    const team = await teamLedBy(lead);
    expect((await patch(lead, { role: 'admin' })).status).toBe(200);
    expect(await told()).toEqual([...bothAdmins(team), [team.id, lead.id]]);
    await t.db.query("UPDATE users SET role = 'learner' WHERE id = ?", [lead.id]);
  });

  test.each(['active', 'invited'])('nothing when another %s lead remains', async (status) => {
    // The Teams screen sends the whole list, so the other lead is on it.
    const changes = [
      (lead) => deactivate(lead),
      (lead) => patch(lead, { teams: [] }),
      (lead) => patch(lead, { role: 'learner' }),
      (_lead, team, other) => putMembers(team, [[other, true]]),
      (lead, team, other) => putMembers(team, [[other, true], [lead, false]]),
    ];
    for (const change of changes) {
      const lead = await leadUser();
      const other = await leadUser(status);
      const team = await teamLedBy(lead, other);
      expect((await change(lead, team, other)).status).toBe(200);
    }
    await expectNothing();
  });

  test('nothing when the person led no team, or the team had no lead before', async () => {
    const lead = await leadUser();
    const team = await teamLedBy(await leadUser('deactivated'));
    await addMember(t.db, team.id, lead.id, false);
    expect((await putMembers(team, [])).status).toBe(200);
    await addMember(t.db, team.id, lead.id, false);
    expect((await patch(lead, { role: 'learner' })).status).toBe(200);
    expect((await deactivate(lead)).status).toBe(200);
    await expectNothing();
  });

  test('nothing when the change is refused, and the answers are as before', async () => {
    const lead = await leadUser();
    const gone = await leadUser('deactivated');
    const team = await teamLedBy(lead);
    const refusals = [
      [await patch(lead, { role: 'learner', teams: [{ teamId: team.id, isLead: true }] }), 400, 'Only team leads can lead a team.'],
      [await patch(lead, {}), 400, 'Nothing to change.'],
      [await putMembers(team, [[gone, false]]), 400, 'One of the people does not exist or is deactivated.'],
      [await deactivate(gone), 409, 'This person is already deactivated.'],
      [await deactivate(adminUser), 409, 'You cannot deactivate yourself.'],
      [await patch(adminUser, { role: 'learner' }), 409, 'You cannot change your own role.'],
    ];
    for (const [res, status, error] of refusals) expect([res.status, res.body.error]).toEqual([status, error]);
    await expectNothing();
  });
});

describe('the team keeps what its lead made (L12, FR-ASN-01, FR-ASN-02)', () => {
  test('courses, bundles and assignments stay; another lead manages them and the former lead cannot', async () => {
    const former = await leadUser();
    const remaining = await leadUser();
    const member = await createUser(t.db);
    const team = await teamLedBy(former, remaining);
    await addMember(t.db, team.id, member.id);
    const courseId = await createCourse(t.db, team.id);
    await createLesson(t.db, courseId);

    const formerClient = await signedIn(t.app, former.email);
    const holding = `/api/assignments/users/${member.id}/courses/${courseId}`;
    expect((await formerClient.put(holding, { dueDate: '2027-02-01' })).status).toBe(200);
    const created = await formerClient.post('/api/bundles', { name: 'Starters', teamId: team.id, courseIds: [courseId] });
    expect(created.status).toBe(201);
    const bundleUrl = `/api/bundles/${created.body.bundle.id}`;

    const kept = async () => ({
      courses: await t.db.query('SELECT id, team_id, title, status FROM courses WHERE team_id = ?', [team.id]),
      bundles: await t.db.query('SELECT id, name, team_id FROM bundles WHERE team_id = ?', [team.id]),
      assignments: await t.db.query('SELECT user_id, course_id, due_date, by_admin, assigned_by, revoked_at FROM assignments WHERE user_id = ?', [member.id]),
    });
    const before = await kept();
    expect((await patch(former, { teams: [] })).status).toBe(200);
    expect(await kept()).toEqual(before);

    expect((await formerClient.put(holding, {})).status).toBe(404);
    expect((await formerClient.delete(holding)).status).toBe(404);
    expect((await formerClient.patch(bundleUrl, { name: 'Mine' })).status).toBe(404);
    expect((await formerClient.delete(bundleUrl, { confirm: true })).status).toBe(404);

    const remainingClient = await signedIn(t.app, remaining.email);
    expect((await remainingClient.put(holding, { dueDate: '2027-03-01' })).status).toBe(200);
    expect((await remainingClient.patch(bundleUrl, { name: 'Welcome' })).status).toBe(200);
    expect((await remainingClient.delete(holding)).status).toBe(204);
  });
});

describe('requests at the same moment (L11)', () => {
  // Every one of these requests records itself in the audit log, which waits for the acting admin's row. Holding both
  // rows keeps each transaction open until the other is under way: either waiting at its own audit entry, or waiting
  // for the one ahead of it.
  const together = (sends) => race(
    t.dbConfig,
    [['SELECT id FROM users WHERE id IN (?, ?) FOR UPDATE', [adminUser.id, admin2User.id]]],
    sends,
    { alsoWaiting: 'INSERT INTO audit_log%' },
  );

  test.each([
    ['both are deactivated', (one, two) => [() => deactivate(one), () => deactivate(two, admin2)]],
    ['one changes role and the other leaves', (one, two) => [() => patch(one, { role: 'learner' }), () => patch(two, { teams: [] }, admin2)]],
    ['one is deactivated while the other is made a plain member', (one, two, team) =>
      [() => deactivate(one), () => patch(two, { teams: [{ teamId: team.id, isLead: false }] }, admin2)]],
  ])('a team with two leads: %s, and the admins are told once', async (_name, requests) => {
    const one = await leadUser();
    const two = await leadUser();
    const team = await teamLedBy(one, two);
    const answers = await together(requests(one, two, team));
    expect(answers.map((a) => a.status)).toEqual([200, 200]);
    expect(await told()).toEqual(bothAdmins(team));
    expect(await noLeadAudits()).toHaveLength(1);
  });

  // The Teams screen waits for rows of the members, so here the requests queue behind one another instead.
  test('the Teams screen and the People screen each taking one lead away: told once', async () => {
    const one = await leadUser();
    const two = await leadUser();
    const team = await teamLedBy(one, two);
    const answers = await together([
      () => putMembers(team, [[one, true], [two, false]]),
      () => patch(one, { role: 'learner' }, admin2),
    ]);
    expect(answers.map((a) => a.status)).toEqual([200, 200]);
    expect(await told()).toEqual(bothAdmins(team));
    expect(await noLeadAudits()).toHaveLength(1);
  });

  // What makes the above safe from deadlocks: a request still waiting for its turn holds no lock another could need.
  test('a request waiting for its turn holds no row of the people or teams it will change', async () => {
    const lead = await leadUser();
    const team = await teamLedBy(lead);
    for (const send of [() => deactivate(lead), () => patch(lead, { teams: [] }), () => putMembers(team, [])]) {
      const gate = await mysql.createConnection(t.dbConfig);
      let pending;
      let answered = false;
      try {
        await gate.beginTransaction();
        await gate.execute("SELECT name FROM app_locks WHERE name = 'team_leads' FOR UPDATE");
        pending = send().then((res) => { answered = true; return res; });
        await new Promise((resolve) => { setTimeout(resolve, 300); });
        expect(answered).toBe(false);
        await gate.execute('SELECT id FROM users WHERE id IN (?, ?) FOR UPDATE NOWAIT', [lead.id, adminUser.id]);
        await gate.execute('SELECT id FROM teams WHERE id = ? FOR UPDATE NOWAIT', [team.id]);
        await gate.execute('SELECT id FROM team_members WHERE team_id = ? FOR UPDATE NOWAIT', [team.id]);
        await gate.commit();
      } finally {
        await gate.end();
      }
      expect((await pending).status).toBe(200);
      await t.db.query("UPDATE users SET status = 'active' WHERE id = ?", [lead.id]);
      await t.db.query('DELETE FROM team_members WHERE team_id = ?', [team.id]);
      await addMember(t.db, team.id, lead.id, true);
      admin = await signedIn(t.app, adminUser.email);
    }
  });
});

describe('the handover email (L11)', () => {
  const config = testConfig({ appUrl: 'https://training.example.com' });
  async function send(payload) {
    const sent = [];
    await sendEmailHandler({ mailer: { send: async (m) => { sent.push(m); } }, config })(payload, { db: t.db });
    return sent;
  }

  test('names the team and links to the Teams screen', async () => {
    const team = await createTeam(t.db, 'Field Operations');
    const [message] = await send({ kind: 'handover', userId: adminUser.id, teamId: team.id });
    expect(message.to).toBe(adminUser.email);
    expect(message.subject).toBe('A team has no lead');
    expect(message.text).toContain('Field Operations');
    expect(message.text).toContain('https://training.example.com/teams');
  });

  test('is sent only to someone still an active admin, while the team exists and still has no lead', async () => {
    const team = await createTeam(t.db);
    const to = (user, teamId = team.id) => send({ kind: 'handover', userId: user.id, teamId });
    expect(await to(await createUser(t.db, { role: 'admin', status: 'deactivated' }))).toEqual([]);
    expect(await to(await createUser(t.db, { role: 'learner' }))).toEqual([]);
    expect(await to({ id: 999999 })).toEqual([]);
    expect(await to(adminUser, 999999)).toEqual([]);
    await addMember(t.db, team.id, (await leadUser('invited')).id, true);
    expect(await to(adminUser)).toEqual([]);
  });
});
