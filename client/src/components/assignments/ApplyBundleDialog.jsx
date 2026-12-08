import { useState } from 'react';
import { api } from '../../api.js';
import Dialog from '../Dialog.jsx';
import FormError from '../FormError.jsx';
import { inputClass, labelClass, primaryButton, secondaryButton } from '../ui.js';
import { countOf, DueDateField, HiddenCoursesNote, isStale } from './shared.jsx';

/** Gives a bundle to everyone on a team today (FR-ASN-02). Whoever already has it keeps their date. */
export default function ApplyBundleDialog({ bundle, teams, onClose, onApplied, onStale }) {
  const [teamId, setTeamId] = useState(teams.length === 1 ? String(teams[0].id) : '');
  const [dueDate, setDueDate] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function onSubmit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const result = await api(`/bundles/${bundle.id}/apply`, { method: 'POST', body: { teamId: Number(teamId), dueDate: dueDate || null } });
      const team = teams.find((t) => String(t.id) === teamId);
      onApplied(`${bundle.name} applied to ${team.name}. Assigned to ${countOf(result.assigned, 'person', 'people')}. `
        + `${result.alreadyHad} already had it. ${result.skipped} skipped (assigned by an administrator).`);
    } catch (err) {
      setError(err.message);
      setBusy(false);
      if (isStale(err)) onStale();
    }
  }

  return (
    <Dialog title={`Apply ${bundle.name} to a team`} onClose={onClose}>
      {teams.length === 0 ? (
        <div className="space-y-4">
          <p>There is no team you can apply this to.</p>
          <div className="flex justify-end">
            <button type="button" data-autofocus onClick={onClose} className={secondaryButton}>Close</button>
          </div>
        </div>
      ) : (
        <form onSubmit={onSubmit} className="space-y-4">
          <FormError>{error}</FormError>
          <p>The bundle is given to everyone on the team now. People who join later do not get it. Anyone who already has it keeps their due date.</p>
          <HiddenCoursesNote bundle={bundle} />
          <div>
            <label htmlFor="apply-team" className={labelClass}>Team</label>
            <select id="apply-team" value={teamId} onChange={(e) => setTeamId(e.target.value)} required className={inputClass}>
              <option value="">Choose a team</option>
              {teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </div>
          <DueDateField id="apply-due" value={dueDate} onChange={setDueDate} />
          <div className="flex flex-wrap justify-end gap-3 pt-2">
            <button type="button" onClick={onClose} className={secondaryButton}>Cancel</button>
            <button type="submit" disabled={busy} className={primaryButton}>{busy ? 'Applying…' : 'Apply'}</button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
