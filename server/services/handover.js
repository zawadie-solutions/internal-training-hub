import { enqueue } from '../jobs.js';
import { audit } from './audit.js';

/** A membership `tm` of the user `u` that makes them a lead of the team. The Teams screen uses the same rule. */
export const LEADS = "tm.is_lead = 1 AND u.role = 'team_lead'";

/** A team_lead who leads the team and is active, or invited and on the way (L11). */
export async function hasLead(db, teamId) {
  const [{ leads }] = await db.query(
    `SELECT COUNT(*) AS leads FROM team_members tm JOIN users u ON u.id = tm.user_id
     WHERE tm.team_id = ? AND ${LEADS} AND u.status IN ('active', 'invited')`, [teamId]);
  return Number(leads) > 0;
}

/** The teams this person leads, to be read when withHandover asks. */
export const teamsLedBy = (userId) => async (tx) =>
  (await tx.query('SELECT team_id FROM team_members WHERE user_id = ? AND is_lead = 1 ORDER BY team_id', [userId])).map((row) => row.team_id);

// Always takes a lock on the row itself, putting the row back if it is missing. SELECT ... FOR UPDATE of a missing row
// would lock only the gap, which two transactions can hold at once.
const TAKE_TURN = "INSERT INTO app_locks (name) VALUES ('team_leads') ON DUPLICATE KEY UPDATE name = name";

/**
 * Runs `change(tx)` in a transaction and returns its result. Every team of `teamsAtRisk(tx)` that had a lead before it
 * and has none after it is audited and every active admin is told. Nothing else moves: courses, bundles and assignments
 * stay (L12).
 *
 * Every change that can take a lead away goes through here, and they take turns on one row of app_locks. Without that,
 * two leads of one team removed at the same moment would each still see the other, and nobody would be told.
 * - The row is locked before anything is read: a plain SELECT fixes what the transaction sees from then on. So read
 *   whatever the change depends on inside `change`.
 * - Only this function takes this row: for the turn, and just before it for a moment, as the INSERT IGNORE locks the
 *   row it finds (so it too can wait for a turn under way). Whoever waits holds no other lock, so it cannot deadlock.
 */
export async function withHandover(db, teamsAtRisk, actorId, change) {
  // A missing row is put back, and committed, before the transaction. Were it put back inside one that then failed,
  // those waiting for it would deadlock with each other.
  await db.query("INSERT IGNORE INTO app_locks (name) VALUES ('team_leads')");
  return db.transaction(async (tx) => {
    await tx.query(TAKE_TURN);
    const led = [];
    for (const teamId of await teamsAtRisk(tx)) if (await hasLead(tx, teamId)) led.push(teamId);
    const result = await change(tx);
    for (const teamId of led) {
      if (await hasLead(tx, teamId)) continue;
      const admins = await tx.query("SELECT id FROM users WHERE role = 'admin' AND status = 'active' ORDER BY id");
      for (const admin of admins) await enqueue(tx, 'send_email', { kind: 'handover', userId: admin.id, teamId });
      await audit(tx, actorId, 'team.no_lead', 'team', teamId);
    }
    return result;
  });
}
