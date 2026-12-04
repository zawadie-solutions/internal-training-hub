/**
 * A team's content is locked unless the viewer is an admin or leads that team (spec section 4).
 * Learners see every team locked until M4 adds assignments, which will open the teams whose courses they hold.
 */
export const isTeamLocked = (user, isLeadOfTeam) => !(user.role === 'admin' || isLeadOfTeam);

const RESOURCE_SQL = {
  course: 'SELECT c.team_id, c.id AS course_id FROM courses c WHERE c.id = ?',
  lesson: `SELECT c.team_id, c.id AS course_id, l.id AS lesson_id
           FROM lessons l JOIN courses c ON c.id = l.course_id WHERE l.id = ?`,
  version: `SELECT c.team_id, c.id AS course_id, l.id AS lesson_id, v.id AS version_id, v.status AS version_status
            FROM lesson_versions v JOIN lessons l ON l.id = v.lesson_id JOIN courses c ON c.id = l.course_id WHERE v.id = ?`,
  video: `SELECT c.team_id, c.id AS course_id, l.id AS lesson_id, v.id AS version_id, v.status AS version_status, vd.id AS video_id
          FROM videos vd JOIN lesson_versions v ON v.id = vd.lesson_version_id
          JOIN lessons l ON l.id = v.lesson_id JOIN courses c ON c.id = l.course_id WHERE vd.id = ?`,
  material: `SELECT c.team_id, c.id AS course_id, l.id AS lesson_id, v.id AS version_id, v.status AS version_status, m.id AS material_id
             FROM materials m LEFT JOIN lesson_versions v ON v.id = m.lesson_version_id
             LEFT JOIN lessons l ON l.id = v.lesson_id JOIN courses c ON c.id = COALESCE(m.course_id, l.course_id) WHERE m.id = ?`,
};

export async function leadsTeam(db, userId, teamId) {
  const rows = await db.query('SELECT 1 FROM team_members WHERE user_id = ? AND team_id = ? AND is_lead = 1 LIMIT 1', [userId, teamId]);
  return rows.length > 0;
}

/** The teams whose content this person may create and change (spec section 4: admin all, lead own teams). */
export async function manageableTeamIds(db, user) {
  if (user.role === 'admin') return (await db.query('SELECT id FROM teams ORDER BY id')).map((row) => row.id);
  if (user.role !== 'team_lead') return [];
  return (await db.query('SELECT team_id FROM team_members WHERE user_id = ? AND is_lead = 1', [user.id])).map((row) => row.team_id);
}

/**
 * Resolves a content id to its team and says whether this person may manage it. Anything they may not manage,
 * and anything that does not exist, is null, so the caller answers 404 and never reveals that it exists.
 * M4 adds the learner rule (assigned content, published versions only) here.
 */
export async function contentAccess(db, user, kind, id) {
  const sql = RESOURCE_SQL[kind];
  if (!sql || !/^\d+$/.test(String(id ?? ''))) return null;
  const [row] = await db.query(sql, [id]);
  if (!row) return null;
  const canManage = user.role === 'admin' || (user.role === 'team_lead' && (await leadsTeam(db, user.id, row.team_id)));
  if (!canManage) return null;
  const access = { teamId: row.team_id, courseId: row.course_id, canManage: true };
  if (row.lesson_id) access.lessonId = row.lesson_id;
  if (row.version_id) { access.versionId = row.version_id; access.versionStatus = row.version_status; }
  if (row.video_id) access.videoId = row.video_id;
  if (row.material_id) access.materialId = row.material_id;
  return access;
}
