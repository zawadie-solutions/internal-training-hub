export class DraftRequiredError extends Error {
  constructor(publicMessage = 'Only a draft can be changed. Start a new draft first.') {
    super('The version is no longer in an allowed state.');
    this.status = 409;
    this.publicMessage = publicMessage;
  }
}

/**
 * Call as the first statement of a transaction that changes a version's content. It locks the version row, so a
 * concurrent submit or publish waits, and refuses (409) when the version is no longer a draft.
 */
export async function lockDraftVersion(tx, versionId) {
  const [row] = await tx.query('SELECT status FROM lesson_versions WHERE id = ? FOR UPDATE', [versionId]);
  if (!row || row.status !== 'draft') throw new DraftRequiredError();
}

/**
 * Locks a version row for deletion and refuses (409, with the given message) unless its state is one of `states`.
 * Returns the state, or null when the row is already gone: a second delete of the same version is not an error.
 * Take the lesson row lock first (see publishing.js).
 */
export async function lockVersionForDeletion(tx, versionId, states, publicMessage) {
  const [row] = await tx.query('SELECT status FROM lesson_versions WHERE id = ? FOR UPDATE', [versionId]);
  if (!row) return null;
  if (!states.includes(row.status)) throw new DraftRequiredError(publicMessage);
  return row.status;
}
