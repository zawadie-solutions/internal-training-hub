import { Router } from 'express';
import { enqueue } from '../jobs.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { assignableCourse, lockCourse, lockPerson, parseDueDate, setHolding, visibleBundle } from '../services/assignments.js';
import { audit } from '../services/audit.js';
import { lockBundle } from '../services/bundles.js';
import { teamsLedBy, withHandover } from '../services/handover.js';
import { rateLimit } from '../services/rateLimit.js';
import { issueToken, revokeTokens } from '../services/tokens.js';
import { isEmailDomainAllowed, normalizeEmail, toId, toIdList } from '../validate.js';

const ROLES = ['admin', 'team_lead', 'learner'];
const placeholders = (items) => items.map(() => '?').join(',');
const bad = (res, error) => res.status(400).json({ error });
const NO_COURSE = 'One of the courses does not exist or is archived.';
const NO_BUNDLE = 'One of the bundles does not exist.';

/** Thrown inside the invite's transaction, so that nothing of the invite is kept. */
class Refused extends Error {}

/** Checks the training chosen with an invite (FR-ADM-02). Only admins invite, so it is given as an administrator's. */
async function checkTraining(db, actorId, body) {
  const courseIds = toIdList(body.courseIds ?? []);
  const bundleIds = toIdList(body.bundleIds ?? []);
  if (!courseIds || !bundleIds) return { error: 'Courses and bundles must each be a list of up to 100 different ids.' };
  const dueDate = parseDueDate(body.dueDate);
  if (dueDate === undefined) return { error: 'The due date must be a real date, as YYYY-MM-DD.' };
  const scope = { userId: actorId, isAdmin: true, teamIds: [] };
  for (const id of courseIds) if (!(await assignableCourse(db, scope, id))) return { error: NO_COURSE };
  for (const id of bundleIds) if (!(await visibleBundle(db, scope, id))) return { error: NO_BUNDLE };
  const ascending = (ids) => ids.sort((a, b) => a - b);
  return { training: { scope, courseIds: ascending(courseIds), bundleIds: ascending(bundleIds), dueDate } };
}

/**
 * Locks what is being given, in the order every change to training uses: bundles, courses, then people. Call before the
 * transaction writes anything: saving the invite share-locks the actor's row. The invited person's row is new.
 */
async function lockTraining(tx, { scope, courseIds, bundleIds }) {
  for (const id of bundleIds) if (!(await lockBundle(tx, id))) throw new Refused(NO_BUNDLE);
  for (const id of courseIds) if (!(await lockCourse(tx, id)).length) throw new Refused(NO_COURSE);
  if (bundleIds.length || courseIds.length) await lockPerson(tx, scope.userId);
}

async function giveTraining(tx, userId, { scope, courseIds, bundleIds, dueDate }) {
  const chosen = [...courseIds.map((id) => ['course', id]), ...bundleIds.map((id) => ['bundle', id])];
  for (const [kind, targetId] of chosen) {
    await setHolding(tx, kind, { scope, userId, targetId, dueDate });
    await audit(tx, scope.userId, 'assignment.set', 'user', userId, { [`${kind}Id`]: targetId, dueDate });
  }
}

/** Checks a list of { teamId, isLead } against the role the person will have. */
async function checkTeams(db, role, teams) {
  if (!Array.isArray(teams) || teams.length > 100) return { error: 'Teams must be a list.' };
  const clean = [];
  for (const entry of teams) {
    const teamId = toId(entry?.teamId);
    const isLead = entry?.isLead ?? false;
    if (!teamId || typeof isLead !== 'boolean') return { error: 'Each team needs a teamId and isLead true or false.' };
    if (clean.some((c) => c.teamId === teamId)) return { error: 'A team is listed twice.' };
    if (isLead && role !== 'team_lead') return { error: 'Only team leads can lead a team.' };
    clean.push({ teamId, isLead });
  }
  if (clean.length) {
    const found = await db.query(`SELECT id FROM teams WHERE id IN (${placeholders(clean)})`, clean.map((c) => c.teamId));
    if (found.length !== clean.length) return { error: 'One of the teams does not exist.' };
  }
  return { teams: clean };
}

