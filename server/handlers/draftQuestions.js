import { AiError } from '../ai/provider.js';
import { DRAFT_COUNT, DRAFT_INSTRUCTIONS, DRAFT_SCHEMA, draftInput, readDraft } from '../ai/quizDraft.js';
import { cutNotice, draftSources, sourceFingerprint } from '../services/quizSources.js';
import { DRAFT_SOURCE_CHANGED, failDraft, storeDraft } from '../services/quizzes.js';

// Runs of the job that may call the AI. A busy or unreachable service is tried again by the worker (after 1, then 5
// minutes); after the third run the lead is told and writes the questions by hand.
export const DRAFT_RUNS = 3;
const FAILED = 'The AI draft failed. Try again or write the questions by hand.';

/**
 * The draft_questions job (plan 2026-12-09, Q9): writes an unapproved AI draft of a draft version's quiz from its
 * material, or sets draft_status to failed with the reason in words. Nothing else changes when it fails.
 */
export function draftQuestionsHandler({ ai }) {
  return async (payload, { db, attempt = 1 }) => {
    const versionId = payload.versionId;
    const [quiz] = await db.query('SELECT draft_status FROM quizzes WHERE lesson_version_id = ?', [versionId]);
    if (quiz?.draft_status !== 'pending') return;                         // deleted, or the lead moved on
    if (!ai?.available) return failDraft(db, versionId, 'AI drafting is turned off. Write the questions by hand.');
    const [version] = await db.query('SELECT status FROM lesson_versions WHERE id = ?', [versionId]);
    if (version?.status !== 'draft') return failDraft(db, versionId, 'The version is no longer a draft. Start a new draft to draft questions.');

    const { kind, sources, cut, error } = await draftSources(db, versionId);
    if (error) return failDraft(db, versionId, error);
    // The material the lead asked a draft of was replaced before the job ran: the lead starts again on the new one.
    const source = sourceFingerprint(sources);
    if (payload.source && payload.source !== source) return failDraft(db, versionId, DRAFT_SOURCE_CHANGED);

    let questions;
    try {
      questions = await ai.structured({
        db,
        task: 'draft_questions',
        model: ai.models.authoring,
        instructions: DRAFT_INSTRUCTIONS,
        input: draftInput({ kind, count: DRAFT_COUNT[kind], sources }),
        schemaName: 'quiz_draft',
        schema: DRAFT_SCHEMA,
        maxOutputTokens: 16_000,
        validate: (data) => readDraft(data, sources),
      });
    } catch (err) {
      if (err instanceof AiError && err.transient && attempt < DRAFT_RUNS) throw new Error(`AI draft not written yet: ${err.outcome}`);
      if (!(err instanceof AiError)) console.error(`[worker] AI draft for version ${versionId} failed: ${err.message}`);
      return failDraft(db, versionId, err instanceof AiError ? err.publicMessage : FAILED);
    }

    if ((await storeDraft(db, versionId, questions, source, cutNotice(cut))) === 'not_draft') {
      await failDraft(db, versionId, 'The version is no longer a draft. Start a new draft to draft questions.');
    }
  };
}
