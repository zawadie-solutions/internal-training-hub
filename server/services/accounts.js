export const publicUser = (row) => ({ id: row.id, email: row.email, name: row.name, role: row.role });

export async function membershipsOf(db, userId) {
  const rows = await db.query(
    `SELECT t.id, t.name, tm.is_lead FROM team_members tm JOIN teams t ON t.id = tm.team_id
     WHERE tm.user_id = ? ORDER BY t.name`,
    [userId],
  );
  return rows.map((row) => ({ id: row.id, name: row.name, isLead: Boolean(row.is_lead) }));
}
