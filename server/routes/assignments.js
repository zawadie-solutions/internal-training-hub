import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { assignableCourse, assignablePerson, courseScope, lockCourse, lockPerson, parseDueDate, removeHolding, scopeFor, setHolding, visibleBundle, visibleCourse } from '../services/assignments.js';
import { audit } from '../services/audit.js';
import { listBundles, lockBundle } from '../services/bundles.js';

const marks = (items) => items.map(() => '?').join(',');
const LOCKED = 'An administrator assigned this, so only an administrator can change it.';
// find: what may be given. see: whose holding may be removed.
const KINDS = [
  { kind: 'course', path: 'courses', find: assignableCourse, see: visibleCourse },
  { kind: 'bundle', path: 'bundles', find: visibleBundle, see: visibleBundle },
];

/** Giving and removing training (FR-ASN-01). Admins for anyone, team leads for members of the teams they lead (L1). */
export function assignmentsRouter({ db }) {
  const router = Router();
  router.use(requireAuth, requireRole('admin', 'team_lead'));
  router.use(async (req, _res, next) => { req.scope = await scopeFor(db, req.auth.user); next(); });
  const missing = (res) => res.status(404).json({ error: 'Not found.' });

  router.get('/options', async (req, res) => {
    const { scope } = req;
    const { where, params, published } = courseScope(scope);
    const courses = await db.query(
      `SELECT c.id, c.title, t.name AS team_name, ${published} AS published FROM courses c JOIN teams t ON t.id = c.team_id WHERE ${where} ORDER BY t.name, c.title, c.id`, params);
    const teams = scope.teamIds.length ? await db.query(`SELECT id, name FROM teams WHERE id IN (${marks(scope.teamIds)}) ORDER BY name`, scope.teamIds) : [];
    res.json({
      courses: courses.map((c) => ({ id: c.id, title: c.title, teamName: c.team_name, published: Boolean(Number(c.published)) })),
      bundles: await listBundles(db, scope),
      teams,
    });
  });

  router.get('/people', async (req, res) => {
    const { scope } = req;
    if (!scope.isAdmin && !scope.teamIds.length) return res.json({ people: [] });
    const teamFilter = scope.isAdmin ? '' : `AND tm.team_id IN (${marks(scope.teamIds)})`;
    const params = scope.isAdmin ? [] : scope.teamIds;
    const memberships = await db.query(`SELECT tm.user_id, t.name FROM team_members tm JOIN teams t ON t.id = tm.team_id WHERE 1 = 1 ${teamFilter} ORDER BY t.name`, params);
    const ids = [...new Set(memberships.map((m) => m.user_id))];
    if (!scope.isAdmin && !ids.length) return res.json({ people: [] });
    const users = await db.query(
      `SELECT id, name, email, status FROM users WHERE status <> 'deactivated' ${scope.isAdmin ? '' : `AND id IN (${marks(ids)})`} ORDER BY name, email`,
      scope.isAdmin ? [] : ids);
    if (!users.length) return res.json({ people: [] });
    const userIds = users.map((u) => u.id);
    // Only holdings the viewer may also remove (visibleCourse, visibleBundle): a lead is not told of another team's
    // unpublished course or bundle, even one an admin assigned.
    const { seen, params: seenParams } = courseScope(scope);
    const courses = await db.query(
      `SELECT a.user_id, a.course_id, c.title, DATE_FORMAT(a.due_date, '%Y-%m-%d') AS due, a.by_admin FROM assignments a JOIN courses c ON c.id = a.course_id
       WHERE a.revoked_at IS NULL AND a.user_id IN (${marks(userIds)}) AND ${seen} ORDER BY c.title`, [...userIds, ...seenParams]);
    const seenBundle = scope.isAdmin ? '1 = 1' : `(b.team_id IS NULL OR b.team_id IN (${marks(scope.teamIds)}))`;
    const bundles = await db.query(
      `SELECT ub.user_id, ub.bundle_id, b.name, DATE_FORMAT(ub.due_date, '%Y-%m-%d') AS due, ub.by_admin FROM user_bundles ub JOIN bundles b ON b.id = ub.bundle_id
       WHERE ub.revoked_at IS NULL AND ub.user_id IN (${marks(userIds)}) AND ${seenBundle} ORDER BY b.name`, [...userIds, ...params]);
    const canChange = (row) => scope.isAdmin || !row.by_admin;
    return res.json({
      people: users.map((u) => ({
        id: u.id, name: u.name, email: u.email, status: u.status,
        teams: memberships.filter((m) => m.user_id === u.id).map((m) => m.name),
        courses: courses.filter((a) => a.user_id === u.id).map((a) => ({ courseId: a.course_id, title: a.title, dueDate: a.due, canChange: canChange(a) })),
        bundles: bundles.filter((a) => a.user_id === u.id).map((a) => ({ bundleId: a.bundle_id, name: a.name, dueDate: a.due, canChange: canChange(a) })),
      })),
    });
  });

  for (const { kind, path, find, see } of KINDS) {
    const url = `/users/:userId/${path}/:targetId`;

    router.put(url, async (req, res) => {
      const { scope } = req;
      const person = await assignablePerson(db, scope, req.params.userId);
      const target = person ? await find(db, scope, req.params.targetId) : null;
      if (!target) return missing(res);
      const dueDate = parseDueDate(req.body?.dueDate);
      if (dueDate === undefined) return res.status(400).json({ error: 'The due date must be a real date, as YYYY-MM-DD.' });
      const outcome = await db.transaction(async (tx) => {
        if (kind === 'course') await lockCourse(tx, target.id);
        else if (!(await lockBundle(tx, target.id))) return 'gone';
        await lockPerson(tx, person.id, scope.userId);
        const result = await setHolding(tx, kind, { scope, userId: person.id, targetId: target.id, dueDate });
        if (result !== 'locked') await audit(tx, scope.userId, 'assignment.set', 'user', person.id, { [`${kind}Id`]: target.id, dueDate });
        return result;
      });
      if (outcome === 'gone') return missing(res);
      if (outcome === 'locked') return res.status(409).json({ error: LOCKED });
      return res.json({ [`${kind}Id`]: target.id, dueDate });
    });

    // What the viewer may not see answers 404 before the holding is looked at, so 409 reveals nothing hidden.
    router.delete(url, async (req, res) => {
      const { scope } = req;
      const person = await assignablePerson(db, scope, req.params.userId);
      const target = person ? await see(db, scope, req.params.targetId) : null;
      if (!target) return missing(res);
      const targetId = target.id;
      const outcome = await db.transaction(async (tx) => {
        await lockPerson(tx, person.id, scope.userId);
        const result = await removeHolding(tx, kind, { scope, userId: person.id, targetId });
        if (result === 'removed') await audit(tx, scope.userId, 'assignment.revoke', 'user', person.id, { [`${kind}Id`]: targetId });
        return result;
      });
      if (outcome === 'locked') return res.status(409).json({ error: LOCKED });
      return outcome === 'removed' ? res.status(204).end() : missing(res);
    });
  }

  return router;
}
