import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { alertBudget, estimateCost, percentUsed, utcMonth } from '../server/ai/budget.js';
import { AiError, BUDGET_USED } from '../server/ai/provider.js';
import { createApp } from '../server/app.js';
import { draftQuestionsHandler } from '../server/handlers/draftQuestions.js';
import { sendEmailHandler } from '../server/handlers/sendEmail.js';
import { createUser, queuedEmails, signedIn } from './helpers/accounts.js';
import { createTestApp } from './helpers/app.js';
import { testConfig } from './helpers/config.js';
import { createCourse, createLesson, seedWorld } from './helpers/content.js';
import { aiAnswer, draftedQuestions, errors, fakeAi } from './helpers/fakeAi.js';

// AI cost, the monthly budget stop and the AI usage screen (plan 2026-12-10, C6; FR-ADM-03, spec section 9). No test
// reaches OpenAI: the provider module runs on tests/helpers/fakeAi.js.
const PRICES = { inputPerMTok: 2, outputPerMTok: 8 };
const BUDGET = { ...PRICES, monthlyBudgetUsd: 10 };

let t, w, admin2, oldAdmin, admin, lead, learner;
beforeAll(async () => {
  t = await createTestApp({ aiSpend: BUDGET });
  w = await seedWorld(t.db);
  admin2 = await createUser(t.db, { role: 'admin' });
  oldAdmin = await createUser(t.db, { role: 'admin', status: 'deactivated' });
  [admin, lead, learner] = await Promise.all([w.admin, w.leadA, w.learner].map((u) => signedIn(t.app, u.email)));
});
afterAll(async () => { await t?.drop(); });
beforeEach(async () => {
  for (const table of ['ai_usage', 'ai_budget_alerts', 'jobs', 'lessons', 'audit_log']) await t.db.query(`DELETE FROM ${table}`);
});

const q = (sql, params) => t.db.query(sql, params);
/** One structured call through the provider, with a trivial schema. */
const call = (ai, task = 'draft_questions') => ai.structured({
  db: t.db, task, model: ai.models.default, instructions: 'Test.', input: 'Test.', schemaName: 'test',
  schema: { type: 'object' }, maxOutputTokens: 100, validate: (data) => data,
});
/** A logged call costing `cost` dollars (tokens are left 0), at `at` (default now). */
const spent = (cost, { at = null, task = 'draft_questions', outcome = 'ok', tokensIn = 0, tokensOut = 0 } = {}) => q(
  'INSERT INTO ai_usage (task, model, tokens_in, tokens_out, cost_usd, latency_ms, outcome, created_at) VALUES (?, ?, ?, ?, ?, 10, ?, COALESCE(?, UTC_TIMESTAMP(3)))',
  [task, 'm', tokensIn, tokensOut, cost, outcome, at]);
const budgetEmails = async () => (await queuedEmails(t.db)).filter((p) => p.kind === 'ai_budget');
/** An SOP lesson of team A whose draft version has a ready document with text. */
async function sopLesson() {
  const course = await createCourse(t.db, w.teamA.id);
  const made = await createLesson(t.db, course, 'Read it', 'sop');
  const material = await q("INSERT INTO materials (lesson_version_id, type, stored_name, original_name, mime, size, position, status) VALUES (?, 'sop', ?, 'sop.pdf', 'application/pdf', 1, 1, 'ready')",
    [made.versionId, `${String(made.versionId).padStart(32, 'b')}.pdf`]);
  await q("INSERT INTO material_chunks (material_id, position, heading_or_page, text) VALUES (?, 1, 'Page 1', 'Open the file.')", [material.insertId]);
  return made;
}
const ok = (tokensIn = 1000, tokensOut = 100) => aiAnswer({ fine: true }, { tokensIn, tokensOut });

