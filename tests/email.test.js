import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { enqueue } from '../server/jobs.js';
import { sendEmailHandler } from '../server/handlers/sendEmail.js';
import { migrate } from '../server/migrate.js';
import { runWorker } from '../server/worker.js';
import { createUser } from './helpers/accounts.js';
import { testConfig } from './helpers/config.js';
import { createScratchDb } from './helpers/db.js';

let scratch;
const config = testConfig({ appUrl: 'https://training.example.com' });
beforeAll(async () => {
  scratch = await createScratchDb();
  await migrate(scratch.db);
});
afterAll(async () => { await scratch?.drop(); });

const fakeMailer = () => ({ sent: [], async send(message) { this.sent.push(message); } });

describe('send_email job (spec section 11)', () => {
  test('sends the invite with a link that keeps the token out of the web address the server sees', async () => {
    const user = await createUser(scratch.db, { email: 'ada@example.com', status: 'invited' });
    const mailer = fakeMailer();
    await sendEmailHandler({ mailer, config })({ kind: 'invite', userId: user.id, token: 'tok_123' }, { db: scratch.db });
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0].to).toBe('ada@example.com');
    expect(mailer.sent[0].subject).toMatch(/invited/i);
    expect(mailer.sent[0].text).toContain('https://training.example.com/invite#token=tok_123');
    expect(mailer.sent[0].text).toMatch(/72 hours/);
  });

  test('sends the reset email with a link valid for 1 hour', async () => {
    const user = await createUser(scratch.db, { email: 'bo@example.com' });
    const mailer = fakeMailer();
    await sendEmailHandler({ mailer, config })({ kind: 'reset', userId: user.id, token: 'tok_456' }, { db: scratch.db });
    expect(mailer.sent[0].text).toContain('https://training.example.com/reset#token=tok_456');
    expect(mailer.sent[0].text).toMatch(/1 hour/);
  });

  test('sends nothing when the invite is no longer pending, or the person cannot reset', async () => {
    const active = await createUser(scratch.db, { status: 'active' });
    const gone = await createUser(scratch.db, { status: 'deactivated' });
    const mailer = fakeMailer();
    const handler = sendEmailHandler({ mailer, config });
    await handler({ kind: 'invite', userId: active.id, token: 't' }, { db: scratch.db });
    await handler({ kind: 'reset', userId: gone.id, token: 't' }, { db: scratch.db });
    await handler({ kind: 'invite', userId: 999999, token: 't' }, { db: scratch.db });
    expect(mailer.sent).toHaveLength(0);
  });

  test('refuses an unknown kind so the job is retried and then reported', async () => {
    const user = await createUser(scratch.db);
    await expect(
      sendEmailHandler({ mailer: fakeMailer(), config })({ kind: 'other', userId: user.id, token: 't' }, { db: scratch.db }),
    ).rejects.toThrow(/kind/);
  });

  test('through the worker: the email goes out, the payload is cleared, and nothing secret is logged', async () => {
    const logs = [vi.spyOn(console, 'log'), vi.spyOn(console, 'error'), vi.spyOn(console, 'warn')].map((spy) => spy.mockImplementation(() => {}));
    const user = await createUser(scratch.db, { status: 'invited' });
    const mailer = fakeMailer();
    const jobId = await enqueue(scratch.db, 'send_email', { kind: 'invite', userId: user.id, token: 'tok_secret_789' });
    const result = await runWorker({ db: scratch.db, handlers: { send_email: sendEmailHandler({ mailer, config }) } });
    expect(result.done).toBeGreaterThanOrEqual(1);
    expect(mailer.sent.some((m) => m.text.includes('tok_secret_789'))).toBe(true);
    const [job] = await scratch.db.query('SELECT status, payload FROM jobs WHERE id = ?', [jobId]);
    expect(job).toEqual({ status: 'done', payload: null });
    for (const spy of logs) expect(JSON.stringify(spy.mock.calls)).not.toContain('tok_secret_789');
    vi.restoreAllMocks();
  });

  test('a failed send keeps the job for a retry and does not log the link', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const user = await createUser(scratch.db, { status: 'invited' });
    const mailer = { send: async () => { throw new Error('connection refused'); } };
    const jobId = await enqueue(scratch.db, 'send_email', { kind: 'invite', userId: user.id, token: 'tok_retry_000' });
    await runWorker({ db: scratch.db, handlers: { send_email: sendEmailHandler({ mailer, config }) } });
    const [job] = await scratch.db.query('SELECT status, last_error FROM jobs WHERE id = ?', [jobId]);
    expect(job).toEqual({ status: 'queued', last_error: 'connection refused' });
    expect(JSON.stringify(error.mock.calls)).not.toContain('tok_retry_000');
    vi.restoreAllMocks();
  });
});
