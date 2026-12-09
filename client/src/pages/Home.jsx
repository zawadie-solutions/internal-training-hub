import { useRef } from 'react';
import { useAuth } from '../auth.jsx';
import Overview from '../components/dashboard/Overview.jsx';
import ResumeCard from '../components/dashboard/ResumeCard.jsx';
import TrainingList from '../components/dashboard/TrainingList.jsx';
import Icon from '../components/Icon.jsx';
import { ErrorState, Loading } from '../components/States.jsx';
import { firstName } from '../roles.js';
import { useLearnPage } from '../useLearnPage.js';

function Counts({ counts }) {
  const items = [
    ['assignment', counts.courses, counts.courses === 1 ? 'course' : 'courses'],
    ['check_circle', counts.completed, 'completed'],
    ['schedule', counts.dueSoon, 'due this week'],
  ];
  return (
    <ul className="flex flex-wrap gap-2">
      {items.map(([icon, value, words]) => (
        <li key={icon} className="flex items-center gap-2 rounded-sm border border-line bg-surface px-3 py-2">
          <Icon name={icon} className="text-primary" />
          <span><span className="text-lg font-bold">{value}</span> {words}</span>
        </li>
      ))}
    </ul>
  );
}

/** The dashboard (FR-PRG-04): the person's own training, then the figures for those who lead or administer (N2, N3). */
export default function Home() {
  const { user } = useAuth();
  const [mine, reload] = useLearnPage('/progress/me');
  const data = mine.phase === 'ok' ? mine.data : null;
  const heading = useRef(null);
  // The button goes away while loading, so focus moves to the heading first.
  const retry = () => { heading.current.focus(); reload(); };
  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 ref={heading} tabIndex={-1} className="min-w-0 break-words text-3xl font-bold tracking-tight focus:outline-none">Welcome back, {firstName(user)}</h1>
        {data && <Counts counts={data.counts} />}
      </div>
      {mine.phase === 'loading' && <Loading label="Loading your training…" />}
      {(mine.phase === 'error' || mine.phase === 'denied') && <ErrorState message={mine.message} onRetry={retry} />}
      {data?.resume && <ResumeCard resume={data.resume} course={data.courses.find((c) => c.id === data.resume.courseId)} />}
      {data && <TrainingList courses={data.courses} />}
      {(user.role === 'admin' || user.role === 'team_lead') && <Overview role={user.role} />}
    </div>
  );
}