describe('estimated cost of each call', () => {
  test('every ai_usage row gets a cost from the price settings: tokens in at the input price, tokens out at the output price', async () => {
    const { ai, client } = fakeAi({ aiSpend: { ...PRICES, monthlyBudgetUsd: null } });
    client.answerNext(aiAnswer({ fine: true }, { tokensIn: 1_000_000, tokensOut: 250_000 }));
    await call(ai);
    const [row] = await q('SELECT tokens_in, tokens_out, cost_usd FROM ai_usage');
    expect(row).toMatchObject({ tokens_in: 1_000_000, tokens_out: 250_000 });
    expect(Number(row.cost_usd)).toBe(4);
    expect(estimateCost(1234, 567, { inputPerMTok: 0.1, outputPerMTok: 0.5 })).toBe(0.000407);
    expect([percentUsed(2.4, 3), percentUsed(2.399999, 3), percentUsed(10, 10), percentUsed(5, null), percentUsed(5, 0.0000001)]).toEqual([80, 79, 100, null, null]);
  });

  test('a failed attempt is logged with its cost too (tokens may have been used)', async () => {
    const { ai, client } = fakeAi({ aiSpend: { ...PRICES, monthlyBudgetUsd: null } });
    client.answerNext(aiAnswer('not json', { tokensIn: 500_000, tokensOut: 0 }));
    await expect(call(ai)).rejects.toMatchObject({ outcome: 'invalid_json' });
    expect((await q('SELECT outcome, cost_usd FROM ai_usage')).map((r) => [r.outcome, Number(r.cost_usd)])).toEqual([['invalid_json', 1]]);
  });

  test('without price settings the provider uses the gpt-6-luna list prices', async () => {
    const { ai, client } = fakeAi();
    client.answerNext(aiAnswer({ fine: true }, { tokensIn: 1_000_000, tokensOut: 1_000_000 }));
    await call(ai);
    expect(Number((await q('SELECT cost_usd FROM ai_usage'))[0].cost_usd)).toBe(0.6);
  });
});

describe('the monthly budget stop, inside the provider before any call', () => {
  test('once this UTC month has reached the budget, nothing is sent and nothing is logged; the reason is in words', async () => {
    const { ai, client } = fakeAi({ aiSpend: BUDGET });
    await spent(6);
    await spent(4);
    client.fallback = ok();
    const err = await call(ai).catch((e) => e);
    expect(err).toBeInstanceOf(AiError);
    expect(err).toMatchObject({ outcome: 'budget', transient: false, publicMessage: BUDGET_USED });
    expect(client.calls).toHaveLength(0);
    expect(await q('SELECT id FROM ai_usage')).toHaveLength(2);
  });

  test('just under the budget the call goes ahead', async () => {
    const { ai, client } = fakeAi({ aiSpend: BUDGET });
    await spent(9.99);
    client.answerNext(ok());
    await expect(call(ai)).resolves.toEqual({ fine: true });
    expect(client.calls).toHaveLength(1);
  });

  test('last month does not count: the month is the UTC month', async () => {
    const { ai, client } = fakeAi({ aiSpend: BUDGET, now: () => Date.parse('2026-12-01T00:00:05Z') });
    await spent(50, { at: '2026-11-30 23:59:59.999' });
    client.answerNext(ok());
    await expect(call(ai)).resolves.toEqual({ fine: true });
    // The same row counts in its own month.
    const november = fakeAi({ aiSpend: BUDGET, now: () => Date.parse('2026-11-30T23:59:59.999Z') });
    await expect(call(november.ai)).rejects.toMatchObject({ outcome: 'budget' });
    expect(november.client.calls).toHaveLength(0);
  });

  test('rows logged before costs were kept are estimated at the current prices', async () => {
    const { ai, client } = fakeAi({ aiSpend: BUDGET });
    await spent(null, { tokensIn: 3_000_000, tokensOut: 500_000 });               // 6 + 4 = 10 dollars
    await expect(call(ai)).rejects.toMatchObject({ outcome: 'budget' });
    expect(client.calls).toHaveLength(0);
  });

  test('no budget set means no stop', async () => {
    const { ai, client } = fakeAi({ aiSpend: { ...PRICES, monthlyBudgetUsd: null } });
    await spent(1000);
    client.answerNext(ok());
    await expect(call(ai)).resolves.toEqual({ fine: true });
  });

  test('the retry is checked too: a call that used up the budget is not tried again', async () => {
    const { ai, client } = fakeAi({ aiSpend: BUDGET });
    client.answerNext(async () => { await spent(10); throw errors.server(); }, ok());
    await expect(call(ai)).rejects.toMatchObject({ outcome: 'budget' });
    expect(client.calls).toHaveLength(1);
  });

  test('a reached budget fails a quiz draft at once with the reason, and the worker does not try it again', async () => {
    const { ai, client } = fakeAi({ aiSpend: BUDGET });
    const { versionId } = await sopLesson();
    await q("INSERT INTO quizzes (lesson_version_id, draft_status) VALUES (?, 'pending')", [versionId]);
    await spent(10);
    client.fallback = aiAnswer(draftedQuestions(10));
    await draftQuestionsHandler({ ai })({ versionId }, { db: t.db, attempt: 1 });
    expect(client.calls).toHaveLength(0);
    const [quiz] = await q('SELECT draft_status, draft_error FROM quizzes WHERE lesson_version_id = ?', [versionId]);
    expect(quiz).toEqual({ draft_status: 'failed', draft_error: BUDGET_USED });
  });

  test('a used-up budget refuses POST /quiz/draft up front (503, the reason in words), uses none of the daily drafts, and the quiz says why', async () => {
    const { ai, client } = fakeAi({ aiSpend: BUDGET });
    const app = createApp({ db: t.db, config: testConfig({ uploadDir: t.config.uploadDir, aiSpend: BUDGET }), storage: {}, clientDir: 'none', video: t.video, ai });
    const leadA = await signedIn(app, w.leadA.email);
    const { versionId } = await sopLesson();
    await spent(10);
    const refused = await leadA.post(`/api/versions/${versionId}/quiz/draft`, {});
    expect(refused.status).toBe(503);
    expect(refused.body.error).toBe(BUDGET_USED);
    expect(await q('SELECT id FROM jobs')).toHaveLength(0);
    expect(await q("SELECT id FROM audit_log WHERE action = 'quiz.draft'")).toHaveLength(0);   // the daily count is from the audit log
    expect((await leadA.get(`/api/versions/${versionId}/quiz`)).body.quiz.draftBlocked).toBe(BUDGET_USED);
    expect(client.calls).toHaveLength(0);
    // Under the budget again (a new month, or a raised budget): the draft starts.
    await q('DELETE FROM ai_usage');
    expect((await leadA.get(`/api/versions/${versionId}/quiz`)).body.quiz.draftBlocked).toBeNull();
    expect((await leadA.post(`/api/versions/${versionId}/quiz/draft`, {})).status).toBe(202);
  });
});

