import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../api.js';
import { useAuth } from '../auth.jsx';
import { bundleLabel, courseLabel, DueDateField, HiddenCoursesNote } from '../components/assignments/shared.jsx';
import Dialog from '../components/Dialog.jsx';
import FormError from '../components/FormError.jsx';
import Icon from '../components/Icon.jsx';
import { EmptyState, ErrorState, Loading, NoAccess } from '../components/States.jsx';
import StatusBadge from '../components/StatusBadge.jsx';
import { dangerButton, inputClass, labelClass, primaryButton, secondaryButton, smallButton, smallDangerButton } from '../components/ui.js';
import { ROLE_WORDS, ROLES } from '../roles.js';

const formatDate = (value) => new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const nameOf = (p) => p.name || p.email;

/** One checkbox per team, with a Lead checkbox that only a team lead can use. */
function TeamPicker({ teams, role, selection, onChange }) {
  if (teams === null) return <Loading label="Loading teams…" />;
  if (teams.length === 0) return <p className="text-ink-soft">No teams exist yet. Create one on the Teams screen.</p>;
  const isLeadRole = role === 'team_lead';
  return (
    <ul className="divide-y divide-line rounded-sm border border-line">
      {teams.map((t) => {
        const chosen = selection[t.id];
        return (
          <li key={t.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-3 py-2">
            <label className="flex min-w-0 items-center gap-2">
              <input
                type="checkbox"
                checked={Boolean(chosen)}
                onChange={(e) => {
                  const next = { ...selection };
                  if (e.target.checked) next[t.id] = { isLead: false };
                  else delete next[t.id];
                  onChange(next);
                }}
                className="size-4"
              />
              <span className="min-w-0 break-words font-semibold">{t.name}</span>
            </label>
            <label className={`flex items-center gap-2 ${isLeadRole && chosen ? '' : 'text-ink-soft'}`}>
              <input
                type="checkbox"
                checked={Boolean(chosen?.isLead) && isLeadRole}
                disabled={!isLeadRole || !chosen}
                onChange={(e) => onChange({ ...selection, [t.id]: { isLead: e.target.checked } })}
                className="size-4"
              />
              Lead<span className="sr-only"> of {t.name}</span>
            </label>
          </li>
        );
      })}
    </ul>
  );
}

const toTeamList = (selection, role) =>
  Object.entries(selection).map(([id, v]) => ({ teamId: Number(id), isLead: role === 'team_lead' && v.isLead }));

function useTeams() {
  const [teams, setTeams] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    api('/teams').then((d) => live && setTeams(d.teams)).catch((e) => live && setError(e.message));
    return () => { live = false; };
  }, []);
  return { teams, error };
}

/** Announced but not focused, unlike FormError: it appears by itself, and a failed submit must still take focus. */
function TeamsLoadError({ message }) {
  if (!message) return null;
  return <p role="alert" className="break-words rounded-sm border border-danger bg-danger-soft px-3 py-2 text-danger">{message}</p>;
}

/** The courses and bundles that can be given. `reload` asks again; a list already shown is kept if that fails. */
function useTrainingOptions() {
  const [options, setOptions] = useState(null);
  const [failed, setFailed] = useState(false);
  const reload = useCallback(async () => {
    try {
      const fresh = await api('/assignments/options');
      setOptions(fresh);
      return fresh;
    } catch {
      setFailed(true);
      return null;
    }
  }, []);
  useEffect(() => { reload(); }, [reload]);
  return { options, failed: failed && !options, reload };
}

const TRAINING_KINDS = [
  { key: 'courses', legend: 'Courses', label: courseLabel, empty: 'There are no courses yet.' },
  { key: 'bundles', legend: 'Bundles', label: bundleLabel, empty: 'There are no bundles yet.' },
];

