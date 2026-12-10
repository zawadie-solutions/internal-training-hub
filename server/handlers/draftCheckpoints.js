import { AiError } from '../ai/provider.js';
import { CHECKPOINT_DRAFT_INSTRUCTIONS, CHECKPOINT_DRAFT_SCHEMA, DRAFT_TASK, checkpointDraftInput, draftCount, readCheckpointDraft } from '../ai/checkpoints.js';
import { checkpointWording, DRAFT_CHANGED, DRAFT_NOT_EDITABLE, failCheckpointDraft, storeCheckpointDraft } from '../services/checkpoints.js';
import { cutNotice, draftSources, sourceFingerprint } from '../services/quizSources.js';
import { DRAFT_RUNS } from './draftQuestions.js';

const FAILED = 'The AI draft failed. Try again or write the checkpoints by hand.';

/**
 * The draft_checkpoints job (plan 2026-12-10, C5): unapproved AI checkpoints for a video lesson version from its ready
 * transcript, or the draft failed with the reason in words. A busy service is tried again by the worker as for quiz
 * drafts (DRAFT_RUNS runs); a budget stop fails at once.
 */
export function draftCheckpointsHandler({ ai }) {
  return async (payload, { db, attempt = 1 }) => {
    const versionId = payload.versionId;
    const [draft] = await db.query('SELECT status FROM checkpoint_drafts WHERE lesson_version_id = ?', [versionId]);
    if (draft?.status !== 'pending') return;                              // deleted, or the lead moved on
    if (!ai?.available) return failCheckpointDraft(db, versionId, 'AI drafting is turned off. Write the checkpoints by hand.');
    const [version] = await db.query(
      'SELECT v.status, vd.duration_seconds FROM lesson_versions v LEFT JOIN videos vd ON vd.lesson_version_id = v.id WHERE v.id = ?', [versionId]);
    if (!['draft', 'published'].includes(version?.status)) return failCheckpointDraft(db, versionId, DRAFT_NOT_EDITABLE);
    const duration = version.duration_seconds === null ? null : Math.floor(Number(version.duration_seconds));

    const { kind, sources, cut, error } = await draftSources(db, versionId);
    if (error) return failCheckpointDraft(db, versionId, error);
    if (kind !== 'video') return failCheckpointDraft(db, versionId, 'Checkpoints are for video lessons only.');
    const source = sourceFingerprint(sources);
    if (payload.source && payload.source !== source) return failCheckpointDraft(db, versionId, DRAFT_CHANGED);

    let items;
    try {
      items = await ai.structured({
        db,
        task: DRAFT_TASK,
        model: ai.models.authoring,
        instructions: CHECKPOINT_DRAFT_INSTRUCTIONS,
        input: checkpointDraftInput({ count: draftCount(duration), durationSeconds: duration, sources }),
        schemaName: 'checkpoint_draft',
        schema: CHECKPOINT_DRAFT_SCHEMA,
        maxOutputTokens: 8000,
        validate: (data) => readCheckpointDraft(data, sources, duration),
      });
    } catch (err) {
      if (err instanceof AiError && err.transient && attempt < DRAFT_RUNS) throw new Error(`AI checkpoint draft not written yet: ${err.outcome}`);
      if (!(err instanceof AiError)) console.error(`[worker] AI checkpoint draft for version ${versionId} failed: ${err.message}`);
      return failCheckpointDraft(db, versionId, err instanceof AiError ? checkpointWording(err.publicMessage) : FAILED);
    }

    if ((await storeCheckpointDraft(db, versionId, items, source, cutNotice(cut))) === 'not_editable') {
      await failCheckpointDraft(db, versionId, DRAFT_NOT_EDITABLE);
    }
  };
}