describe('a used-up budget never changes who may start a draft', () => {
  test('a learner still gets 403 and a lead of another team 404, not the budget message', async () => {
    const { ai } = fakeAi({ aiSpend: BUDGET });
    const app = createApp({ db: t.db, config: testConfig({ uploadDir: t.config.uploadDir, aiSpend: BUDGET }), storage: {}, clientDir: 'none', video: t.video, ai });
    const { versionId } = await sopLesson();
    await spent(10);
    const url = `/api/versions/${versionId}/quiz/draft`;
    const asLearner = await (await signedIn(app, w.learner.email)).post(url, {});
    expect(asLearner.status).toBe(403);
    expect(asLearner.body.error).not.toBe(BUDGET_USED);
    const asOtherLead = await (await signedIn(app, w.leadB.email)).post(url, {});
    expect(asOtherLead.status).toBe(404);
    expect(asOtherLead.body.error).not.toBe(BUDGET_USED);
    expect((await (await signedIn(app, w.leadA.email)).post(url, {})).status).toBe(503);
  });
});

describe('cost rows are never lost', () => {
  test('an estimate too large for the column is capped, so the row is kept and the budget still stops', async () => {
    expect(estimateCost(4e9, 4e9, { inputPerMTok: 1000, outputPerMTok: 1000 })).toBe(999999.999999);
    const { ai, client } = fakeAi({ aiSpend: { inputPerMTok: 1e9, outputPerMTok: 1e9, monthlyBudgetUsd: 10 } });
    client.fallback = ok(1_000_000, 1_000_000);
    await call(ai);
    expect((await q('SELECT cost_usd FROM ai_usage')).map((r) => Number(r.cost_usd))).toEqual([999999.999999]);
    await expect(call(ai)).rejects.toMatchObject({ outcome: 'budget' });
  });

  test('if the row cannot be stored with its cost, it is stored without one (estimated later at the current prices)', async () => {
    let refused = 0;
    const db = {
      query: (sql, params) => {
        if (sql.startsWith('INSERT INTO ai_usage') && params[4] !== null) { refused += 1; return Promise.reject(new Error('Out of range value')); }
        return t.db.query(sql, params);
      },
    };
    const { ai, client } = fakeAi({ aiSpend: BUDGET });
    client.answerNext(ok(1_000_000, 0));
    await ai.structured({ db, task: 'draft_questions', model: 'm', instructions: 'T.', input: 'T.', schemaName: 't', schema: { type: 'object' }, maxOutputTokens: 10, validate: (d) => d });
    expect(refused).toBe(1);
    expect(await q('SELECT tokens_in, cost_usd FROM ai_usage')).toEqual([{ tokens_in: 1_000_000, cost_usd: null }]);
  });
});