/** Optional training given with an invitation, with one due date for all of it (FR-ADM-02). */
function TrainingPicker({ options, failed, chosen, onChange, dueDate, onDueDate }) {
  let content;
  if (failed) {
    content = (
      <p role="status" className="rounded-sm border border-amber-200 bg-amber-50 px-3 py-2 text-amber-800">
        Training could not be loaded. You can still send the invitation and give training afterwards on the Assignments screen.
      </p>
    );
  } else if (!options) {
    content = <Loading label="Loading training…" />;
  } else {
    content = (
      <div className="space-y-3">
        {TRAINING_KINDS.map(({ key, legend, label, empty }) => (
          <fieldset key={key} className="min-w-0">
            <legend className="mb-1 text-xs font-bold uppercase tracking-wider text-ink-soft">{legend}</legend>
            {options[key].length === 0 ? <p className="text-ink-soft">{empty}</p> : (
              <ul className="divide-y divide-line rounded-sm border border-line">
                {options[key].map((item) => {
                  const checked = chosen[key].includes(item.id);
                  return (
                    <li key={item.id} className="space-y-2 px-3 py-2">
                      <label className="flex min-w-0 items-start gap-2">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => onChange({
                            ...chosen,
                            [key]: e.target.checked ? [...chosen[key], item.id] : chosen[key].filter((id) => id !== item.id),
                          })}
                          className="mt-0.5 size-4 shrink-0"
                        />
                        <span className="min-w-0 break-words">{label(item)}</span>
                      </label>
                      {key === 'bundles' && checked && <HiddenCoursesNote bundle={item} />}
                    </li>
                  );
                })}
              </ul>
            )}
          </fieldset>
        ))}
        <div>
          <DueDateField id="invite-due" value={dueDate} onChange={onDueDate} describedBy="invite-due-hint" />
          <p id="invite-due-hint" className="mt-1 text-xs text-ink-soft">Applies to every course and bundle chosen above.</p>
        </div>
      </div>
    );
  }
  return (
    <fieldset className="min-w-0">
      <legend className={labelClass}>Training (optional)</legend>
      {content}
    </fieldset>
  );
}

function InviteDialog({ onClose, onInvited }) {
  const { teams, error: teamsError } = useTeams();
  const training = useTrainingOptions();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('learner');
  const [selection, setSelection] = useState({});
  const [chosen, setChosen] = useState({ courses: [], bundles: [] });
  const [dueDate, setDueDate] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function onSubmit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const withTraining = chosen.courses.length + chosen.bundles.length > 0;
    try {
      await api('/users', {
        method: 'POST',
        body: {
          email, role, teams: toTeamList(selection, role),
          ...(withTraining && { courseIds: chosen.courses, bundleIds: chosen.bundles, dueDate: dueDate || null }),
        },
      });
      onInvited(email);
    } catch (err) {
      // A chosen course or bundle may have gone since the list was read. Drop it, or every retry is refused too, and
      // say so: sending again would give less than was chosen.
      let unticked = false;
      if (err.status === 400 && withTraining) {
        const fresh = await training.reload();
        if (fresh) {
          const stillThere = (key) => (ids) => ids.filter((id) => fresh[key].some((item) => item.id === id));
          unticked = ['courses', 'bundles'].some((key) => stillThere(key)(chosen[key]).length < chosen[key].length);
          setChosen((old) => ({ courses: stillThere('courses')(old.courses), bundles: stillThere('bundles')(old.bundles) }));
        }
      }
      setError(unticked
        ? `${err.message} What is no longer available has been unticked. Check what is chosen, then send the invitation again.`
        : err.message);
      setBusy(false);
    }
  }

  return (
    <Dialog title="Invite person" onClose={onClose}>
      <form onSubmit={onSubmit} className="space-y-4">
        <FormError>{error}</FormError>
        <TeamsLoadError message={teamsError} />
        <div>
          <label htmlFor="invite-email" className={labelClass}>Work email</label>
          <input id="invite-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="off" className={inputClass} />
        </div>
        <div>
          <label htmlFor="invite-role" className={labelClass}>Role</label>
          <select id="invite-role" value={role} onChange={(e) => setRole(e.target.value)} className={inputClass}>
            {ROLES.map((r) => <option key={r} value={r}>{ROLE_WORDS[r]}</option>)}
          </select>
        </div>
        <fieldset>
          <legend className={labelClass}>Teams</legend>
          <TeamPicker teams={teams} role={role} selection={selection} onChange={setSelection} />
          {role !== 'team_lead' && <p className="mt-1 text-xs text-ink-soft">Only people with the Team lead role can be a team's lead.</p>}
        </fieldset>
        <TrainingPicker
          options={training.options}
          failed={training.failed}
          chosen={chosen}
          onChange={setChosen}
          dueDate={dueDate}
          onDueDate={setDueDate}
        />
        <div className="flex justify-end gap-3 pt-2">
          <button type="button" onClick={onClose} className={secondaryButton}>Cancel</button>
          <button type="submit" disabled={busy} className={primaryButton}>{busy ? 'Sending…' : 'Send invitation'}</button>
        </div>
      </form>
    </Dialog>
  );
}

