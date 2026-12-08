import { enqueue } from '../jobs.js';
import { audit } from './audit.js';

/** A team_lead who leads the team and is active, or invited and on the way (L11). */
export async function hasLead(db, teamId) {
  const [{ leads }] = await db.query(
    `SELECT COUNT(*) AS leads FROM team_members tm JOIN users u ON u.id = tm.user_id
     WHERE tm.team_id = ? AND tm.is_lead = 1 AND u.role = 'team_lead' AND u.status IN ('active', 'invited')`, [teamId]);
  return Number(leads) > 0;
}

/** The teams this person leads, to be read when withHandover asks. */
export const teamsLedBy = (tx, userId) => async () =>
  (await tx.query('SELECT team_id FROM team_members WHERE user_id = ? AND is_lead = 1 ORDER BY team_id', [userId])).map((row) => row.team_id);

/**
 * Runs `change` inside the caller's transaction. Every team of teamsAtRisk() that had a lead before it and has none
 * after it is audited and every active admin is told. Nothing else moves: courses, bundles and assignments stay (L12).
 *
 * Every change that can take a lead away goes through here, and they take turns on one row of app_locks. Without that,
 * two leads of one team removed at the same moment would each still see the other, and nobody would be told.
 * Call this first in the transaction, before any read or write:
 * - a plain SELECT fixes what the transaction sees from then on, so one made before the lock would be out of date;
 * - nothing else ever takes this row, and whoever waits for it holds no other lock yet, so it cannot deadlock.
 */
export async function withHandover(tx, teamsAtRisk, actorId, change) {
  await tx.query("SELECT name FROM app_locks WHERE name = 'team_leads' FOR UPDATE");
  const led = [];
  for (const teamId of await teamsAtRisk()) if (await hasLead(tx, teamId)) led.push(teamId);
  const result = await change();
  for (const teamId of led) {
    if (await hasLead(tx, teamId)) continue;
    const admins = await tx.query("SELECT id FROM users WHERE role = 'admin' AND status = 'active' ORDER BY id");
    for (const admin of admins) await enqueue(tx, 'send_email', { kind: 'handover', userId: admin.id, teamId });
    await audit(tx, actorId, 'team.no_lead', 'team', teamId);
  }
  return result;
}
