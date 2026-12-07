import { courseScope } from './assignments.js';

const marks = (items) => items.map(() => '?').join(',');

/**
 * The courses of these bundles in order, each marked with whether this scope may be told of it (courseScope `seen`).
 * A bundle can hold courses a lead may not see: another team's with nothing published, added by an admin.
 */
async function coursesOf(db, scope, bundleIds) {
  const { seen, params } = courseScope(scope);
  const rows = await db.query(
    `SELECT bc.bundle_id, bc.course_id, ${seen} AS seen FROM bundle_courses bc JOIN courses c ON c.id = bc.course_id
     WHERE bc.bundle_id IN (${marks(bundleIds)}) ORDER BY bc.position, bc.course_id`, [...params, ...bundleIds]);
  return rows.map((r) => ({ bundleId: r.bundle_id, courseId: r.course_id, seen: Boolean(Number(r.seen)) }));
}

/**
 * The bundles this person may see, with their courses and whether they may edit them (admins: all; leads: L2).
 * Courses the person may not see are only counted, in `hiddenCourses`.
 */
export async function listBundles(db, scope) {
  const own = scope.teamIds.length ? `b.team_id IN (${marks(scope.teamIds)})` : '1 = 0';
  const bundles = await db.query(
    `SELECT b.id, b.name, b.team_id, t.name AS team_name FROM bundles b LEFT JOIN teams t ON t.id = b.team_id
     ${scope.isAdmin ? '' : `WHERE b.team_id IS NULL OR ${own}`} ORDER BY b.name, b.id`, scope.isAdmin ? [] : scope.teamIds);
  if (!bundles.length) return [];
  const courses = await coursesOf(db, scope, bundles.map((b) => b.id));
  return bundles.map((b) => {
    const inside = courses.filter((c) => c.bundleId === b.id);
    const courseIds = inside.filter((c) => c.seen).map((c) => c.courseId);
    return {
      id: b.id, name: b.name, teamId: b.team_id, teamName: b.team_name,
      courseIds, hiddenCourses: inside.length - courseIds.length,
      editable: scope.isAdmin || (b.team_id !== null && scope.teamIds.includes(b.team_id)),
    };
  });
}

/**
 * Locks a bundle until the transaction ends; false when it is gone. Take it first, before any user row, whenever a
 * bundle is given, applied, changed or deleted, so that nobody changes a bundle while someone is being given it (L4).
 */
export async function lockBundle(tx, bundleId) {
  const rows = await tx.query('SELECT id FROM bundles WHERE id = ? FOR UPDATE', [bundleId]);
  return rows.length > 0;
}

/**
 * True when a team lead may not change or delete this bundle (L4): a holder was given it by an administrator, or is on
 * none of the lead's teams. Call after lockBundle.
 */
export async function lockedForLead(db, scope, bundleId) {
  const own = scope.teamIds.length ? `tm.team_id IN (${marks(scope.teamIds)})` : '1 = 0';
  const rows = await db.query(
    `SELECT 1 FROM user_bundles ub WHERE ub.bundle_id = ? AND ub.revoked_at IS NULL
       AND (ub.by_admin = 1 OR NOT EXISTS (SELECT 1 FROM team_members tm WHERE tm.user_id = ub.user_id AND ${own})) LIMIT 1`,
    [bundleId, ...scope.teamIds]);
  return rows.length > 0;
}

/**
 * Replaces the courses of a bundle with `courseIds`, keeping those this scope cannot see where they were. Returns the
 * new list, or null when a course not already in the bundle (as far as the scope can see) may not be assigned by it:
 * a hidden course is refused the same way whether the bundle holds it or not. Call after lockBundle.
 */
export async function setBundleCourses(tx, scope, bundleId, courseIds) {
  const current = await coursesOf(tx, scope, [bundleId]);
  const kept = new Set(current.filter((c) => c.seen).map((c) => c.courseId));
  const added = courseIds.filter((id) => !kept.has(id));
  if (added.length) {
    const { where, params } = courseScope(scope);
    const allowed = await tx.query(`SELECT c.id FROM courses c WHERE c.id IN (${marks(added)}) AND ${where}`, [...added, ...params]);
    if (allowed.length !== added.length) return null;
  }
  const next = [...courseIds];
  current.forEach((c, index) => { if (!c.seen) next.splice(index, 0, c.courseId); });

  // One row at a time by its full key: deleting or updating a range would lock gaps that another bundle's change then
  // waits to insert into, and the two would deadlock.
  const before = new Set(current.map((c) => c.courseId));
  for (const id of before) {
    if (!next.includes(id)) await tx.query('DELETE FROM bundle_courses WHERE bundle_id = ? AND course_id = ?', [bundleId, id]);
  }
  for (const [index, id] of next.entries()) {
    if (before.has(id)) await tx.query('UPDATE bundle_courses SET position = ? WHERE bundle_id = ? AND course_id = ?', [index + 1, bundleId, id]);
    else await tx.query('INSERT INTO bundle_courses (bundle_id, course_id, position) VALUES (?, ?, ?)', [bundleId, id, index + 1]);
  }
  return next;
}
