import { DEFAULT_AI_PRICES } from '../config.js';
import { enqueue } from '../jobs.js';

/**
 * Estimated AI cost and the monthly budget (plan 2026-12-10, C6; FR-ADM-03). Costs are estimates from the prices in the
 * settings (input and output tokens; cached input is counted at the full input price). The month is the UTC month.
 */
export const BUDGET_ALERT_LEVELS = [80, 100];

export const spendSettings = (config) => config?.aiSpend ?? { ...DEFAULT_AI_PRICES, monthlyBudgetUsd: null };

/** The largest cost_usd holds (DECIMAL(12,6)). */
export const MAX_COST_USD = 999_999.999999;

/** US dollars, rounded to the column's 6 decimals and capped to what it holds, so the row is always stored. */
export const estimateCost = (tokensIn, tokensOut, { inputPerMTok, outputPerMTok }) =>
  Math.min(Math.round(((tokensIn * inputPerMTok) + (tokensOut * outputPerMTok))) / 1_000_000, MAX_COST_USD);

/** "2026-12" and the first instant of that UTC month. */
export function utcMonth(at = new Date()) {
  const start = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1));
  return { month: start.toISOString().slice(0, 7), start };
}

/** SQL for one row's cost: the stored estimate, or (rows logged before costs were kept) the current prices. Kept DECIMAL
 * so sums are exact and the budget is reached at exactly its amount. */
export const COST_SQL = 'COALESCE(cost_usd, CAST((tokens_in * ? + tokens_out * ?) / 1000000 AS DECIMAL(12,6)))';
export const costParams = (spend) => [spend.inputPerMTok, spend.outputPerMTok];

export async function monthSpend(db, spend, at = new Date()) {
  const { start } = utcMonth(at);
  const [row] = await db.query(`SELECT COALESCE(SUM(${COST_SQL}), 0) AS spent FROM ai_usage WHERE created_at >= ?`,
    [...costParams(spend), start]);
  return Number(row.spent);
}

/**
 * Whole percent of the budget used, rounded down so 100 means the budget is reached, counted in whole micro-dollars
 * (2.4 of 3 is 80). Null without a budget, or one too small to count (config asks for at least 0.01).
 */
export function percentUsed(spent, budget) {
  const micro = Math.round((budget ?? 0) * 1_000_000);
  return micro > 0 ? Math.floor((Math.round(spent * 1_000_000) * 100) / micro) : null;
}

/**
 * Queues one email to every active admin when this month's spend first reaches 80% or 100% of the budget. The
 * ai_budget_alerts key makes each level go out once a month even when calls cross it at the same time; when both are
 * reached at once only the 100% email is sent. Never throws: a failed alert must not fail the AI call.
 */
export async function alertBudget(db, spend, at = new Date()) {
  if (!spend.monthlyBudgetUsd) return;
  try {
    const percent = percentUsed(await monthSpend(db, spend, at), spend.monthlyBudgetUsd);
    const reached = BUDGET_ALERT_LEVELS.filter((level) => percent >= level);
    if (!reached.length) return;
    const { month } = utcMonth(at);
    const work = async (tx) => {
      const fresh = [];
      for (const level of reached) {
        const result = await tx.query('INSERT IGNORE INTO ai_budget_alerts (month, level) VALUES (?, ?)', [month, level]);
        if (result.affectedRows === 1) fresh.push(level);
      }
      if (!fresh.length) return;
      const level = Math.max(...fresh);
      const admins = await tx.query("SELECT id FROM users WHERE role = 'admin' AND status = 'active' ORDER BY id");
      for (const admin of admins) await enqueue(tx, 'send_email', { kind: 'ai_budget', userId: admin.id, month, level });
    };
    await (db.transaction ? db.transaction(work) : work(db));
  } catch (err) {
    console.error(`[ai] budget alert not queued: ${err.message}`);
  }
}

/** True when a budget is set and this month's spend has reached it. */
export async function budgetReached(db, spend, at = new Date()) {
  if (!spend.monthlyBudgetUsd) return false;
  return (await monthSpend(db, spend, at)) >= spend.monthlyBudgetUsd;
}
