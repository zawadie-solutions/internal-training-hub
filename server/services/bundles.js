const marks = (items) => items.map(() => '?').join(',');

/** The bundles this person may see, with their courses and whether they may edit them (admins: all; leads: L2). */
export async function listBundles(db, scope) {
  const own = scope.teamIds.length ? `b.team_id IN (${marks(scope.teamIds)})` : '1 = 0';
  const bundles = await db.query(
    `SELECT b.id, b.name, b.team_id, t.name AS team_name FROM bundles b LEFT JOIN teams t ON t.id = b.team_id
     ${scope.isAdmin ? '' : `WHERE b.team_id IS NULL OR ${own}`} ORDER BY b.name, b.id`, scope.isAdmin ? [] : scope.teamIds);
  if (!bundles.length) return [];
  const courses = await db.query(`SELECT bundle_id, course_id FROM bundle_courses WHERE bundle_id IN (${marks(bundles)}) ORDER BY position`, bundles.map((b) => b.id));
  return bundles.map((b) => ({
    id: b.id, name: b.name, teamId: b.team_id, teamName: b.team_name,
    courseIds: courses.filter((c) => c.bundle_id === b.id).map((c) => c.course_id),
    editable: scope.isAdmin || (b.team_id !== null && scope.teamIds.includes(b.team_id)),
  }));
}
