import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { createAi } from '../server/ai/provider.js';
import { migrate } from '../server/migrate.js';
import { checkAi, checkMail } from '../server/services/checks.js';
import { createScratchDb } from './helpers/db.js';
import { aiAnswer, errors, fakeAi } from './helpers/fakeAi.js';

// The real-settings checks (spec sections 9 and 13). No test reaches OpenAI or an SMTP server.
let scratch;
beforeAll(async () => {
  scratch = await createScratchDb();
  await migrate(scratch.db);
});
afterAll(async () => { await scratch?.drop(); });

describe('checkAi', () => {
  test('with AI off it says what to set and sends nothing', async () => {
    const result = await checkAi({ ai: createAi({ ai: null }), db: scratch.db });
    expect(result.ok).toBe(false);
    expect(result.message).toContain('AI_ENABLED=true');
  });

  test('one structured call, logged in ai_usage as connection_check with no person', async () => {
    const { ai, client } = fakeAi();
    client.answerNext(aiAnswer({ reply: 'ready' }, { tokensIn: 30, tokensOut: 5 }));
    const result = await checkAi({ ai, db: scratch.db });
    expect(result.ok).toBe(true);
    expect(result.message).toContain('test-model');
    expect(client.calls).toHaveLength(1);
    expect(client.calls[0].body).toMatchObject({ model: 'test-model', store: false });
    const rows = await scratch.db.query("SELECT task, outcome, tokens_in FROM ai_usage WHERE task = 'connection_check'");
    expect(rows).toEqual([{ task: 'connection_check', outcome: 'ok', tokens_in: 30 }]);
  });

  test('a failure gives the safe message, not the raw error', async () => {
    const { ai, client } = fakeAi();
    client.answerNext(errors.quota());
    const result = await checkAi({ ai, db: scratch.db });
    expect(result.ok).toBe(false);
    expect(result.message).toContain('budget');
  });
});

describe('checkMail', () => {
  const config = { appUrl: 'http://localhost:3000', smtp: { host: 'smtp.example.com', port: 587, user: 'u', password: 'secret-pw', from: 'Hub <hub@example.com>' } };

  test('needs a valid address', async () => {
    const mailer = { send: vi.fn() };
    expect((await checkMail({ mailer, config, to: 'not-an-address' })).ok).toBe(false);
    expect(mailer.send).not.toHaveBeenCalled();
  });

  test('without SMTP it says what to set and sends nothing', async () => {
    const mailer = { send: vi.fn() };
    const result = await checkMail({ mailer, config: { ...config, smtp: null }, to: 'ada@example.com' });
    expect(result.ok).toBe(false);
    expect(result.message).toContain('SMTP_HOST');
    expect(mailer.send).not.toHaveBeenCalled();
  });

  test('sends one message and never shows the password', async () => {
    const mailer = { send: vi.fn(async () => ({})) };
    const result = await checkMail({ mailer, config, to: 'ada@example.com' });
    expect(result.ok).toBe(true);
    expect(mailer.send).toHaveBeenCalledWith(expect.objectContaining({ to: 'ada@example.com', subject: expect.stringContaining('test email') }));
    expect(result.message).not.toContain('secret-pw');
  });

  test('a refused send is reported with the server answer', async () => {
    const mailer = { send: vi.fn(async () => { throw new Error('535 Authentication failed'); }) };
    const result = await checkMail({ mailer, config, to: 'ada@example.com' });
    expect(result.ok).toBe(false);
    expect(result.message).toContain('535');
    expect(result.message).not.toContain('secret-pw');
  });
});
