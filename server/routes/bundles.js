import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { lockCourse, lockPerson, parseDueDate, scopeFor, setHolding, visibleBundle } from '../services/assignments.js';
import { audit } from '../services/audit.js';
import { listBundles, lockBundle, lockedForLead, setBundleCourses } from '../services/bundles.js';
import { cleanName, toId } from '../validate.js';

const LOCKED = 'Someone was given this bundle by an administrator, or is no longer on your team. Ask an administrator to change it.';
const BAD_NAME = 'Enter a bundle name of up to 120 characters.';
const BAD_COURSES = 'Courses must be a list of up to 100 different courses.';

/** The ids as numbers, or null when this is not a list of at most 100 distinct ids. */
function readCourseIds(value) {
  if (!Array.isArray(value) || value.length > 100) return null;
  const ids = value.map(toId);
  return ids.every(Boolean) && new Set(ids).size === ids.length ? ids : null;
}

/** Bundles (FR-ASN-02): admins make any, team leads those of the teams they lead (L2). Listed by /api/assignments/options. */
export function bundlesRouter({ db }) {
  const router = Router();
  router.use(requireAuth, requireRole('admin', 'team_lead'));
  router.use(async (req, _res, next) => { req.scope = await scopeFor(db, req.auth.user); next(); });
  const missing = (res) => res.status(404).json({ error: 'Not found.' });
  const bad = (res, error) => res.status(400).json({ error });
  const reply = async (req, res, id, status = 200) =>
    res.status(status).json({ bundle: (await listBundles(db, req.scope)).find((b) => b.id === id) });

  /** For changing or deleting: sets req.bundle. A lead sees company-wide bundles but may not touch them. */
  const editable = async (req, res, next) => {
    const bundle = await visibleBundle(db, req.scope, req.params.id);
    if (!bundle) return missing(res);
    if (!req.scope.isAdmin && bundle.team_id === null) return res.status(403).json({ error: 'Only an administrator can change a company-wide bundle.' });
    req.bundle = bundle;
    return next();
  };

  router.post('/', async (req, res) => {
    const { scope } = req;
    const name = cleanName(req.body?.name);
    if (!name) return bad(res, BAD_NAME);
    const courseIds = readCourseIds(req.body?.courseIds);
    if (!courseIds) return bad(res, BAD_COURSES);
    const rawTeam = req.body?.teamId ?? null;
    if (rawTeam === null && !scope.isAdmin) return bad(res, 'Choose a team for the bundle.');
    const teamId = rawTeam === null ? null : toId(rawTeam);
    if (rawTeam !== null && !scope.teamIds.includes(teamId)) return missing(res);

    const refused = new Error('a course may not be assigned');
    try {
      const created = await db.transaction(async (tx) => {
        const { insertId } = await tx.query('INSERT INTO bundles (name, team_id, created_by) VALUES (?, ?, ?)', [name, teamId, scope.userId]);
        if (!(await setBundleCourses(tx, scope, insertId, courseIds))) throw refused; // rolls the bundle back
        await audit(tx, scope.userId, 'bundle.create', 'bundle', insertId, { name, teamId, courseIds });
        return insertId;
      });
      return await reply(req, res, created, 201);
    } catch (err) {
      if (err === refused) return missing(res);
      throw err;
    }
  });

  router.patch('/:id', editable, async (req, res) => {
    const { scope, bundle } = req;
    const body = req.body ?? {};
    const name = body.name === undefined ? undefined : cleanName(body.name);
    if (name === null) return bad(res, BAD_NAME);
    const courseIds = body.courseIds === undefined ? undefined : readCourseIds(body.courseIds);
    if (courseIds === null) return bad(res, BAD_COURSES);
    const fields = [...(name === undefined ? [] : ['name']), ...(courseIds === undefined ? [] : ['courseIds'])];
    if (!fields.length) return bad(res, 'Nothing to change.');

    const outcome = await db.transaction(async (tx) => {
      if (!(await lockBundle(tx, bundle.id))) return 'missing';
      // The actor's row before any course row of the bundle: a delete of another bundle locks its holders first, and
      // must not be able to cross a change made by one of them. The courses before the actor: someone saving into a
      // course locks it first, then share-locks their own row.
      for (const id of [...(courseIds ?? [])].sort((a, b) => a - b)) await lockCourse(tx, id);
      await lockPerson(tx, scope.userId);
      if (!scope.isAdmin && (await lockedForLead(tx, scope, bundle.id))) return 'locked';
      const next = courseIds === undefined ? undefined : await setBundleCourses(tx, scope, bundle.id, courseIds);
      if (next === null) return 'missing'; // nothing has been written yet
      await tx.query('UPDATE bundles SET name = COALESCE(?, name), updated_at = CURRENT_TIMESTAMP(3) WHERE id = ?', [name ?? null, bundle.id]);
      await audit(tx, scope.userId, 'bundle.update', 'bundle', bundle.id, { fields, ...(name === undefined ? {} : { name }), ...(next ? { courseIds: next } : {}) });
      return 'saved';
    });
    if (outcome === 'locked') return res.status(409).json({ error: LOCKED });
    return outcome === 'saved' ? reply(req, res, bundle.id) : missing(res);
  });

  router.delete('/:id', editable, async (req, res) => {
    const { scope, bundle } = req;
    if (req.body?.confirm !== true) return bad(res, 'Confirm that you want to delete this bundle.');
    const outcome = await db.transaction(async (tx) => {
      if (!(await lockBundle(tx, bundle.id))) return 'missing';
      // Under the bundle lock nobody can become a holder, so this list is complete. Locking them keeps a removal of one
      // of these holdings from crossing the delete.
      const holders = await tx.query('SELECT user_id, revoked_at FROM user_bundles WHERE bundle_id = ?', [bundle.id]);
      await lockPerson(tx, scope.userId, ...holders.map((h) => h.user_id));
      if (!scope.isAdmin && (await lockedForLead(tx, scope, bundle.id))) return 'locked';
      const [{ name }] = await tx.query('SELECT name FROM bundles WHERE id = ?', [bundle.id]);
      await tx.query('DELETE FROM bundles WHERE id = ?', [bundle.id]);
      await audit(tx, scope.userId, 'bundle.delete', 'bundle', bundle.id, { name, holders: holders.filter((h) => h.revoked_at === null).length });
      return 'deleted';
    });
    if (outcome === 'locked') return res.status(409).json({ error: LOCKED });
    return outcome === 'deleted' ? res.status(204).end() : missing(res);
  });

  // The team's current members only (L7). A holding they already have keeps its date (L5).
  router.post('/:id/apply', async (req, res) => {
    const { scope } = req;
    const bundle = await visibleBundle(db, scope, req.params.id);
    const teamId = toId(req.body?.teamId);
    if (!bundle || !scope.teamIds.includes(teamId)) return missing(res);
    const dueDate = parseDueDate(req.body?.dueDate);
    if (dueDate === undefined) return bad(res, 'The due date must be a real date, as YYYY-MM-DD.');
    // Read before the transaction: inside it, the locks come before any plain read.
    const members = (await db.query(
      `SELECT u.id FROM team_members tm JOIN users u ON u.id = tm.user_id WHERE tm.team_id = ? AND u.status <> 'deactivated' ORDER BY u.id`,
      [teamId])).map((u) => u.id);

    const counts = await db.transaction(async (tx) => {
      if (!(await lockBundle(tx, bundle.id))) return null;
      await lockPerson(tx, scope.userId, ...members);
      const result = { assigned: 0, alreadyHad: 0, skipped: 0 };
      const counted = { created: 'assigned', kept: 'alreadyHad', updated: 'alreadyHad', locked: 'skipped' };
      for (const userId of members) {
        result[counted[await setHolding(tx, 'bundle', { scope, userId, targetId: bundle.id, dueDate, keepDate: true })]] += 1;
      }
      await audit(tx, scope.userId, 'bundle.apply', 'bundle', bundle.id, { teamId, dueDate, ...result });
      return result;
    });
    return counts ? res.json(counts) : missing(res);
  });

  return router;
}
