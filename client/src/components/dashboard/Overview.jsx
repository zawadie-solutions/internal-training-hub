import { useRef } from 'react';
import { Link } from 'react-router-dom';
import { useLearnPage } from '../../useLearnPage.js';
import { dayText } from '../DueDate.jsx';
import { ErrorState, Loading, NoAccess } from '../States.jsx';
import { card, secondaryButton } from '../ui.js';

// A lead's totals reach further than the team list (N1), so each part says what it counts and the two need not add up.
const WORDS = {
  admin: { heading: 'Everyone’s progress', totals: 'Everyone, on every course.', teams: 'Courses of every team.' },
  team_lead: { heading: 'Your team’s progress', totals: 'Your teams’ courses, and your members on any course.', teams: 'Courses of the teams you lead.' },
};

function Figures({ totals, teams, overdue, words }) {
  if (!totals.enrolments) return <p className={`${card} text-ink-soft`}>No training to report yet.</p>;
  const figures = [
    [totals.people, `${totals.people === 1 ? 'person' : 'people'} with training`],
    [`${totals.percent}%`, 'of courses completed'],
    [totals.overdue, 'overdue'],
  ];
  return (
    <div className="space-y-4">
      <div>
        <p className="mb-2 text-ink-soft">{words.totals}</p>
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {figures.map(([value, label]) => (
            <li key={label} className={card}><span className="text-2xl font-bold">{value}</span> <span className="text-ink-soft">{label}</span></li>
          ))}
        </ul>
      </div>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className={`${card} min-w-0`}>
          <h3 className="text-lg font-bold">Completion by team</h3>
          <p className="text-ink-soft">{words.teams}</p>
          {teams.length === 0 ? <p className="mt-3">No training on these courses yet.</p> : (
            <ul className="mt-3 space-y-4">
              {teams.map((team) => (
                <li key={team.id}>
                  <p className="break-words font-bold">{team.name}</p>
                  <p>{team.percent}% of courses completed, {team.overdue} overdue</p>
                  {/* It only illustrates the percentage above. */}
                  <progress aria-hidden="true" value={team.percent} max="100" className="mt-1 block h-2 w-full" />
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className={`${card} min-w-0`}>
          <h3 className="text-lg font-bold">Most overdue</h3>
          <p className="text-ink-soft">{words.totals}</p>
          {overdue.length === 0 ? <p className="mt-3">Nothing is overdue.</p> : (
            <ul className="mt-3 divide-y divide-line">
              {overdue.map((row) => (
                <li key={`${row.userId}:${row.courseId}`} className="break-words py-2">{row.name}: {row.courseTitle}, was due {dayText(row.dueDate)}</li>
              ))}
            </ul>
          )}
        </div>
      </div>
      <Link to="/progress" className={secondaryButton}>Open Analytics</Link>
    </div>
  );
}

/** For admins and team leads only (N3). It loads and fails on its own, leaving the person's own training usable. */
export default function Overview({ role }) {
  const [state, reload] = useLearnPage('/progress/overview');
  const heading = useRef(null);
  const words = WORDS[role];
  // The button goes away while loading, so focus moves to the heading first.
  const retry = () => { heading.current.focus(); reload(); };
  // 403: the role changed since this page was opened. Trying again could not help.
  let problem = null;
  if (state.status === 403) problem = <NoAccess />;
  else if (state.phase === 'error' || state.phase === 'denied') problem = <ErrorState message={state.message} onRetry={retry} />;
  return (
    <section aria-labelledby="overview-heading">
      <h2 id="overview-heading" ref={heading} tabIndex={-1} className="mb-3 text-2xl font-bold tracking-tight focus:outline-none">{words.heading}</h2>
      {state.phase === 'loading' && <Loading label="Loading figures…" />}
      {problem}
      {state.phase === 'ok' && <Figures {...state.data} words={words} />}
    </section>
  );
}