describe('budget emails at 80% and 100%, once a month each', () => {
  test('crossing 80% queues one email to every active admin; more calls in the month queue no more', async () => {
    const { ai, client } = fakeAi({ aiSpend: BUDGET });
    await spent(7.9);
    client.fallback = ok(50_000, 0);                                                 // 0.10 dollars a call
    await call(ai);
    expect(await budgetEmails()).toEqual([
      { kind: 'ai_budget', userId: w.admin.id, month: utcMonth().month, level: 80 },
      { kind: 'ai_budget', userId: admin2.id, month: utcMonth().month, level: 80 },
    ]);
    await call(ai);
    await call(ai);
    expect(await budgetEmails()).toHaveLength(2);
    // Then 100%: one more email each, and the next call is stopped.
    await spent(1.7);
    await call(ai);
    expect((await budgetEmails()).map((p) => [p.userId, p.level])).toEqual([[w.admin.id, 80], [admin2.id, 80], [w.admin.id, 100], [admin2.id, 100]]);
    await expect(call(ai)).rejects.toMatchObject({ outcome: 'budget' });
    expect(await budgetEmails()).toHaveLength(4);
    expect((await budgetEmails()).map((p) => p.userId)).not.toContain(oldAdmin.id);
  });

  test('jumping straight past 100% sends only the 100% email, and 80% is not sent later that month', async () => {
    await spent(12);
    await alertBudget(t.db, BUDGET);
    expect((await budgetEmails()).map((p) => p.level)).toEqual([100, 100]);
    expect((await q('SELECT level FROM ai_budget_alerts ORDER BY level')).map((r) => r.level)).toEqual([80, 100]);
    await alertBudget(t.db, BUDGET);
    expect(await budgetEmails()).toHaveLength(2);
  });

  test('a lowered budget is noticed by the next call that it stops', async () => {
    const { ai } = fakeAi({ aiSpend: BUDGET });
    await spent(10);
    await expect(call(ai)).rejects.toMatchObject({ outcome: 'budget' });
    expect((await budgetEmails()).map((p) => p.level)).toEqual([100, 100]);
  });

  test('race-safe: calls crossing the line at the same time queue each email once', async () => {
    await spent(8.5);
    await Promise.all(Array.from({ length: 10 }, () => alertBudget(t.db, BUDGET)));
    expect((await budgetEmails()).map((p) => p.level)).toEqual([80, 80]);
  });

  test('a new month starts again', async () => {
    await spent(9, { at: '2026-11-15 10:00:00' });
    await alertBudget(t.db, BUDGET, new Date('2026-11-20T00:00:00Z'));
    await spent(9, { at: '2026-12-02 10:00:00' });
    await alertBudget(t.db, BUDGET, new Date('2026-12-03T00:00:00Z'));
    expect((await budgetEmails()).map((p) => [p.month, p.level])).toEqual([['2026-11', 80], ['2026-11', 80], ['2026-12', 80], ['2026-12', 80]]);
  });

  test('nothing is queued under 80% or without a budget', async () => {
    await spent(7.99);
    await alertBudget(t.db, BUDGET);
    await spent(100);
    await alertBudget(t.db, { ...PRICES, monthlyBudgetUsd: null });
    expect(await budgetEmails()).toEqual([]);
  });
});

describe('the budget email (send_email kind ai_budget)', () => {
  const fakeMailer = () => ({ sent: [], async send(message) { this.sent.push(message); } });
  const config = testConfig({ appUrl: 'https://training.example.com', aiSpend: BUDGET });
  const month = () => utcMonth().month;

  test('says the spend, the budget, the percentage and what happens next, with a link to AI usage', async () => {
    await spent(8.25);
    const mailer = fakeMailer();
    await sendEmailHandler({ mailer, config })({ kind: 'ai_budget', userId: w.admin.id, month: month(), level: 80 }, { db: t.db });
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]).toMatchObject({ to: w.admin.email, subject: 'AI spend has reached 80% of the monthly budget' });
    expect(mailer.sent[0].text).toContain('$8.25 of the $10.00 monthly budget (82%)');
    expect(mailer.sent[0].text).toContain('https://training.example.com/settings/ai-usage');
    await spent(2);
    await sendEmailHandler({ mailer, config })({ kind: 'ai_budget', userId: w.admin.id, month: month(), level: 100 }, { db: t.db });
    expect(mailer.sent[1].subject).toBe('The AI budget for this month is used up');
    expect(mailer.sent[1].text).toMatch(/All AI work is stopped until the month ends/);
    expect(mailer.sent[1].text).toMatch(/AI quiz and checkpoint drafts fail/);
    expect(mailer.sent[1].text).toMatch(/the coach is unavailable/);
    expect(mailer.sent[1].text).toMatch(/checkpoint answers cannot be checked, and learners are told to try again later/);
  });

  test('skipped for a deactivated admin, a past month, or a budget raised or removed since', async () => {
    await spent(8.5);
    const mailer = fakeMailer();
    const send = (payload, cfg = config) => sendEmailHandler({ mailer, config: cfg })({ kind: 'ai_budget', level: 80, month: month(), userId: w.admin.id, ...payload }, { db: t.db });
    await send({ userId: oldAdmin.id });
    await send({ userId: w.leadA.id });
    await send({ month: '2020-01' });
    await send({}, testConfig({ aiSpend: { ...PRICES, monthlyBudgetUsd: 50 } }));
    await send({}, testConfig({ aiSpend: { ...PRICES, monthlyBudgetUsd: null } }));
    for (const level of [50, 0, '80', null, 120]) await send({ level });                 // only exactly 80 or 100
    expect(mailer.sent).toEqual([]);
  });
});

