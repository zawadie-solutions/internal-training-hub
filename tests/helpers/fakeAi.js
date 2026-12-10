import { APIConnectionTimeoutError, InternalServerError, RateLimitError } from 'openai';
import { createAi } from '../../server/ai/provider.js';

/**
 * A stand-in for the OpenAI client: only responses.create, which records each request and answers from a queue. A
 * queued Error is thrown, a function is called with the request (it may return a promise that never settles), anything
 * else is returned as the response. With nothing queued it answers with `fallback`. No test reaches OpenAI.
 */
export function fakeAiClient() {
  const calls = [];
  const queue = [];
  const client = {
    calls,
    fallback: null,
    answerNext: (...values) => { queue.push(...values); },
    responses: {
      create: async (body, options) => {
        calls.push({ body, options });
        const next = queue.length ? queue.shift() : client.fallback;
        if (next instanceof Error) throw next;
        if (typeof next === 'function') return next(body, options);
        return next;
      },
    },
  };
  return client;
}

/** A completed Responses API answer whose JSON text is `data`. */
export const aiAnswer = (data, { tokensIn = 1200, tokensOut = 400 } = {}) => {
  const text = typeof data === 'string' ? data : JSON.stringify(data);
  return {
    id: 'resp_test', status: 'completed', output_text: text,
    output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }],
    usage: { input_tokens: tokensIn, output_tokens: tokensOut, total_tokens: tokensIn + tokensOut },
  };
};

/** `n` valid drafted questions citing `sourceId`. */
export const draftedQuestions = (n, sourceId = 'S1', over = {}) => ({
  questions: Array.from({ length: n }, (_v, i) => ({
    question: `What is step ${i + 1}?`, options: [`Step ${i + 1} right`, 'Wrong a', 'Wrong b', 'Wrong c'], correct_index: i % 4,
    explanation: `The SOP says step ${i + 1}.`, source_id: sourceId, ...over,
  })),
});

export const errors = {
  rateLimit: () => new RateLimitError(429, { message: 'slow down' }, 'Rate limit', new Headers()),
  // What OpenAI answers when the project's spend limit is reached.
  quota: () => new RateLimitError(429, { message: 'You exceeded your current quota.', type: 'insufficient_quota', code: 'insufficient_quota' }, 'Quota', new Headers()),
  server: () => new InternalServerError(500, { message: 'oops' }, 'Server error', new Headers()),
  timeout: () => new APIConnectionTimeoutError(),
};

/** The provider module on a fake client, with AI turned on and short timings. */
export function fakeAi({ attemptMs = 200, totalMs = 1000, retryWaitMs = 5, aiSpend, now } = {}) {
  const client = fakeAiClient();
  const config = { ai: { apiKey: 'test-key', model: 'test-model', authoringModel: 'test-authoring' }, ...(aiSpend ? { aiSpend } : {}) };
  const ai = createAi(config, { client, attemptMs, totalMs, retryWaitMs, ...(now ? { now } : {}) });
  return { ai, client };
}
