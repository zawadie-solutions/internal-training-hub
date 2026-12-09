/**
 * Membership alone: a team's training is open to admins and to the team's members (decision S5, S6). The Teams screen
 * also unlocks a team for someone who can open one of its courses through a holding (openTeamIds in learning.js).
 */
export const isTeamLocked = (user, isMemberOfTeam) => !(user.role === 'admin' || isMemberOfTeam);

const RESOURCE_SQL = {
  course: 'SELECT c.team_id, c.id AS course_id FROM courses c WHERE c.id = ?',
  lesson: `SELECT c.team_id, c.id AS course_id, l.id AS lesson_id, l.kind AS lesson_kind
           FROM lessons l JOIN courses c ON c.id = l.course_id WHERE l.id = ?`,
  version: `SELECT c.team_id, c.id AS course_id, l.id AS lesson_id, l.kind AS lesson_kind, v.id AS version_id, v.status AS version_status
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

/** The active people who may review a version of this team's lesson: admins and the team's leads, except one person. */
export async function reviewerIds(db, teamId, exceptUserId) {
  const rows = await db.query(
    `SELECT u.id FROM users u WHERE u.status = 'active' AND u.id <> ?
       AND (u.role = 'admin' OR (u.role = 'team_lead'
         AND EXISTS (SELECT 1 FROM team_members tm WHERE tm.user_id = u.id AND tm.team_id = ? AND tm.is_lead = 1)))
     ORDER BY u.id`, [exceptUserId, teamId]);
  return rows.map((row) => row.id);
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
 * This is the management rule only: being a learner or a member of the team gives no access here.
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
  if (row.lesson_kind) access.lessonKind = row.lesson_kind;
  if (row.version_id) { access.versionId = row.version_id; access.versionStatus = row.version_status; }
  if (row.video_id) access.videoId = row.video_id;
  if (row.material_id) access.materialId = row.material_id;
  return access;
}
