import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../api.js';
import { useAuth } from '../auth.jsx';
import BundlesTab from '../components/assignments/BundlesTab.jsx';
import PeopleTab from '../components/assignments/PeopleTab.jsx';
import { ErrorState, Loading, NoAccess } from '../components/States.jsx';
import { smallButton } from '../components/ui.js';

const TABS = [{ id: 'people', label: 'People' }, { id: 'bundles', label: 'Bundles' }];

function Tabs({ tab, onTab }) {
  function onKey(event) {
    const at = TABS.findIndex((t) => t.id === tab);
    const target = { ArrowRight: (at + 1) % TABS.length, ArrowLeft: (at - 1 + TABS.length) % TABS.length, Home: 0, End: TABS.length - 1 }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    const next = TABS[target].id;
    onTab(next);
    document.getElementById(`tab-${next}`)?.focus();
  }
  return (
    <div role="tablist" aria-label="Assignment sections" className="mb-5 flex gap-1 border-b border-line">
      {TABS.map((t) => (
        <button
          key={t.id}
          id={`tab-${t.id}`}
          type="button"
          role="tab"
          aria-selected={tab === t.id}
          aria-controls={`panel-${t.id}`}
          tabIndex={tab === t.id ? 0 : -1}
          onClick={() => onTab(t.id)}
          onKeyDown={onKey}
          className={`-mb-px rounded-t-sm border-b-2 px-4 py-2 font-semibold ${tab === t.id ? 'border-primary text-primary' : 'border-transparent text-ink-soft hover:text-ink'}`}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

/** Giving training to people and keeping bundles (FR-ASN-01, FR-ASN-02), for admins and team leads. */
export default function Assignments() {
  const { user } = useAuth();
  const allowed = user.role === 'admin' || user.role === 'team_lead';
  const [data, setData] = useState(null); // { people, options }: stays on screen while it reloads
  const [error, setError] = useState('');
  const [denied, setDenied] = useState(false);
  const [tab, setTab] = useState('people');
  const [notice, setNotice] = useState('');
  const sequence = useRef(0);
  const heading = useRef(null);
  const focusAfterReload = useRef(null);
  const pending = useRef(null); // the latest load
  const outdated = useRef(true); // true until the latest load has succeeded
  const tabNow = useRef(tab);
  tabNow.current = tab;

  const load = useCallback(() => {
    const mine = ++sequence.current;
    outdated.current = true;
    pending.current = (async () => {
      try {
        const [{ people }, options] = await Promise.all([api('/assignments/people'), api('/assignments/options')]);
        if (mine !== sequence.current) return;
        outdated.current = false;
        setData({ people, options });
        setError('');
      } catch (err) {
        if (mine !== sequence.current) return;
        if (err instanceof ApiError && err.status === 403) setDenied(true);
        else setError(err.message);
      }
    })();
    return pending.current;
  }, []);
  useEffect(() => { if (allowed) load(); }, [allowed, load]);

  const focus = useCallback((id) => (document.getElementById(id) ?? heading.current)?.focus(), []);
  // The reload can take away the button that had focus (Remove, Delete): put it back where the change was made.
  useEffect(() => {
    const id = focusAfterReload.current;
    if (!id) return;
    focusAfterReload.current = null;
    if (document.activeElement === document.body) focus(id);
  }, [data, focus]);

  const changed = useCallback((message, focusId) => {
    setNotice(message);
    focusAfterReload.current = focusId;
    requestAnimationFrame(() => document.getElementById(focusId)?.focus()); // once the dialog has gone
    load();
  }, [focus, load]);
  const clearNotice = useCallback(() => setNotice(''), []);
  /**
   * Before a dialog opens: waits until what is on screen is current, trying once more if the last reload failed.
   * False when it still is not (the alert says so), or the person has moved to the other tab meanwhile.
   */
  const beforeOpen = useCallback(async () => {
    setNotice('');
    const from = tabNow.current;
    let waited = null;
    while (waited !== pending.current) { waited = pending.current; await waited; }
    if (outdated.current) { setError(''); await load(); }
    return !outdated.current && tabNow.current === from;
  }, [load]);

  if (!allowed || denied) return <NoAccess />;

  let body;
  if (!data) {
    body = error
      ? <ErrorState message={error} onRetry={() => { setError(''); load(); }} />
      : <Loading label="Loading assignments…" />;
  } else {
    const shared = { options: data.options, onOpen: beforeOpen, onChanged: changed, onStale: load };
    body = (
      <>
        <Tabs tab={tab} onTab={(next) => { clearNotice(); setTab(next); }} />
        <div role="tabpanel" id="panel-people" aria-labelledby="tab-people" hidden={tab !== 'people'}>
          <PeopleTab people={data.people} {...shared} />
        </div>
        <div role="tabpanel" id="panel-bundles" aria-labelledby="tab-bundles" hidden={tab !== 'bundles'}>
          <BundlesTab isAdmin={user.role === 'admin'} {...shared} />
        </div>
      </>
    );
  }

  return (
    <>
      <div className="mb-5 max-w-2xl">
        <h1 ref={heading} tabIndex={-1} className="text-3xl font-bold tracking-tight focus:outline-none">Assignments</h1>
        <p className="mt-1 text-ink-soft">Give people courses and bundles, with a due date if there is one.</p>
      </div>
      <div aria-live="polite">
        {notice && <p className="mb-4 break-words rounded-sm border border-success bg-success-soft px-3 py-2 font-semibold text-success">{notice}</p>}
      </div>
      {data && error && (
        <div role="alert" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-md border border-amber-200 bg-amber-50 p-4 text-amber-800">
          <p className="min-w-0 break-words">This page could not be updated, so it may be out of date. {error}</p>
          <button type="button" onClick={load} className={smallButton}>Update page</button>
        </div>
      )}
      {body}
    </>
  );
}
