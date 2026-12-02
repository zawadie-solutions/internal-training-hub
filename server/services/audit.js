/** Never put passwords, tokens or links in `details`. */
export async function audit(db, actorId, action, targetType, targetId = null, details = {}) {
  await db.query(
    'INSERT INTO audit_log (actor_id, action, target_type, target_id, details) VALUES (?, ?, ?, ?, ?)',
    [actorId, action, targetType, targetId, JSON.stringify(details)],
  );
}
