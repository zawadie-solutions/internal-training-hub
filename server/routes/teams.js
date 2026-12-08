import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { audit } from '../services/audit.js';
import { LEADS, withHandover } from '../services/handover.js';
import { openTeamIds } from '../services/learning.js';
import { isTeamLocked } from '../services/permissions.js';
import { cleanName, toId } from '../validate.js';

const COLOUR = /^#[0-9a-fA-F]{6}$/;
const placeholders = (items) => items.map(() => '?').join(',');

async function listTeams(db, viewer) {
  const teams = await db.query('SELECT id, name, description, colour FROM teams ORDER BY name');
  const people = await db.query(
    `SELECT tm.team_id, (${LEADS}) AS is_lead, u.id AS user_id, u.name, u.status FROM team_members tm
     JOIN users u ON u.id = tm.user_id WHERE u.status IN ('active', 'invited')`,
  );
  const openTeams = await openTeamIds(db, viewer);
  const all = teams.map((team) => {
    const onTeam = people.filter((p) => p.team_id === team.id);
    const members = onTeam.filter((p) => p.status === 'active');
    const invitedLeads = onTeam.filter((p) => p.status === 'invited' && p.is_lead).length;
    const leads = members.filter((p) => p.is_lead);
    const isMember = members.some((m) => m.user_id === viewer.id);
    return {
      id: team.id,
      name: team.name,
      description: team.description,
      colour: team.colour,
      memberCount: members.length,
      leads: leads.map((l) => ({ id: l.user_id, name: l.name })),
      invitedLeads,
      isMember,
      locked: isTeamLocked(viewer, isMember) && !openTeams.has(team.id),
    };
  });
  // A learner is told about their own teams only (developer decision, 4 December).
  return viewer.role === 'learner' ? all.filter((team) => team.isMember) : all;
}

/** Why these people cannot be this team's members as listed, or null. */
async function checkMembers(db, members) {
  if (!members.length) return null;
  const users = await db.query(
    `SELECT id, role FROM users WHERE status <> 'deactivated' AND id IN (${placeholders(members)})`,
    members.map((m) => m.userId),
  );
  if (users.length !== members.length) return 'One of the people does not exist or is deactivated.';
  const roleOf = new Map(users.map((u) => [u.id, u.role]));
  if (members.some((m) => m.isLead && roleOf.get(m.userId) !== 'team_lead')) return 'Only team leads can lead a team.';
  return null;
}

/** Reads name, description and colour from a request body. Returns { values } or { error }. */
function readTeamFields(body, { partial }) {
  const values = {};
  if (!partial || body.name !== undefined) {
    const name = cleanName(body.name);
    if (!name) return { error: 'Enter a team name of up to 120 characters.' };
    values.name = name;
  }
  if (body.description !== undefined) {
    if (typeof body.description !== 'string' || body.description.length > 500) return { error: 'The description can have up to 500 characters.' };
    values.description = body.description.trim();
  }
  if (body.colour !== undefined) {
    if (body.colour !== null && (typeof body.colour !== 'string' || !COLOUR.test(body.colour))) return { error: 'The colour must look like #bb0045.' };
    values.colour = body.colour === null ? null : body.colour.toLowerCase();
  }
  return { values };
}

export function teamsRouter({ db }) {
  const router = Router();
  const adminOnly = [requireRole('admin')];
  router.use(requireAuth);

  const withTeam = async (req, res, next) => {
    const id = toId(req.params.id);
    const [team] = id ? await db.query('SELECT id FROM teams WHERE id = ?', [id]) : [];
    if (!team) return res.status(404).json({ error: 'Team not found.' });
    req.teamId = team.id;
    return next();
  };
  const reply = async (req, res, id, status = 200) =>
    res.status(status).json({ team: (await listTeams(db, req.auth.user)).find((t) => t.id === id) });
  const duplicate = (res) => res.status(409).json({ error: 'A team with that name already exists.' });

  router.get('/', async (req, res) => res.json({ teams: await listTeams(db, req.auth.user) }));

  router.post('/', ...adminOnly, async (req, res) => {
    const { values, error } = readTeamFields(req.body ?? {}, { partial: false });
    if (error) return res.status(400).json({ error });
    try {
      const created = await db.transaction(async (tx) => {
        const result = await tx.query('INSERT INTO teams (name, description, colour) VALUES (?, ?, ?)', [
          values.name, values.description ?? '', values.colour ?? null,
        ]);
        await audit(tx, req.auth.user.id, 'team.create', 'team', result.insertId, { name: values.name });
        return result.insertId;
      });
      return await reply(req, res, created, 201);
    } catch (err) {
      if (err.code === 'ER_DUP_ENTRY') return duplicate(res);
      throw err;
    }
  });

  router.patch('/:id', ...adminOnly, withTeam, async (req, res) => {
    const { values, error } = readTeamFields(req.body ?? {}, { partial: true });
    if (error) return res.status(400).json({ error });
    const columns = Object.keys(values);
    if (!columns.length) return res.status(400).json({ error: 'Nothing to change.' });
    try {
      await db.transaction(async (tx) => {
        await tx.query(`UPDATE teams SET ${columns.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, [...columns.map((c) => values[c]), req.teamId]);
        await audit(tx, req.auth.user.id, 'team.update', 'team', req.teamId, { fields: columns });
      });
      return await reply(req, res, req.teamId);
    } catch (err) {
      if (err.code === 'ER_DUP_ENTRY') return duplicate(res);
      throw err;
    }
  });

  router.put('/:id/members', ...adminOnly, withTeam, async (req, res) => {
    const list = req.body?.members;
    if (!Array.isArray(list) || list.length > 500) return res.status(400).json({ error: 'Members must be a list.' });
    const members = [];
    for (const entry of list) {
      const userId = toId(entry?.userId);
      const isLead = entry?.isLead ?? false;
      if (!userId || typeof isLead !== 'boolean' || members.some((m) => m.userId === userId)) {
        return res.status(400).json({ error: 'Each member needs a unique userId and isLead true or false.' });
      }
      members.push({ userId, isLead });
    }

    const error = await withHandover(db, () => [req.teamId], req.auth.user.id, async (tx) => {
      // Checked now that it is this request's turn, so nobody is saved as they were when the request arrived.
      const refused = await checkMembers(tx, members);
      if (refused) return refused;
      // Deactivated people stay on the list so reactivating them restores their place.
      await tx.query(
        `DELETE tm FROM team_members tm JOIN users u ON u.id = tm.user_id
         WHERE tm.team_id = ? AND u.status <> 'deactivated'`,
        [req.teamId],
      );
      for (const { userId, isLead } of members) {
        await tx.query('INSERT INTO team_members (team_id, user_id, is_lead) VALUES (?, ?, ?)', [req.teamId, userId, isLead ? 1 : 0]);
      }
      await audit(tx, req.auth.user.id, 'team.members_set', 'team', req.teamId, {
        members: members.length,
        leads: members.filter((m) => m.isLead).length,
      });
      return null;
    });
    if (error) return res.status(400).json({ error });
    return reply(req, res, req.teamId);
  });

  return router;
}
