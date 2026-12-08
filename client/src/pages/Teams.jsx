import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import Dialog from '../components/Dialog.jsx';
import Icon from '../components/Icon.jsx';
import { EmptyState, ErrorState, Loading } from '../components/States.jsx';
import { inputClass, labelClass, primaryButton, secondaryButton, smallButton } from '../components/ui.js';
import { ROLE_WORDS } from '../roles.js';

const DEFAULT_COLOUR = '#e51a5a';

function TeamFormDialog({ team, onClose, onSaved }) {
  const [name, setName] = useState(team?.name ?? '');
  const [description, setDescription] = useState(team?.description ?? '');
  const [useColour, setUseColour] = useState(team ? Boolean(team.colour) : true);
  const [colour, setColour] = useState(team?.colour ?? DEFAULT_COLOUR);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function onSubmit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const body = { name, description, colour: useColour ? colour : null };
      await (team ? api(`/teams/${team.id}`, { method: 'PATCH', body }) : api('/teams', { method: 'POST', body }));
      onSaved();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <Dialog title={team ? 'Edit team' : 'New team'} onClose={onClose}>
      <form onSubmit={onSubmit} className="space-y-4">
        {error && <p role="alert" className="rounded-sm border border-danger bg-danger-soft px-3 py-2 text-danger">{error}</p>}
        <div>
          <label htmlFor="team-name" className={labelClass}>Name</label>
          <input id="team-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required className={inputClass} />
        </div>
        <div>
          <label htmlFor="team-description" className={labelClass}>Description</label>
          <textarea id="team-description" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} rows={3} className={inputClass} />
        </div>
        <fieldset>
          <legend className={labelClass}>Colour</legend>
          <div className="flex flex-wrap items-center gap-4">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={useColour} onChange={(e) => setUseColour(e.target.checked)} className="size-4" />
              Show a colour next to the name
            </label>
            <input
              type="color"
              aria-label="Team colour"
              value={colour}
              disabled={!useColour}
              onChange={(e) => setColour(e.target.value)}
              className="h-9 w-14 rounded-sm border border-line bg-surface disabled:opacity-50"
            />
          </div>
        </fieldset>
        <div className="flex justify-end gap-3 pt-2">
          <button type="button" onClick={onClose} className={secondaryButton}>Cancel</button>
          <button type="submit" disabled={busy} className={primaryButton}>{busy ? 'Saving…' : 'Save team'}</button>
        </div>
      </form>
    </Dialog>
  );
}