function EditDialog({ person, isSelf, onClose, onSaved }) {
  const { teams, error: teamsError } = useTeams();
  const [role, setRole] = useState(person.role);
  const [selection, setSelection] = useState(() => Object.fromEntries(person.teams.map((t) => [t.id, { isLead: t.isLead }])));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function onSubmit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const body = { teams: toTeamList(selection, role) };
      if (!isSelf) body.role = role;
      const { user } = await api(`/users/${person.id}`, { method: 'PATCH', body });
      onSaved(user);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <Dialog title={`Edit ${nameOf(person)}`} onClose={onClose}>
      <form onSubmit={onSubmit} className="space-y-4">
        <FormError>{error}</FormError>
        <TeamsLoadError message={teamsError} />
        {isSelf ? (
          <p className="text-ink-soft">You cannot change your own role. Your role is {ROLE_WORDS[person.role]}.</p>
        ) : (
          <div>
            <label htmlFor="edit-role" className={labelClass}>Role</label>
            <select id="edit-role" value={role} onChange={(e) => setRole(e.target.value)} className={inputClass}>
              {ROLES.map((r) => <option key={r} value={r}>{ROLE_WORDS[r]}</option>)}
            </select>
          </div>
        )}
        <fieldset>
          <legend className={labelClass}>Teams</legend>
          <TeamPicker teams={teams} role={role} selection={selection} onChange={setSelection} />
          {role !== 'team_lead' && <p className="mt-1 text-xs text-ink-soft">Only people with the Team lead role can be a team's lead.</p>}
        </fieldset>
        <div className="flex justify-end gap-3 pt-2">
          <button type="button" onClick={onClose} className={secondaryButton}>Cancel</button>
          <button type="submit" disabled={busy || teams === null} className={primaryButton}>{busy ? 'Saving…' : 'Save changes'}</button>
        </div>
      </form>
    </Dialog>
  );
}