describe('GET /api/admin/ai-usage (FR-ADM-03)', () => {
  test('admins only: learners and team leads get 403, signed out 401', async () => {
    expect((await learner.get('/api/admin/ai-usage')).status).toBe(403);
    expect((await lead.get('/api/admin/ai-usage')).status).toBe(403);
    expect((await request(t.app).get('/api/admin/ai-usage')).status).toBe(401);
    expect((await admin.get('/api/admin/ai-usage')).status).toBe(200);
  });

  test('with no use: this month and the previous one only (D3), all zero, newest first', async () => {
    const { body } = await admin.get('/api/admin/ai-usage');
    expect(body.months).toHaveLength(2);
    expect(body.months[0]).toEqual({ month: utcMonth().month, calls: 0, failures: 0, tokensIn: 0, tokensOut: 0, costUsd: 0, tasks: [] });
    expect(body.months.map((m) => m.month)).toEqual([...body.months.map((m) => m.month)].sort().reverse());
    expect(body).toMatchObject({ budgetUsd: 10, prices: PRICES, current: { spentUsd: 0, percentUsed: 0, stopped: false } });
  });

  test('calls, failures, tokens and estimated cost by month and task, the budget used, and no person anywhere', async () => {
    const now = new Date();
    const lastMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 10));
    const twoBack = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 2, 10));
    await spent(2, { tokensIn: 1000, tokensOut: 100 });
    await spent(1.5, { tokensIn: 500, tokensOut: 50, outcome: 'timeout' });
    await spent(0.25, { task: 'coach_answer', tokensIn: 10, tokensOut: 5 });
    await spent(null, { at: lastMonth, tokensIn: 1_000_000, tokensOut: 0 });     // estimated: 2 dollars
    await spent(99, { at: twoBack });                                              // older than the screen shows (and kept by cleanup)
    const { body } = await admin.get('/api/admin/ai-usage');
    expect(body.months[0]).toMatchObject({ calls: 3, failures: 1, tokensIn: 1510, tokensOut: 155, costUsd: 3.75 });
    expect(body.months[0].tasks).toEqual([
      { task: 'coach_answer', calls: 1, failures: 0, tokensIn: 10, tokensOut: 5, costUsd: 0.25 },
      { task: 'draft_questions', calls: 2, failures: 1, tokensIn: 1500, tokensOut: 150, costUsd: 3.5 },
    ]);
    expect(body.months[1]).toMatchObject({ month: lastMonth.toISOString().slice(0, 7), calls: 1, costUsd: 2 });
    expect(body.months.reduce((sum, m) => sum + m.calls, 0)).toBe(4);
    expect(body.current).toEqual({ month: utcMonth().month, spentUsd: 3.75, percentUsed: 37, stopped: false });
    const text = JSON.stringify(body);
    for (const person of [w.admin, w.leadA, w.learner, admin2]) expect(text).not.toContain(person.email);
    expect(text).not.toMatch(/Test User|user_?id|email|name/i);
  });

  test('a reached budget shows as stopped; without a budget there is no percentage', async () => {
    await spent(10);
    expect((await admin.get('/api/admin/ai-usage')).body.current).toMatchObject({ spentUsd: 10, percentUsed: 100, stopped: true });
    const noBudget = await signedIn(t.appWith({ aiSpend: { ...PRICES, monthlyBudgetUsd: null } }), w.admin.email);
    const { body } = await noBudget.get('/api/admin/ai-usage');
    expect(body).toMatchObject({ budgetUsd: null, aiEnabled: false, current: { spentUsd: 10, percentUsed: null, stopped: false } });
  });
});
