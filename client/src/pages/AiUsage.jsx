import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../api.js';
import { useAuth } from '../auth.jsx';
import Notice from '../components/Notice.jsx';
import { EmptyState, ErrorState, Loading, NoAccess } from '../components/States.jsx';
import { card } from '../components/ui.js';

/** Words for the ai_usage task names; an unknown task shows as stored. */
const TASK_WORDS = {
  draft_questions: 'Quiz drafts',
  coach_answer: 'Coach answers',
  draft_checkpoints: 'Checkpoint drafts',
  assess_checkpoint: 'Checkpoint answers',
  connection_check: 'Connection checks',
};
const taskWord = (task) => TASK_WORDS[task] ?? task;
const count = (n) => n.toLocaleString('en-GB');
const usd = (n) => (n > 0 && n < 0.01 ? 'under $0.01' : `$${n.toFixed(2)}`);
const monthWord = (month) => new Date(`${month}-01T00:00:00Z`).toLocaleString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
// Up to 4 decimals, so a price of $0.075 is not shown as $0.08.
const price = (n) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;

/** This month against the budget, in words; the bar only illustrates the percentage. */
function ThisMonth({ data }) {
  const { current, budgetUsd } = data;
  let status;
  if (!budgetUsd) status = 'No monthly budget is set (AI_MONTHLY_BUDGET_USD), so AI work is never stopped by the app.';
  else if (current.stopped) status = 'Budget reached';
  else if (current.percentUsed >= 80) status = '80% of the budget reached';
  else status = 'Within budget';
  return (
    <section aria-labelledby="this-month" className={card}>
      <h2 id="this-month" className="text-lg font-bold">This month: {monthWord(current.month)}</h2>
      <dl className="mt-3 grid gap-4 sm:grid-cols-3">
        <div>
          <dt className="text-ink-soft">Estimated spend</dt>
          <dd className="text-2xl font-bold">{usd(current.spentUsd)}</dd>
        </div>
        <div>
          <dt className="text-ink-soft">Monthly budget</dt>
          <dd className="text-2xl font-bold">{budgetUsd ? price(budgetUsd) : 'None'}</dd>
        </div>
        {budgetUsd && (
          <div>
            <dt className="text-ink-soft">Budget used</dt>
            <dd className="text-2xl font-bold">{current.percentUsed}%</dd>
          </div>
        )}
      </dl>
      {budgetUsd && (
        <div aria-hidden="true" className="mt-3 h-2 overflow-hidden rounded-full bg-surface-high">
          <progress value={Math.min(current.percentUsed, 100)} max={100} className="block h-2 w-full" />
        </div>
      )}
      <p className="mt-3 font-semibold">{status}</p>
    </section>
  );
}

function MonthTable({ months }) {
  return (
    <div className="hidden overflow-x-auto rounded-md border border-line bg-surface md:block">
      <table className="w-full text-left">
        <caption className="sr-only">AI calls by month and task</caption>
        <thead className="bg-surface-low text-xs uppercase tracking-wider text-ink-soft">
          <tr>
            <th scope="col" className="px-4 py-3 font-bold">Month and task</th>
            <th scope="col" className="px-4 py-3 text-right font-bold">Calls</th>
            <th scope="col" className="px-4 py-3 text-right font-bold">Failed</th>
            <th scope="col" className="px-4 py-3 text-right font-bold">Tokens in</th>
            <th scope="col" className="px-4 py-3 text-right font-bold">Tokens out</th>
            <th scope="col" className="px-4 py-3 text-right font-bold">Estimated cost</th>
          </tr>
        </thead>
        {months.map((m) => (
          <tbody key={m.month} className="border-t border-line">
            <tr className="bg-surface">
              <th scope="row" className="px-4 py-3 font-bold">{monthWord(m.month)}</th>
              <td className="px-4 py-3 text-right font-semibold">{count(m.calls)}</td>
              <td className="px-4 py-3 text-right font-semibold">{count(m.failures)}</td>
              <td className="px-4 py-3 text-right font-semibold">{count(m.tokensIn)}</td>
              <td className="px-4 py-3 text-right font-semibold">{count(m.tokensOut)}</td>
              <td className="px-4 py-3 text-right font-semibold">{usd(m.costUsd)}</td>
            </tr>
            {m.tasks.map((task) => (
              <tr key={task.task}>
                <th scope="row" className="py-2 pl-8 pr-4 font-normal text-ink-soft">
                  <span className="sr-only">{monthWord(m.month)}: </span>{taskWord(task.task)}
                </th>
                <td className="px-4 py-2 text-right">{count(task.calls)}</td>
                <td className="px-4 py-2 text-right">{count(task.failures)}</td>
                <td className="px-4 py-2 text-right">{count(task.tokensIn)}</td>
                <td className="px-4 py-2 text-right">{count(task.tokensOut)}</td>
                <td className="px-4 py-2 text-right">{usd(task.costUsd)}</td>
              </tr>
            ))}
          </tbody>
        ))}
      </table>
    </div>
  );
}

