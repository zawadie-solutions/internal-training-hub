import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../api.js';
import Icon from '../components/Icon.jsx';
import ProgressBar from '../components/ProgressBar.jsx';
import { EmptyState, ErrorState, Loading } from '../components/States.jsx';
import { card, primaryButton } from '../components/ui.js';

/** Every course this person can open (FR-LRN-01). `?team=<id>` narrows the list to one team. */
export default function Courses() {
  const [params] = useSearchParams();
  const team = Number(params.get('team')) || null;
  const [courses, setCourses] = useState(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setError('');
    try { setCourses((await api('/learn/courses')).courses); } catch (err) { setError(err.message); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const shown = courses && team ? courses.filter((c) => c.teamId === team) : courses;
  let body;
  if (error) body = <ErrorState message={error} onRetry={() => { setCourses(null); load(); }} />;
  else if (!shown) body = <Loading label="Loading courses…" />;
  else if (shown.length === 0) {
    body = <EmptyState title="No courses yet" text="Courses appear here when your team publishes training." action={team ? <Link to="/courses" className="font-semibold text-primary underline">Show all courses</Link> : undefined} />;
  } else {
    body = (
      <ul className="grid grid-cols-1 gap-6 md:grid-cols-2">
        {shown.map((c) => (
          <li key={c.id} className={`${card} flex min-w-0 flex-col`}>
            <p className="break-words text-xs font-bold uppercase tracking-wider text-ink-soft">{c.teamName}</p>
            <h2 className="mt-1 break-words text-xl font-bold">{c.title}</h2>
            {c.description && <p className="mt-2 break-words text-ink-soft">{c.description}</p>}
            <p className="mt-3 text-sm text-ink-soft">{c.lessonCount} {c.lessonCount === 1 ? 'lesson' : 'lessons'}</p>
            <div className="mt-2"><ProgressBar progress={c.progress} /></div>
            <Link to={`/courses/${c.id}`} className={`${primaryButton} mt-4 self-start`}>
              <Icon name="play_arrow" />Open course<span className="sr-only">: {c.title}</span>
            </Link>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <>
      <h1 className="text-3xl font-bold tracking-tight">Courses</h1>
      <p className="mb-6 mt-1 text-ink-soft">
        {team ? <>Showing one team. <Link to="/courses" className="font-semibold text-primary underline">Show all courses</Link></> : 'Training published for your teams.'}
      </p>
      {body}
    </>
  );
}
