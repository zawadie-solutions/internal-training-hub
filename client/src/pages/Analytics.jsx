import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, ApiError } from '../api.js';
import { useAuth } from '../auth.jsx';
import Filters from '../components/analytics/Filters.jsx';
import { readFilters, toQuery } from '../components/analytics/filters.js';
import PeopleList from '../components/analytics/PeopleList.jsx';
import SummaryList from '../components/analytics/SummaryList.jsx';
import { countOf } from '../components/assignments/shared.jsx';
import Icon from '../components/Icon.jsx';
import { EmptyState, ErrorState, Loading, NoAccess } from '../components/States.jsx';
import Tabs from '../components/Tabs.jsx';
import { secondaryButton, smallButton } from '../components/ui.js';

const TABS = [
  { id: 'people', label: 'People', words: ['person', 'people'] },
  { id: 'courses', label: 'Courses', words: ['course'] },
  { id: 'teams', label: 'Teams', words: ['team'] },
];

/**
 * The report for the filters now in the address. The last answer stays until the next one arrives, and only the latest
 * request is ever listened to. `content` is the part of the page an answer redraws.
 */
function useReport(query, allowed, content) {
  const [state, setState] = useState({ data: null, query: null, error: '', denied: false });
  const sequence = useRef(0);
  const focusWasInContent = useRef(false);

  const load = useCallback(async () => {
    const mine = ++sequence.current;
    const answer = (next) => {
      if (mine !== sequence.current) return;
      focusWasInContent.current = Boolean(content.current?.contains(document.activeElement));
      setState(next);
    };
    // What went wrong last time says nothing about this request.
    setState((old) => (old.error ? { ...old, error: '' } : old));
    try {
      const data = await api(`/progress/report${query}`);
      answer({ data, query, error: '', denied: false });
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) answer((old) => ({ ...old, denied: true }));
      else answer((old) => ({ ...old, error: err.message }));
    }
  }, [query, content]);
  useEffect(() => {
    if (allowed) load();
    return () => { sequence.current += 1; };
  }, [allowed, load]);

  return { ...state, load, focusWasInContent };
}

/** Progress by person, course and team (FR-PRG-04): admins see everyone, team leads their own scope (N1, N3, N8). */
export default function Analytics() {
  const { user } = useAuth();
  const allowed = user.role === 'admin' || user.role === 'team_lead';
  const isAdmin = user.role === 'admin';
  const [params, setParams] = useSearchParams();
  const filters = readFilters(params);
  const view = TABS.some((t) => t.id === params.get('view')) ? params.get('view') : 'people';
  const tab = TABS.find((t) => t.id === view);
  const query = toQuery(filters);
  const heading = useRef(null);
  const content = useRef(null);
  const report = useReport(query, allowed, content);
  const { data, error, denied, focusWasInContent } = report;

  // An answer can take away what had focus (a person who no longer matches, or the filters and all when access is gone).
  useEffect(() => {
    if (focusWasInContent.current && document.activeElement === document.body) heading.current?.focus();
    focusWasInContent.current = false;
  }, [data, denied, focusWasInContent]);

  // Built from the address as it is at that moment, because the search box calls this after a pause.
  const change = useCallback((changes) => {
    const now = new URLSearchParams(window.location.search);
    setParams(toQuery({ ...readFilters(now), view: now.get('view') ?? '' }, changes), { replace: true });
  }, [setParams]);
  const search = useCallback((q) => change({ q }), [change]);
  // Counts the uses of "Clear filters", so that the search box starts again, dropping what it was still waiting to send.
  const [clears, setClears] = useState(0);
  // The buttons below go away once used, so focus moves to the heading first.
  const clear = () => { heading.current.focus(); setClears((n) => n + 1); change({ teamId: '', courseId: '', status: '', q: '' }); };
  const retry = () => { heading.current.focus(); report.load(); };

  if (!allowed) return <NoAccess />;

  const waiting = report.query !== query && !error;
  const count = data ? data[view].length : 0;

  let body;
  if (denied) body = <NoAccess />;
  else if (!data) body = error ? <ErrorState message={error} onRetry={retry} /> : <Loading label="Loading the report…" />;
  else {
    const empty = report.query
      ? <EmptyState title="Nothing matches these filters" action={<button type="button" onClick={clear} className={secondaryButton}>Clear filters</button>} />
      : <EmptyState title="No training to report yet" text="Figures appear once people have published courses to take." />;
    body = (
      <>
        <Filters filters={filters} options={data.options} onChange={change} onSearch={search} onClear={clear} searchKey={clears} />
        {error && (
          <div role="alert" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-md border border-amber-200 bg-amber-50 p-4 text-amber-800">
            <p className="min-w-0 break-words">The report could not be updated, so what is shown may not match the filters. {error}</p>
            <button type="button" onClick={retry} className={smallButton}>Update report</button>
          </div>
        )}
        <Tabs tabs={TABS} label="Report views" tab={view} onTab={(next) => change({ view: next === 'people' ? '' : next })} />
        {(filters.teamId || filters.courseId || filters.status) && <p className="mb-2 text-ink-soft">Figures count only the courses that match the filters.</p>}
        {!isAdmin && view === 'teams' && <p className="mb-2 text-ink-soft">For teams you do not lead, the figures count only the members of the teams you lead.</p>}
        <p role="status" className="mb-3 font-semibold">{waiting ? 'Updating…' : countOf(count, ...tab.words)}</p>
        <div aria-busy={waiting}>
          {TABS.map((t) => (
            <div key={t.id} role="tabpanel" id={`panel-${t.id}`} aria-labelledby={`tab-${t.id}`} hidden={view !== t.id}>
              {data[t.id].length === 0 ? view === t.id && empty : t.id === 'people' ? <PeopleList people={data.people} /> : <SummaryList items={data[t.id]} />}
            </div>
          ))}
        </div>
      </>
    );
  }

  return (
    <>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0 max-w-2xl">
          <h1 ref={heading} tabIndex={-1} className="text-3xl font-bold tracking-tight focus:outline-none">Analytics</h1>
          <p className="mt-1 text-ink-soft">{isAdmin ? 'Everyone’s progress, on every course.' : 'Progress on your teams’ courses, and of your members on any course.'}</p>
        </div>
        {isAdmin && !denied && (
          <a href={`/api/progress/report.csv${query}`} download className={secondaryButton}>
            <Icon name="download" />Export CSV
          </a>
        )}
      </div>
      <div ref={content}>{body}</div>
    </>
  );
}
