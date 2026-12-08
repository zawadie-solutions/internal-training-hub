import { useState } from 'react';
import { api } from '../../api.js';
import Dialog from '../Dialog.jsx';
import FormError from '../FormError.jsx';
import { inputClass, labelClass, primaryButton, secondaryButton } from '../ui.js';
import { countOf, isStale } from './shared.jsx';

const COMPANY = 'company';
export const UNKNOWN_COURSE = 'A course you cannot assign';
// The order counts: it is the order the bundle's courses are kept in.
const sameCourses = (a, b) => a.length === b.length && a.every((id, index) => id === b[index]);

/**
 * Create (no `bundle`) or edit a bundle (FR-ASN-02). `teams` are those the person may create for; a bundle never moves
 * to another team. Courses the person cannot see are not listed and the server keeps them in place.
 * Only what was changed here is sent, so a rename does not undo courses someone else added meanwhile.
 */
export default function BundleDialog({ bundle, options, isAdmin, onClose, onSaved, onStale }) {
  const { courses, teams } = options;
  const [typedName, setName] = useState(null); // null until the field is used
  const [team, setTeam] = useState(!isAdmin && teams.length === 1 ? String(teams[0].id) : '');
  const [picked, setPicked] = useState(null); // { from, ids } once a box has been used
  const [filter, setFilter] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const name = typedName ?? bundle?.name ?? '';
  const current = bundle?.courseIds ?? [];
  // A course the bundle holds but the options do not (archived) stays listed, so it can be kept or taken out.
  const extras = current.filter((id) => !courses.some((c) => c.id === id)).map((id) => ({ id, title: UNKNOWN_COURSE }));
  const all = [...courses, ...extras];
  // In the bundle's order, new ones at the end. A ticked course that has no box any more (archived meanwhile) is left out.
  const wantedIds = picked?.ids ?? current;
  const chosen = wantedIds.filter((id) => all.some((c) => c.id === id));
  const toggle = (id, on) => setPicked((before) => {
    const ids = before?.ids ?? current;
    return { from: before?.from ?? current, ids: on ? [...ids, id] : ids.filter((other) => other !== id) };
  });
  const wanted = filter.trim().toLowerCase();
  const shown = wanted ? all.filter((c) => `${c.title} ${c.teamName ?? ''}`.toLowerCase().includes(wanted)) : all;

  const title = bundle ? 'Edit bundle' : 'New bundle';
  if (!bundle && !isAdmin && teams.length === 0) {
    return (
      <Dialog title={title} onClose={onClose}>
        <div className="space-y-4">
          <p>You do not lead a team yet, so you cannot create a bundle. Ask an administrator.</p>
          <div className="flex justify-end">
            <button type="button" data-autofocus onClick={onClose} className={secondaryButton}>Close</button>
          </div>
        </div>
      </Dialog>
    );
  }

  async function onSubmit(event) {
    event.preventDefault();
    if (!name.trim()) { setError('Enter a bundle name of up to 120 characters.'); return; }
    const changes = bundle && {
      ...(typedName !== null && typedName.trim() !== bundle.name ? { name: typedName } : {}),
      ...(picked && !sameCourses(picked.from, chosen) ? { courseIds: chosen } : {}),
    };
    if (changes && Object.keys(changes).length === 0) { onClose(); return; }
    setBusy(true);
    setError('');
    try {
      if (bundle) await api(`/bundles/${bundle.id}`, { method: 'PATCH', body: changes });
      else await api('/bundles', { method: 'POST', body: { name, teamId: team === COMPANY ? null : Number(team), courseIds: chosen } });
      onSaved(`Bundle ${name.trim()} ${bundle ? 'saved' : 'created'}`);
    } catch (err) {
      setError(err.message);
      setBusy(false);
      if (isStale(err)) onStale();
    }
  }

  return (
    <Dialog title={title} onClose={onClose}>
      <form onSubmit={onSubmit} className="space-y-4">
        <FormError>{error}</FormError>
        <div>
          <label htmlFor="bundle-name" className={labelClass}>Name</label>
          <input id="bundle-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required className={inputClass} />
        </div>
        {bundle ? (
          <p className="text-sm text-ink-soft">For: <span className="font-semibold text-ink">{bundle.teamName ?? 'Company-wide'}</span></p>
        ) : (
          <div>
            <label htmlFor="bundle-team" className={labelClass}>Team</label>
            <select id="bundle-team" value={team} onChange={(e) => setTeam(e.target.value)} required className={inputClass}>
              <option value="">Choose a team</option>
              {isAdmin && <option value={COMPANY}>Company-wide</option>}
              {teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </div>
        )}
        <fieldset className="min-w-0">
          <legend className={labelClass}>Courses</legend>
          {all.length === 0 ? (
            <p className="text-ink-soft">There are no courses you can add yet.</p>
          ) : (
            <>
              <label htmlFor="bundle-filter" className="mb-1 block text-sm">Filter courses</label>
              <input
                id="bundle-filter"
                type="search"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }}
                autoComplete="off"
                className={inputClass}
              />
              <p role="status" className="mt-1 text-xs text-ink-soft">
                {countOf(chosen.length, 'course')} chosen{wanted ? `, ${shown.length} shown` : ''}
              </p>
              <ul className="mt-1 max-h-56 divide-y divide-line overflow-y-auto rounded-sm border border-line">
                {shown.map((c) => (
                  <li key={c.id}>
                    <label className="flex items-start gap-2 px-3 py-2">
                      <input
                        type="checkbox"
                        checked={chosen.includes(c.id)}
                        onChange={(e) => toggle(c.id, e.target.checked)}
                        className="mt-1 size-4 shrink-0"
                      />
                      <span className="min-w-0 break-words">
                        {c.title}{c.teamName ? ` (${c.teamName})` : ''}{c.published === false ? ', nothing published yet' : ''}
                      </span>
                    </label>
                  </li>
                ))}
                {shown.length === 0 && <li className="px-3 py-2 text-ink-soft">No courses match.</li>}
              </ul>
            </>
          )}
        </fieldset>
        {chosen.length < wantedIds.length && (
          <p role="status" className="rounded-sm border border-amber-200 bg-amber-50 px-3 py-2 text-amber-800">
            A course you had chosen can no longer be added, so it has been left out.
          </p>
        )}
        {bundle?.hiddenCourses > 0 && (
          <p className="text-sm text-ink-soft">
            {countOf(bundle.hiddenCourses, 'more course')} you cannot see {bundle.hiddenCourses === 1 ? 'stays' : 'stay'} in this bundle.
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-3 pt-2">
          <button type="button" onClick={onClose} className={secondaryButton}>Cancel</button>
          <button type="submit" disabled={busy} className={primaryButton}>{busy ? 'Saving…' : 'Save bundle'}</button>
        </div>
      </form>
    </Dialog>
  );
}