function DeactivateDialog({ person, onClose, onDone }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function confirm() {
    setBusy(true);
    setError('');
    try {
      const { user } = await api(`/users/${person.id}/deactivate`, { method: 'POST' });
      onDone(user);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <Dialog title={`Deactivate ${nameOf(person)}?`} onClose={onClose}>
      <div className="space-y-4">
        <FormError>{error}</FormError>
        <p>{nameOf(person)} is signed out at once and cannot sign in. Their progress is kept.</p>
        <div className="flex justify-end gap-3 pt-2">
          <button type="button" data-autofocus onClick={onClose} className={secondaryButton}>Cancel</button>
          <button type="button" onClick={confirm} disabled={busy} className={dangerButton}>{busy ? 'Deactivating…' : 'Deactivate'}</button>
        </div>
      </div>
    </Dialog>
  );
}

function InviteLine({ person }) {
  if (person.status !== 'invited') return null;
  return (
    <p className="mt-1 text-xs text-amber-800">
      {person.inviteExpiresAt ? `Invitation expires ${formatDate(person.inviteExpiresAt)}` : 'Invitation expired'}
    </p>
  );
}

function TeamList({ person }) {
  if (person.teams.length === 0) return <span className="text-ink-soft">No teams</span>;
  return (
    <ul className="flex flex-wrap gap-1">
      {person.teams.map((t) => (
        <li key={t.id} className="whitespace-nowrap rounded-sm bg-surface-low px-2 py-0.5 text-xs font-semibold">
          {t.name}{t.isLead ? ' (lead)' : ''}
        </li>
      ))}
    </ul>
  );
}

function Actions({ person, isSelf, busyId, onEdit, onResend, onDeactivate, onReactivate }) {
  const busy = busyId === person.id;
  const who = <span className="sr-only"> {nameOf(person)}</span>;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" onClick={() => onEdit(person)} className={smallButton}>Edit{who}</button>
      {person.status === 'invited' && (
        <button type="button" onClick={() => onResend(person)} disabled={busy} className={smallButton}>Send invite again{who}</button>
      )}
      {person.status !== 'deactivated' && !isSelf && (
        <button type="button" onClick={() => onDeactivate(person)} className={smallDangerButton}>Deactivate{who}</button>
      )}
      {person.status === 'deactivated' && (
        <button type="button" onClick={() => onReactivate(person)} disabled={busy} className={smallButton}>Reactivate{who}</button>
      )}
      {isSelf && <span className="text-xs text-ink-soft">You cannot change your own role or deactivate yourself.</span>}
    </div>
  );
}