async function setTeams(tx, userId, teams) {
  await tx.query('DELETE FROM team_members WHERE user_id = ?', [userId]);
  for (const { teamId, isLead } of teams) {
    await tx.query('INSERT INTO team_members (team_id, user_id, is_lead) VALUES (?, ?, ?)', [teamId, userId, isLead ? 1 : 0]);
  }
}

/** One person, or everyone, in the shape the People screen uses. */
async function listUsers(db, onlyId = null) {
  const where = onlyId ? 'WHERE id = ?' : '';
  const params = onlyId ? [onlyId] : [];
  const users = await db.query(`SELECT id, email, name, role, status, created_at FROM users ${where} ORDER BY email`, params);
  const teams = await db.query(
    `SELECT tm.user_id, t.id, t.name, tm.is_lead FROM team_members tm JOIN teams t ON t.id = tm.team_id ORDER BY t.name`,
  );
  const invites = await db.query(
    `SELECT user_id, MAX(expires_at) AS expires_at FROM auth_tokens
     WHERE type = 'invite' AND used_at IS NULL AND expires_at > UTC_TIMESTAMP(3) GROUP BY user_id`,
  );
  return users.map((u) => ({
    id: u.id,
    email: u.email,
    name: u.name,
    role: u.role,
    status: u.status,
    createdAt: u.created_at,
    inviteExpiresAt: invites.find((i) => i.user_id === u.id)?.expires_at ?? null,
    teams: teams.filter((t) => t.user_id === u.id).map((t) => ({ id: t.id, name: t.name, isLead: Boolean(t.is_lead) })),
  }));
}

