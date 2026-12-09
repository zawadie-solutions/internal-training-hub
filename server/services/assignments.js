import { toId } from '../validate.js';
import { manageableTeamIds } from './permissions.js';

const HOLDINGS = { course: { table: 'assignments', column: 'course_id' }, bundle: { table: 'user_bundles', column: 'bundle_id' } };
const marks = (items) => items.map(() => '?').join(',');

/** A date as YYYY-MM-DD, null for none, undefined when it is not a real date. */
export function parseDueDate(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : undefined;
}

/** Who this person may assign for (L1): an admin everyone, a lead the teams they lead. */
export async function scopeFor(db, user) {
  return { userId: user.id, isAdmin: user.role === 'admin', teamIds: await manageableTeamIds(db, user) };
}

/** A person this scope may change the training of: not deactivated, and for a lead a member of a team they lead. */
export async function assignablePerson(db, scope, rawId) {
  const id = toId(rawId);
  if (!id) return null;
  const inScope = scope.isAdmin ? '1 = 1'
    : scope.teamIds.length ? `EXISTS (SELECT 1 FROM team_members tm WHERE tm.user_id = u.id AND tm.team_id IN (${marks(scope.teamIds)}))` : '1 = 0';
  const [row] = await db.query(`SELECT u.id FROM users u WHERE u.id = ? AND u.status <> 'deactivated' AND ${inScope}`,
    [id, ...(scope.isAdmin ? [] : scope.teamIds)]);
  return row ?? null;
}

/**
 * SQL about courses `c` for this scope. `seen`: the courses the person may be told of (admins all; leads their own
 * teams' and any with a published lesson), archived or not. `where`: those that may be assigned, so active ones too.
 * Both take `params`.
 */
export function courseScope(scope) {
  const published = `EXISTS (SELECT 1 FROM lessons l JOIN lesson_versions v ON v.id = l.published_version_id AND v.lesson_id = l.id AND v.status = 'published' WHERE l.course_id = c.id)`;
  const own = scope.teamIds.length ? `c.team_id IN (${marks(scope.teamIds)})` : '1 = 0';
  const seen = scope.isAdmin ? '1 = 1' : `(${own} OR ${published})`;
  return { where: `c.status = 'active' AND ${seen}`, seen, params: scope.isAdmin ? [] : [...scope.teamIds], published };
}

async function findCourse(db, rawId, condition, params) {
  const id = toId(rawId);
  if (!id) return null;
  const [row] = await db.query(`SELECT c.id FROM courses c WHERE c.id = ? AND ${condition}`, [id, ...params]);
  return row ?? null;
}

export async function assignableCourse(db, scope, rawId) {
  const { where, params } = courseScope(scope);
  return findCourse(db, rawId, where, params);
}

/** A course whose holdings this person may see and remove. It may be archived by now. */
export async function visibleCourse(db, scope, rawId) {
  const { seen, params } = courseScope(scope);
  return findCourse(db, rawId, seen, params);
}

/** A bundle this person may see and assign: company-wide ones and their teams' (admins: all). */
export async function visibleBundle(db, scope, rawId) {
  const id = toId(rawId);
  if (!id) return null;
  const [row] = await db.query('SELECT id, name, team_id FROM bundles WHERE id = ?', [id]);
  if (!row) return null;
  return scope.isAdmin || row.team_id === null || scope.teamIds.includes(row.team_id) ? row : null;
}

/*
 * Lock order for a change to training: the course or bundle row, then user rows in ascending id. The holding itself is
 * read with FOR UPDATE, so it is current whatever the transaction read before.
 */

/** Before lockPerson when giving a course: saving into a course locks its row first, then touches its author's row. */
export const lockCourse = (tx, courseId) => tx.query('SELECT id FROM courses WHERE id = ? LOCK IN SHARE MODE', [courseId]);

/**
 * Locks the people named, so two changes to one person's training cannot cross. Name the person and whoever is acting:
 * saving assigned_by and the audit entry share-locks the actor's row, so two people assigning to each other at the same
 * moment would otherwise deadlock.
 */
export async function lockPerson(tx, ...userIds) {
  for (const id of [...new Set(userIds)].sort((a, b) => a - b)) await tx.query('SELECT id FROM users WHERE id = ? FOR UPDATE', [id]);
}

/** Gives or changes a holding. `kind` is 'course' or 'bundle'. Call after lockPerson. */
export async function setHolding(tx, kind, { scope, userId, targetId, dueDate, keepDate = false }) {
  const { table, column } = HOLDINGS[kind];
  const byAdmin = scope.isAdmin ? 1 : 0;
  // Insert first, read second. FOR UPDATE on a row that does not exist yet locks the gap it would go in, and two
  // people giving training for the first time at the same moment then deadlock on their inserts.
  try {
    await tx.query(`INSERT INTO ${table} (user_id, ${column}, due_date, by_admin, assigned_by) VALUES (?, ?, ?, ?, ?)`, [userId, targetId, dueDate, byAdmin, scope.userId]);
    return 'created';
  } catch (err) {
    if (err.code !== 'ER_DUP_ENTRY') throw err;
  }
  const [row] = await tx.query(`SELECT id, by_admin, revoked_at FROM ${table} WHERE user_id = ? AND ${column} = ? FOR UPDATE`, [userId, targetId]);
  if (row.revoked_at === null) {
    if (row.by_admin && !scope.isAdmin) return 'locked';                  // L3
    if (keepDate) return 'kept';                                          // L5: applying a bundle never changes a date
  }
  await tx.query(`UPDATE ${table} SET due_date = ?, by_admin = ?, assigned_by = ?, revoked_at = NULL WHERE id = ?`, [dueDate, byAdmin, scope.userId, row.id]);
  return row.revoked_at === null ? 'updated' : 'created';
}

/** Ends a holding but keeps its row, and with it nothing of the person's progress is touched. Call after lockPerson. */
export async function removeHolding(tx, kind, { scope, userId, targetId }) {
  const { table, column } = HOLDINGS[kind];
  const [row] = await tx.query(`SELECT id, by_admin FROM ${table} WHERE user_id = ? AND ${column} = ? AND revoked_at IS NULL FOR UPDATE`, [userId, targetId]);
  if (!row) return 'none';
  if (row.by_admin && !scope.isAdmin) return 'locked';
  await tx.query(`UPDATE ${table} SET revoked_at = UTC_TIMESTAMP(3) WHERE id = ?`, [row.id]);
  return 'removed';
}