function Figures({ row }) {
  const items = [['Calls', count(row.calls)], ['Failed', count(row.failures)], ['Tokens in', count(row.tokensIn)], ['Tokens out', count(row.tokensOut)], ['Estimated cost', usd(row.costUsd)]];
  return (
    <dl className="mt-2 grid gap-x-6 gap-y-1 min-[480px]:grid-cols-2">
      {items.map(([label, value]) => (
        <div key={label} className="flex justify-between gap-2"><dt className="text-ink-soft">{label}</dt><dd className="font-semibold">{value}</dd></div>
      ))}
    </dl>
  );
}

function MonthCards({ months }) {
  return (
    <ul className="space-y-3 md:hidden">
      {months.map((m) => (
        <li key={m.month} className="rounded-md border border-line bg-surface p-4">
          <h3 className="font-bold">{monthWord(m.month)}</h3>
          <Figures row={m} />
          {m.tasks.length > 0 && (
            <ul className="mt-3 space-y-3 border-t border-line pt-3">
              {m.tasks.map((task) => (
                <li key={task.task}>
                  <h4 className="font-semibold">{taskWord(task.task)}</h4>
                  <Figures row={task} />
                </li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * AI usage for admins (FR-ADM-03, plan 2026-12-10 C6): this month against the budget, and this month and the previous
 * month by task (older usage is deleted, D3). Usage is recorded without who asked, so no person appears.
 */
export default function AiUsage() {
  const { user } = useAuth();
  const isAdmin = user.role === 'admin';
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [denied, setDenied] = useState(false);

  const load = useCallback(async () => {
    setError('');
    try {
      setData(await api('/admin/ai-usage'));
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) setDenied(true);
      else setError(err.message);
    }
  }, []);
  useEffect(() => { if (isAdmin) load(); }, [isAdmin, load]);

  if (!isAdmin || denied) return <NoAccess />;

  let body;
  if (error) body = <ErrorState message={error} onRetry={() => { setData(null); load(); }} />;
  else if (!data) body = <Loading label="Loading AI usage…" />;
  else {
    const used = data.months.some((m) => m.calls > 0);
    body = (
      <div className="space-y-6">
        {!data.aiEnabled && (
          <p className="rounded-sm border border-line bg-surface-low px-3 py-2">AI is turned off (AI_ENABLED is not true), so nothing is sent to OpenAI. Earlier use is still shown.</p>
        )}
        {data.current.stopped && (
          <Notice title="The AI budget for this month is used up">
            All AI work is stopped until the month ends (UTC): AI quiz and checkpoint drafts fail with the reason (leads write them by hand), the coach does not answer and checkpoint answers are not checked. Videos, documents and quizzes keep working. To resume sooner, raise AI_MONTHLY_BUDGET_USD.
          </Notice>
        )}
        {!data.current.stopped && data.current.percentUsed >= 80 && (
          <Notice title="AI spend has reached 80% of the monthly budget">
            When it reaches 100%, all AI work stops until the month ends (UTC).
          </Notice>
        )}
        <ThisMonth data={data} />
        <section aria-labelledby="by-month">
          <h2 id="by-month" className="mb-3 text-lg font-bold">By month and task</h2>
          {used ? (
            <>
              <MonthTable months={data.months} />
              <MonthCards months={data.months} />
            </>
          ) : (
            <EmptyState title="No AI calls" text="No AI calls this month or last month." />
          )}
        </section>
        <p className="text-ink-soft">
          Costs are estimates from the prices in the settings: {price(data.prices.inputPerMTok)} per million input tokens and {price(data.prices.outputPerMTok)} per million output tokens (AI_PRICE_INPUT_PER_MTOK, AI_PRICE_OUTPUT_PER_MTOK). OpenAI&apos;s bill is what counts. Failed calls include timeouts and answers that did not pass the checks.
        </p>
      </div>
    );
  }

  return (
    <>
      <div className="mb-6 max-w-2xl">
        <h1 className="text-3xl font-bold tracking-tight">AI usage</h1>
        <p className="mt-1 text-ink-soft">Calls to the AI service, tokens and estimated cost for this month and the previous month. Older usage is deleted. Usage is recorded without who asked.</p>
      </div>
      {body}
    </>
  );
}
