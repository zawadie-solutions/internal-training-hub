import OpenAI, { APIConnectionError, APIConnectionTimeoutError, APIUserAbortError } from 'openai';

/**
 * The one door to the AI provider (spec section 9, plan 2026-12-09 Q10). OpenAI's Responses API with store: false, a
 * strict JSON schema, no tools or streaming. Each attempt times out after 45 seconds; a rate limit, server error,
 * timeout or lost connection is tried once more, and the whole call stays under 100 seconds. Every attempt is logged in
 * ai_usage (task, model, tokens, latency, outcome; never who asked). The client is injectable: tests use
 * tests/helpers/fakeAi.js and never reach OpenAI.
 */
export const AI_ATTEMPT_MS = 45_000;
export const AI_TOTAL_MS = 100_000;
const RETRY_WAIT_MS = 2_000;

/** `publicMessage` is safe to show a lead. `transient` says a later try may work. */
export class AiError extends Error {
  constructor(publicMessage, { transient = false, outcome = 'error' } = {}) {
    super(publicMessage);
    this.publicMessage = publicMessage;
    this.transient = transient;
    this.outcome = outcome;
  }
}

const BUSY = 'The AI service is busy or unreachable right now. Try again later or write the questions by hand.';

function asAiError(err) {
  if (err instanceof AiError) return err;
  if (err instanceof APIConnectionTimeoutError || err instanceof APIUserAbortError || err?.name === 'TimeoutError' || err?.name === 'AbortError') {
    return new AiError('The AI service took too long to answer. Try again later or write the questions by hand.', { transient: true, outcome: 'timeout' });
  }
  if (err instanceof APIConnectionError) return new AiError(BUSY, { transient: true, outcome: 'connection' });
  // A 429 with this code means the project's spend limit is reached: waiting does not help (spec section 9).
  if (err?.status === 429 && err.code === 'insufficient_quota') {
    return new AiError('The AI budget for this month is used up. Ask an admin, or write the questions by hand.', { outcome: 'quota' });
  }
  if (err?.status === 429) return new AiError(BUSY, { transient: true, outcome: 'rate_limited' });
  if (err?.status >= 500) return new AiError(BUSY, { transient: true, outcome: 'server_error' });
  if (err?.status) return new AiError('The AI service refused the request. Ask an admin to check the AI settings.', { outcome: `api_${err.status}` });
  return new AiError('The AI draft failed. Try again or write the questions by hand.', { outcome: 'error' });
}

/** Rejects when `signal` aborts, even if the client ignores it. */
function untilAborted(promise, signal) {
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new APIUserAbortError());
    if (signal.aborted) return onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
    return undefined;
  });
}

const outputText = (response) => {
  if (typeof response?.output_text === 'string' && response.output_text) return response.output_text;
  return (response?.output ?? []).filter((item) => item.type === 'message')
    .flatMap((item) => item.content ?? []).filter((c) => c.type === 'output_text').map((c) => c.text).join('');
};
const refused = (response) => (response?.output ?? []).some((item) => (item.content ?? []).some((c) => c.type === 'refusal'));

/** Reads the structured answer of one response, or throws an AiError that is not worth retrying. */
function readResponse(response) {
  if (response?.status === 'incomplete') throw new AiError('The AI answer was cut off. Try again or write the questions by hand.', { outcome: 'incomplete' });
  if (refused(response)) throw new AiError('The AI declined to draft questions from this material. Write them by hand.', { outcome: 'refused' });
  if (response?.status && response.status !== 'completed') throw new AiError('The AI draft failed. Try again or write the questions by hand.', { outcome: `status_${response.status}` });
  try {
    return JSON.parse(outputText(response));
  } catch {
    throw new AiError('The AI answer could not be read. Try again or write the questions by hand.', { outcome: 'invalid_json' });
  }
}

async function logUsage(db, row) {
  try {
    await db.query('INSERT INTO ai_usage (task, model, tokens_in, tokens_out, latency_ms, outcome) VALUES (?, ?, ?, ?, ?, ?)',
      [row.task, row.model.slice(0, 100), row.tokensIn, row.tokensOut, row.latencyMs, row.outcome.slice(0, 50)]);
  } catch (err) {
    console.error(`[ai] usage not logged: ${err.message}`);
  }
}

/**
 * `config.ai` null means AI is off: `available` is false and nothing can be sent. Options are for tests: `client` (an
 * object with responses.create), shorter timings, and `now`.
 */
export function createAi(config, { client, attemptMs = AI_ATTEMPT_MS, totalMs = AI_TOTAL_MS, retryWaitMs = RETRY_WAIT_MS, now = Date.now } = {}) {
  if (!config.ai) return { available: false };
  const openai = client ?? new OpenAI({ apiKey: config.ai.apiKey, maxRetries: 0, timeout: attemptMs });

  /**
   * One structured call. `validate(data)` turns the parsed JSON into the result or throws an AiError (logged as such).
   * The input must already be free of names, emails and user ids.
   */
  async function structured({ db, task, model, instructions, input, schemaName, schema, maxOutputTokens, validate }) {
    const deadline = AbortSignal.timeout(totalMs);
    for (let attempt = 1; ; attempt += 1) {
      const started = now();
      let response;
      let usage = { tokensIn: 0, tokensOut: 0 };
      try {
        const signal = AbortSignal.any([deadline, AbortSignal.timeout(attemptMs)]);
        response = await untilAborted(openai.responses.create({
          model,
          instructions,
          input,
          store: false,
          max_output_tokens: maxOutputTokens,
          text: { format: { type: 'json_schema', name: schemaName, schema, strict: true } },
        }, { signal, timeout: attemptMs, maxRetries: 0 }), signal);
        usage = { tokensIn: response?.usage?.input_tokens ?? 0, tokensOut: response?.usage?.output_tokens ?? 0 };
        const result = validate(readResponse(response));
        await logUsage(db, { task, model, ...usage, latencyMs: now() - started, outcome: 'ok' });
        return result;
      } catch (raw) {
        const err = asAiError(raw);
        await logUsage(db, { task, model, ...usage, latencyMs: now() - started, outcome: err.outcome });
        // Two attempts of 45 seconds and the wait between them fit in 100 seconds; the deadline cuts anything longer.
        if (!err.transient || attempt >= 2 || deadline.aborted) throw err;
        await new Promise((resolve) => { setTimeout(resolve, retryWaitMs); });
      }
    }
  }

  return { available: true, models: { default: config.ai.model, authoring: config.ai.authoringModel }, structured };
}