export function usersRouter({ db, config }) {
  const router = Router();
  const secret = config.sessionSecret;
  router.use(requireAuth, requireRole('admin'));

  const inviteLimit = rateLimit(db, { name: 'invite', limit: 60, windowSeconds: 3600, by: (req) => req.auth.user.id });

  const withUser = async (req, res, next) => {
    const id = toId(req.params.id);
    const [target] = id
      ? await db.query('SELECT id, role, status, password_hash IS NOT NULL AS has_password FROM users WHERE id = ?', [id])
      : [];
    if (!target) return res.status(404).json({ error: 'Person not found.' });
    req.target = target;
    return next();
  };
  const reply = async (res, id, status = 200) => res.status(status).json({ user: (await listUsers(db, id))[0] });

  router.get('/', async (_req, res) => res.json({ users: await listUsers(db) }));

  router.post('/', inviteLimit, async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    if (!email) return bad(res, 'Enter a valid email address.');
    if (!isEmailDomainAllowed(email, config.allowedEmailDomains)) {
      return bad(res, `Invitations are limited to these email domains: ${config.allowedEmailDomains.join(', ')}.`);
    }
    const role = req.body?.role ?? 'learner';
    if (!ROLES.includes(role)) return bad(res, 'Choose admin, team lead or learner.');
    const checked = await checkTeams(db, role, req.body?.teams ?? []);
    if (checked.error) return bad(res, checked.error);
    const chosen = await checkTraining(db, req.auth.user.id, req.body ?? {});
    if (chosen.error) return bad(res, chosen.error);

    try {
      const userId = await db.transaction(async (tx) => {
        await lockTraining(tx, chosen.training);
        const created = await tx.query("INSERT INTO users (email, role, status) VALUES (?, ?, 'invited')", [email, role]);
        const id = created.insertId;
        await setTeams(tx, id, checked.teams);
        await giveTraining(tx, id, chosen.training);
        const token = await issueToken(tx, secret, id, 'invite');
        await enqueue(tx, 'send_email', { kind: 'invite', userId: id, token });
        await audit(tx, req.auth.user.id, 'user.invite', 'user', id, { email, role });
        return id;
      });
      return await reply(res, userId, 201);
    } catch (err) {
      if (err instanceof Refused) return bad(res, err.message);
      if (err.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'That email address already has an account.' });
      throw err;
    }
  });

  router.patch('/:id', withUser, async (req, res) => {
    const { target } = req;
    const body = req.body ?? {};
    if (body.role === undefined && body.teams === undefined) return bad(res, 'Nothing to change.');
    if (body.role != null && !ROLES.includes(body.role)) return bad(res, 'Choose admin, team lead or learner.');

    const refused = await withHandover(db, teamsLedBy(target.id), req.auth.user.id, async (tx) => {
      // Read again now that it is this request's turn: the role may have changed since it arrived.
      const [current] = await tx.query('SELECT role FROM users WHERE id = ?', [target.id]);
      if (!current) return { status: 404, error: 'Person not found.' };
      const role = body.role ?? current.role;
      if (target.id === req.auth.user.id && role !== current.role) return { status: 409, error: 'You cannot change your own role.' };
      let teams = null;
      if (body.teams !== undefined) {
        const checked = await checkTeams(tx, role, body.teams);
        if (checked.error) return { status: 400, error: checked.error };
        teams = checked.teams;
      }

      if (role !== current.role) await tx.query('UPDATE users SET role = ? WHERE id = ?', [role, target.id]);
      if (teams) await setTeams(tx, target.id, teams);
      else if (role !== 'team_lead') await tx.query('UPDATE team_members SET is_lead = 0 WHERE user_id = ?', [target.id]);
      await audit(tx, req.auth.user.id, 'user.update', 'user', target.id, {
        role: { from: current.role, to: role },
        ...(teams ? { teamIds: teams.map((t) => t.teamId) } : {}),
      });
      return null;
    });
    if (refused) return res.status(refused.status).json({ error: refused.error });
    return reply(res, target.id);
  });

  router.post('/:id/resend', inviteLimit, withUser, async (req, res) => {
    const { target } = req;
    if (target.status !== 'invited') return res.status(409).json({ error: 'Only pending invitations can be sent again.' });
    await db.transaction(async (tx) => {
      const token = await issueToken(tx, secret, target.id, 'invite');
      await enqueue(tx, 'send_email', { kind: 'invite', userId: target.id, token });
      await audit(tx, req.auth.user.id, 'user.invite_resent', 'user', target.id);
    });
    return reply(res, target.id);
  });

  router.post('/:id/deactivate', withUser, async (req, res) => {
    const { target } = req;
    if (target.id === req.auth.user.id) return res.status(409).json({ error: 'You cannot deactivate yourself.' });
    if (target.status === 'deactivated') return res.status(409).json({ error: 'This person is already deactivated.' });
    await withHandover(db, teamsLedBy(target.id), req.auth.user.id, async (tx) => {
      await tx.query("UPDATE users SET status = 'deactivated' WHERE id = ?", [target.id]);
      await tx.query('DELETE FROM sessions WHERE user_id = ?', [target.id]);
      await revokeTokens(tx, target.id);
      await audit(tx, req.auth.user.id, 'user.deactivate', 'user', target.id);
    });
    return reply(res, target.id);
  });

  router.post('/:id/reactivate', withUser, async (req, res) => {
    const { target } = req;
    if (target.status !== 'deactivated') return res.status(409).json({ error: 'This person is not deactivated.' });
    const hasPassword = Boolean(Number(target.has_password));
    await db.transaction(async (tx) => {
      await tx.query('UPDATE users SET status = ? WHERE id = ?', [hasPassword ? 'active' : 'invited', target.id]);
      if (!hasPassword) {
        const token = await issueToken(tx, secret, target.id, 'invite');
        await enqueue(tx, 'send_email', { kind: 'invite', userId: target.id, token });
      }
      await audit(tx, req.auth.user.id, 'user.reactivate', 'user', target.id);
    });
    return reply(res, target.id);
  });

  return router;
}
