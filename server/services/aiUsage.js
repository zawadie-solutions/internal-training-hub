import { COST_SQL, costParams, percentUsed, spendSettings, utcMonth } from '../ai/budget.js';

/** This UTC month and the previous one: all that the daily cleanup keeps (plan 2026-12-11, D3; was 7 months, C6). */
export const USAGE_MONTHS = 2;

const round6 = (value) => Math.round(Number(value) * 1_000_000) / 1_000_000;
const empty = () => ({ calls: 0, failures: 0, tokensIn: 0, tokensOut: 0, costUsd: 0 });

/**
 * The AI usage screen for admins (FR-ADM-03): calls, tokens, estimated cost and failures per UTC month and task, and
 * this month's spend against the budget. ai_usage holds no person, so none can appear here. One query.
 */
export async function aiUsageReport(db, config, at = new Date()) {
  const spend = spendSettings(config);
  const months = [];
  for (let back = 0; back < USAGE_MONTHS; back += 1) {
    months.push(utcMonth(new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() - back, 1))));
  }
  const rows = await db.query(
    `SELECT DATE_FORMAT(created_at, '%Y-%m') AS month, task, COUNT(*) AS calls, SUM(outcome <> 'ok') AS failures,
       SUM(tokens_in) AS tokens_in, SUM(tokens_out) AS tokens_out, SUM(${COST_SQL}) AS cost
     FROM ai_usage WHERE created_at >= ? GROUP BY month, task ORDER BY month, task`,
    [...costParams(spend), months.at(-1).start]);

  const byMonth = new Map(months.map(({ month }) => [month, { month, ...empty(), tasks: [] }]));
  for (const row of rows) {
    const entry = byMonth.get(row.month);
    if (!entry) continue;                                               // a clock ahead of ours: not one of the months
    const task = {
      task: row.task, calls: Number(row.calls), failures: Number(row.failures),
      tokensIn: Number(row.tokens_in), tokensOut: Number(row.tokens_out), costUsd: round6(row.cost),
    };
    entry.tasks.push(task);
    for (const key of ['calls', 'failures', 'tokensIn', 'tokensOut', 'costUsd']) entry[key] += task[key];
  }
  const list = [...byMonth.values()].map((m) => ({ ...m, costUsd: round6(m.costUsd) }));
  const spent = list[0].costUsd;
  const budget = spend.monthlyBudgetUsd;
  return {
    aiEnabled: Boolean(config.ai),
    prices: { inputPerMTok: spend.inputPerMTok, outputPerMTok: spend.outputPerMTok },
    budgetUsd: budget,
    current: { month: list[0].month, spentUsd: spent, percentUsed: percentUsed(spent, budget), stopped: Boolean(budget) && spent >= budget },
    months: list,
  };
}
