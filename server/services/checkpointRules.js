/** Video checkpoints (plan 2026-12-10, C5): the limits and the check of one checkpoint, shared by the lead's edits and the AI draft. */
export const CHECKPOINT_LIMITS = { maxCheckpoints: 30, question: 500, expectedAnswer: 1000, maxSeconds: 86_400 };
/** The longest answer a learner may give. */
export const ANSWER_MAX_CHARS = 1000;

const oneLine = (value) => value.replace(/\s+/g, ' ').trim();

/**
 * One checkpoint as a lead (or the AI draft) sends it: `seconds` a whole number of seconds within the video (when its
 * length is known), a question and an optional expected answer the assessor is guided by. Returns { value } or { error }.
 */
export function cleanCheckpoint(input, durationSeconds = null) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { error: 'Send the checkpoint as an object.' };
  const { seconds } = input;
  if (!Number.isInteger(seconds) || seconds < 0 || seconds > CHECKPOINT_LIMITS.maxSeconds) return { error: 'Give the time as a whole number of seconds.' };
  if (durationSeconds !== null && seconds > durationSeconds) return { error: `Choose a time within the video (0 to ${durationSeconds} seconds).` };
  const question = typeof input.question === 'string' ? oneLine(input.question) : '';
  if (!question) return { error: 'Write the question.' };
  if (question.length > CHECKPOINT_LIMITS.question) return { error: `The question can have up to ${CHECKPOINT_LIMITS.question} characters.` };
  const raw = input.expectedAnswer ?? '';
  if (typeof raw !== 'string') return { error: 'The expected answer must be text.' };
  const expectedAnswer = raw.replace(/\r\n?/g, '\n').trim();
  if (expectedAnswer.length > CHECKPOINT_LIMITS.expectedAnswer) return { error: `The expected answer can have up to ${CHECKPOINT_LIMITS.expectedAnswer} characters.` };
  return { value: { seconds, question, expectedAnswer } };
}

/** A learner's answer: a string of 1 to ANSWER_MAX_CHARS characters after trimming. Returns { text } or { error }. */
export function cleanAnswer(raw) {
  if (typeof raw !== 'string') return { error: 'Write an answer.' };
  const text = raw.replace(/\r\n?/g, '\n').trim();
  if (!text) return { error: 'Write an answer.' };
  if (text.length > ANSWER_MAX_CHARS) return { error: `An answer can be at most ${ANSWER_MAX_CHARS} characters.` };
  return { text };
}