function MembersDialog({ team, onClose, onSaved }) {
  const [people, setPeople] = useState(null);
  const [selection, setSelection] = useState({});
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoadError('');
    try {
      const { users } = await api('/users');
      const list = users.filter((u) => u.status !== 'deactivated');
      const current = {};
      for (const u of list) {
        const mine = u.teams.find((t) => t.id === team.id);
        if (mine) current[u.id] = { isLead: mine.isLead };
      }
      setSelection(current);
      setPeople(list);
    } catch (err) {
      setLoadError(err.message);
    }
  }, [team.id]);
  useEffect(() => { load(); }, [load]);

  function toggleMember(id, checked) {
    setSelection((s) => {
      const next = { ...s };
      if (checked) next[id] = { isLead: false };
      else delete next[id];
      return next;
    });
  }
  function toggleLead(id, checked) {
    setSelection((s) => ({ ...s, [id]: { isLead: checked } }));
  }

  async function onSubmit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const members = Object.entries(selection).map(([id, v]) => ({ userId: Number(id), isLead: v.isLead }));
      await api(`/teams/${team.id}/members`, { method: 'PUT', body: { members } });
      onSaved();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <Dialog title={`Manage members: ${team.name}`} onClose={onClose}>
      {loadError ? (
        <ErrorState message={loadError} onRetry={load} />
      ) : !people ? (
        <Loading label="Loading people…" />
      ) : (
        <form onSubmit={onSubmit} className="space-y-4">
          {error && <p role="alert" className="rounded-sm border border-danger bg-danger-soft px-3 py-2 text-danger">{error}</p>}
          {people.length === 0 ? (
            <p className="text-ink-soft">There are no people to add yet.</p>
          ) : (
            <ul className="divide-y divide-line rounded-sm border border-line">
              {people.map((p) => {
                const chosen = selection[p.id];
                const label = p.name || p.email;
                return (
                  <li key={p.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-3 py-2">
                    <label className="flex min-w-0 items-center gap-2">
                      <input type="checkbox" checked={Boolean(chosen)} onChange={(e) => toggleMember(p.id, e.target.checked)} className="size-4" />
                      <span className="min-w-0">
                        <span className="block truncate font-semibold">{label}</span>
                        <span className="block text-xs text-ink-soft">
                          {ROLE_WORDS[p.role]}{p.status === 'invited' ? ', invited' : ''}
                        </span>
                      </span>
                    </label>
                    <label className={`flex items-center gap-2 ${p.role === 'team_lead' && chosen ? '' : 'text-ink-soft'}`}>
                      <input
                        type="checkbox"
                        checked={Boolean(chosen?.isLead)}
                        disabled={p.role !== 'team_lead' || !chosen}
                        onChange={(e) => toggleLead(p.id, e.target.checked)}
                        className="size-4"
                      />
                      Team lead
                      <span className="sr-only"> for {label}</span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
          <p className="text-xs text-ink-soft">Only people whose role is Team lead can lead a team. Change a role on the People screen.</p>
          <div className="flex justify-end gap-3 pt-2">
            <button type="button" onClick={onClose} className={secondaryButton}>Cancel</button>
            <button type="submit" disabled={busy} className={primaryButton}>{busy ? 'Saving…' : 'Save members'}</button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

/** The whole team's figure for those who manage it, their own for other members (FR-TEAM-01). */
function TeamProgress({ progress }) {
  const { kind, completed, percent } = progress;
  const words = kind === 'team'
    ? `Team progress: ${percent}% (${completed} of ${progress.enrolments} ${progress.enrolments === 1 ? 'course' : 'courses'} finished across the team)`
    : `Your progress: ${completed} of ${progress.total} required ${progress.total === 1 ? 'lesson' : 'lessons'} (${percent}%)`;
  return (
    <div className="mt-4">
      <p className="text-sm font-semibold">{words}</p>
      {/* It only illustrates the figures above. */}
      <progress aria-hidden="true" value={percent} max="100" className="mt-1 block h-2 w-full" />
    </div>
  );
}

function TeamCard({ team, progress, isAdmin, onEdit, onMembers }) {
  const names = team.leads.map((l) => l.name).filter(Boolean);
  const invited = team.invitedLeads ?? 0;
  const leads = [...names];
  if (invited === 1) leads.push('Lead invited');
  else if (invited > 1) leads.push(`${invited} leads invited`);
  const needsLead = isAdmin && team.leads.length === 0 && invited === 0; // L11: only an admin can appoint one
  return (
    <li className={`flex flex-col rounded-md border border-line p-5 ${team.locked ? 'bg-surface-low' : 'bg-surface'}`}>
      <div className="flex items-start justify-between gap-3">
        <h2 className="flex min-w-0 items-center gap-2 text-xl font-bold">
          {team.colour && <span aria-hidden="true" className="size-3 shrink-0 rounded-full border border-line" style={{ backgroundColor: team.colour }} />}
          <span className="min-w-0 break-words">{team.name}</span>
        </h2>
        <span className="flex shrink-0 items-center gap-1 text-xs text-ink-soft">
          <Icon name="group" className="!text-base" />
          {team.memberCount} {team.memberCount === 1 ? 'member' : 'members'}
        </span>
      </div>
      {team.description && <p className="mt-2 break-words text-ink-soft">{team.description}</p>}
      {needsLead ? (
        <p className="mt-4 flex items-start gap-2 rounded-sm border border-amber-200 bg-amber-50 px-3 py-2 font-semibold text-amber-800">
          <Icon name="warning" className="!text-lg text-amber-600" />
          <span>No lead: appoint one under Manage members</span>
        </p>
      ) : (
        <p className="mt-4 rounded-sm bg-surface-low px-3 py-2">
          <span className="block text-xs text-ink-soft">{names.length + invited > 1 ? 'Team leads' : 'Team lead'}</span>
          <span className="break-words font-semibold">{leads.length ? leads.join(', ') : 'No lead yet'}</span>
        </p>
      )}
      {progress && <TeamProgress progress={progress} />}
      <p className="mt-4 flex items-start gap-2 text-sm">
        <Icon name={team.locked ? 'lock' : 'lock_open'} className="!text-lg text-ink-soft" />
        <span>
          <strong>{team.locked ? 'Locked' : 'Open'}</strong>
          {team.locked && <span className="block text-ink-soft">Training for this team is open to its members and to people assigned one of its courses</span>}
        </span>
      </p>
      {!team.locked && (
        <Link to={`/courses?team=${team.id}`} className={`${primaryButton} mt-4 self-start`}>
          Access Learning Portal<span className="sr-only">: {team.name}</span>
        </Link>
      )}
      {isAdmin && (
        <div className="mt-4 flex flex-wrap gap-2 border-t border-line pt-4">
          <button type="button" onClick={onEdit} className={smallButton}>
            <Icon name="edit" className="!text-base" />Edit<span className="sr-only"> {team.name}</span>
          </button>
          <button type="button" onClick={onMembers} className={smallButton}>
            <Icon name="group" className="!text-base" />Manage members<span className="sr-only"> of {team.name}</span>
          </button>
        </div>
      )}
    </li>
  );
}

export default function Teams() {
  const { user } = useAuth();
  const isAdmin = user.role === 'admin';
  const isLearner = user.role === 'learner'; // the server sends a learner their own teams only
  const [teams, setTeams] = useState(null);
  const [error, setError] = useState('');
  const [dialog, setDialog] = useState(null); // { kind: 'form' | 'members', team? }
  const heading = useRef(null);
  const [progress, setProgress] = useState({}); // by team id; the cards do without it
  const progressAsked = useRef(0);

  const loadProgress = useCallback(async () => {
    const mine = ++progressAsked.current;
    const found = await api('/progress/teams').then((data) => data.teams, () => ({}));
    if (mine === progressAsked.current) setProgress(found);
  }, []);

  const load = useCallback(async () => {
    setError('');
    try {
      setTeams((await api('/teams')).teams);
      loadProgress(); // not awaited: the cards show without it
    } catch (err) {
      setError(err.message);
    }
  }, [loadProgress]);
  useEffect(() => { load(); }, [load]);

  function retry() {
    heading.current.focus(); // the button goes away while loading
    setTeams(null);
    load();
  }

  async function saved() {
    setDialog(null);
    await load();
    // If the button that opened the dialog is gone (the first team replaced the empty state), keep focus on the page.
    requestAnimationFrame(() => { if (document.activeElement === document.body) heading.current?.focus(); });
  }

  const newButton = isAdmin && (
    <button type="button" onClick={() => setDialog({ kind: 'form' })} className={primaryButton}>
      <Icon name="add" />New team
    </button>
  );

  let body;
  if (error && !teams) body = <ErrorState message={error} onRetry={retry} />;
  else if (!teams) body = <Loading label="Loading teams…" />;
  else if (teams.length === 0) {
    body = (
      <EmptyState
        title={isLearner ? 'You are not on a team yet' : 'No teams yet'}
        text={isAdmin ? undefined : isLearner ? 'An administrator adds you to your team.' : 'An administrator creates teams.'}
        action={isAdmin ? newButton : undefined}
      />
    );
  } else {
    body = (
      <ul className="grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3">
        {teams.map((team) => (
          <TeamCard
            key={team.id}
            team={team}
            progress={progress[team.id]}
            isAdmin={isAdmin}
            onEdit={() => setDialog({ kind: 'form', team })}
            onMembers={() => setDialog({ kind: 'members', team })}
          />
        ))}
      </ul>
    );
  }

  return (
    <>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div className="max-w-2xl">
          <h1 ref={heading} tabIndex={-1} className="text-3xl font-bold tracking-tight focus:outline-none">Teams</h1>
          <p className="mt-1 text-ink-soft">{isLearner ? 'The teams you belong to.' : 'Departments, the people who lead them and whether training for each is open to you.'}</p>
        </div>
        {isAdmin && teams?.length > 0 && newButton}
      </div>
      {error && teams && (
        <p role="alert" className="mb-4 rounded-sm border border-danger bg-danger-soft px-3 py-2 text-danger">
          The list may be out of date: {error}
        </p>
      )}
      {body}
      {dialog?.kind === 'form' && <TeamFormDialog team={dialog.team} onClose={() => setDialog(null)} onSaved={saved} />}
      {dialog?.kind === 'members' && <MembersDialog team={dialog.team} onClose={() => setDialog(null)} onSaved={saved} />}
    </>
  );
}
