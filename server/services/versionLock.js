export class DraftRequiredError extends Error {
  constructor() {
    super('The version is no longer a draft.');
    this.status = 409;
    this.publicMessage = 'Only a draft can be changed. Start a new draft first.';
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