export default function People() {
  const { user } = useAuth();
  const isAdmin = user.role === 'admin';
  const [people, setPeople] = useState(null);
  const [error, setError] = useState('');
  const [denied, setDenied] = useState(false);
  const [dialog, setDialog] = useState(null); // { kind: 'invite' | 'edit' | 'deactivate', person? }
  const [notice, setNotice] = useState('');
  const [actionError, setActionError] = useState('');
  const [busyId, setBusyId] = useState(null);
  const heading = useRef(null);

  const load = useCallback(async () => {
    setError('');
    try {
      setPeople((await api('/users')).users);
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) setDenied(true);
      else setError(err.message);
    }
  }, []);
  useEffect(() => { if (isAdmin) load(); }, [isAdmin, load]);

  if (!isAdmin || denied) return <NoAccess />;

  const replace = (updated) => setPeople((list) => list.map((p) => (p.id === updated.id ? updated : p)));
  const refocus = () => requestAnimationFrame(() => { if (document.activeElement === document.body) heading.current?.focus(); });

  async function run(person, path, success) {
    setBusyId(person.id);
    setNotice('');
    setActionError('');
    try {
      const { user: updated } = await api(`/users/${person.id}/${path}`, { method: 'POST' });
      replace(updated);
      setNotice(typeof success === 'function' ? success(updated) : success);
    } catch (err) {
      setActionError(err.message);
    } finally {
      setBusyId(null);
      refocus();
    }
  }

  const handlers = {
    onEdit: (person) => { setNotice(''); setActionError(''); setDialog({ kind: 'edit', person }); },
    onDeactivate: (person) => { setNotice(''); setActionError(''); setDialog({ kind: 'deactivate', person }); },
    onResend: (person) => run(person, 'resend', `Invitation sent to ${person.email}`),
    onReactivate: (person) => run(person, 'reactivate', (updated) => (
      updated.status === 'invited'
        ? `${nameOf(updated)} is reactivated. They have not set a password yet, so a new invitation was sent to ${updated.email}.`
        : `${nameOf(updated)} is active again.`
    )),
  };

  let body;
  if (error && !people) body = <ErrorState message={error} onRetry={() => { setPeople(null); load(); }} />;
  else if (!people) body = <Loading label="Loading people…" />;
  else if (people.length === 0) body = <EmptyState title="No people match" text="Invite someone to get started." />;
  else {
    const common = { busyId, ...handlers };
    body = (
      <>
        <div className="hidden overflow-hidden rounded-md border border-line bg-surface md:block">
          <table className="w-full text-left">
            <thead className="bg-surface-low text-xs uppercase tracking-wider text-ink-soft">
              <tr>
                <th scope="col" className="px-4 py-3 font-bold">Name and email</th>
                <th scope="col" className="px-4 py-3 font-bold">Role</th>
                <th scope="col" className="px-4 py-3 font-bold">Teams</th>
                <th scope="col" className="px-4 py-3 font-bold">Status</th>
                <th scope="col" className="px-4 py-3 font-bold">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {people.map((p) => (
                <tr key={p.id} className="align-top">
                  <td className="px-4 py-3">
                    <div className="break-words font-semibold">{p.name || 'Not signed in yet'}</div>
                    <div className="break-all text-ink-soft">{p.email}</div>
                  </td>
                  <td className="px-4 py-3">{ROLE_WORDS[p.role]}</td>
                  <td className="px-4 py-3"><TeamList person={p} /></td>
                  <td className="px-4 py-3"><StatusBadge status={p.status} /><InviteLine person={p} /></td>
                  <td className="px-4 py-3"><Actions person={p} isSelf={p.id === user.id} {...common} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <ul className="space-y-3 md:hidden">
          {people.map((p) => (
            <li key={p.id} className="rounded-md border border-line bg-surface p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="break-words font-semibold">{p.name || 'Not signed in yet'}</div>
                  <div className="break-all text-ink-soft">{p.email}</div>
                </div>
                <StatusBadge status={p.status} />
              </div>
              <InviteLine person={p} />
              <dl className="mt-3 space-y-2">
                <div className="flex gap-2"><dt className="w-14 shrink-0 text-ink-soft">Role</dt><dd>{ROLE_WORDS[p.role]}</dd></div>
                <div className="flex gap-2"><dt className="w-14 shrink-0 text-ink-soft">Teams</dt><dd><TeamList person={p} /></dd></div>
              </dl>
              <div className="mt-3 border-t border-line pt-3"><Actions person={p} isSelf={p.id === user.id} {...common} /></div>
            </li>
          ))}
        </ul>
      </>
    );
  }

  return (
    <>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div className="max-w-2xl">
          <h1 ref={heading} tabIndex={-1} className="text-3xl font-bold tracking-tight focus:outline-none">People</h1>
          <p className="mt-1 text-ink-soft">Invite people, set their role and teams, and manage their access.</p>
        </div>
        <button type="button" onClick={() => { setNotice(''); setActionError(''); setDialog({ kind: 'invite' }); }} className={primaryButton}>
          <Icon name="add" />Invite person
        </button>
      </div>
      <div aria-live="polite">
        {notice && <p className="mb-4 rounded-sm border border-success bg-success-soft px-3 py-2 font-semibold text-success">{notice}</p>}
      </div>
      {actionError && <p role="alert" className="mb-4 rounded-sm border border-danger bg-danger-soft px-3 py-2 text-danger">{actionError}</p>}
      {body}

      {dialog?.kind === 'invite' && (
        <InviteDialog
          onClose={() => setDialog(null)}
          onInvited={(email) => {
            setDialog(null);
            setNotice(
              import.meta.env.DEV
                ? `Invitation sent to ${email}. In development the message is saved to UPLOAD_DIR/dev-mail`
                : `Invitation sent to ${email}`,
            );
            load();
            refocus();
          }}
        />
      )}
      {dialog?.kind === 'edit' && (
        <EditDialog
          person={dialog.person}
          isSelf={dialog.person.id === user.id}
          onClose={() => setDialog(null)}
          onSaved={(updated) => { replace(updated); setNotice(`Changes to ${nameOf(updated)} saved.`); setDialog(null); }}
        />
      )}
      {dialog?.kind === 'deactivate' && (
        <DeactivateDialog
          person={dialog.person}
          onClose={() => setDialog(null)}
          onDone={(updated) => { replace(updated); setNotice(`${nameOf(updated)} is deactivated.`); setDialog(null); refocus(); }}
        />
      )}
    </>
  );
}
