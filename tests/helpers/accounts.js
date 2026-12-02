import bcrypt from 'bcryptjs';
import request from 'supertest';

export const TEST_PASSWORD = 'correct-horse-battery';
let counter = 0;

/** Inserts a user directly. Passwords are hashed with a cheap cost so tests stay fast. */
export async function createUser(db, { email, name = 'Test User', role = 'learner', status = 'active', password = TEST_PASSWORD } = {}) {
  counter += 1;
  const address = email ?? `user${counter}@example.com`;
  const hash = status === 'invited' ? null : bcrypt.hashSync(password, 4);
  const result = await db.query(
    'INSERT INTO users (email, name, password_hash, role, status) VALUES (?, ?, ?, ?, ?)',
    [address, status === 'invited' ? '' : name, hash, role, status],
  );
  return { id: result.insertId, email: address, name, role, status, password };
}

export async function createTeam(db, name) {
  counter += 1;
  const teamName = name ?? `Team ${counter}`;
  const result = await db.query('INSERT INTO teams (name) VALUES (?)', [teamName]);
  return { id: result.insertId, name: teamName };
}

export const addMember = (db, teamId, userId, isLead = false) =>
  db.query('INSERT INTO team_members (team_id, user_id, is_lead) VALUES (?, ?, ?)', [teamId, userId, isLead ? 1 : 0]);

/** Payloads of the email jobs queued so far, oldest first. */
export async function queuedEmails(db) {
  const rows = await db.query("SELECT payload FROM jobs WHERE type = 'send_email' ORDER BY id");
  return rows.map((row) => JSON.parse(row.payload));
}

/** Signs in through the real endpoint. Changing requests carry the CSRF token automatically. */
export async function signedIn(app, email, password = TEST_PASSWORD) {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/login').send({ email, password });
  if (res.status !== 200) throw new Error(`Test sign-in failed for ${email}: ${res.status} ${res.text}`);
  const csrf = res.body.csrfToken;
  const withToken = (method) => (url, body) => {
    const pending = agent[method](url).set('X-CSRF-Token', csrf);
    return body === undefined ? pending : pending.send(body);
  };
  return {
    agent,
    csrf,
    user: res.body.user,
    get: (url) => agent.get(url),
    post: withToken('post'),
    patch: withToken('patch'),
    put: withToken('put'),
    delete: withToken('delete'),
  };
}
