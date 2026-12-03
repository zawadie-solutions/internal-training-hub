import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, ApiError } from '../api.js';
import { useAuth } from '../auth.jsx';
import CourseDialog from '../components/CourseDialog.jsx';
import Icon from '../components/Icon.jsx';
import { EmptyState, ErrorState, Loading, NoAccess } from '../components/States.jsx';
import StatusWord from '../components/StatusWord.jsx';
import { primaryButton, smallButton } from '../components/ui.js';

export function Notice({ title, children }) {
  return (
    <div role="status" className="flex items-start gap-3 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-amber-800">
      <Icon name="warning" className="mt-0.5 shrink-0 text-amber-600" />
      <div className="min-w-0">
        {title && <p className="font-bold text-amber-900">{title}</p>}
        <p>{children}</p>
      </div>
    </div>
  );
}

function CourseCard({ course }) {
  return (
    <li className="flex flex-col rounded-md border border-line bg-surface p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h3 className="min-w-0 break-words text-lg font-bold">{course.title}</h3>
        {course.status === 'archived' && <StatusWord status="archived" />}
      </div>
      {course.description && <p className="mt-2 break-words text-ink-soft">{course.description}</p>}
      <div className="mt-4 flex flex-1 flex-wrap items-end justify-between gap-3">
        <span className="flex items-center gap-1 text-sm text-ink-soft">
          <Icon name="menu_book" className="!text-base" />
          {course.lessonCount} {course.lessonCount === 1 ? 'lesson' : 'lessons'}
        </span>
        <Link to={`/manage/courses/${course.id}`} className={smallButton}>
          Open<span className="sr-only"> {course.title}</span>
        </Link>
      </div>
    </li>
  );
}

function groupByTeam(courses, teams) {
  const groups = new Map();
  for (const course of courses) {
    if (!groups.has(course.teamId)) {
      const team = teams.find((t) => t.id === course.teamId);
      groups.set(course.teamId, { id: course.teamId, name: course.teamName, colour: team?.colour ?? null, courses: [] });
    }
    groups.get(course.teamId).courses.push(course);
  }
  return [...groups.values()];
}

export default function MediaHub() {
  const { user, teams: myTeams } = useAuth();
  const allowed = user.role === 'admin' || user.role === 'team_lead';
  const navigate = useNavigate();
  const [data, setData] = useState(null); // { courses, usage, teams }
  const [error, setError] = useState('');
  const [denied, setDenied] = useState(false);
  const [dialog, setDialog] = useState(false);
  const heading = useRef(null);

  const load = useCallback(async () => {
    setError('');
    try {
      const [{ courses }, usage, { teams }] = await Promise.all([api('/courses'), api('/videos/usage'), api('/teams')]);
      setData({ courses, usage, teams });
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) setDenied(true);
      else setError(err.message);
    }
  }, []);
  useEffect(() => { if (allowed) load(); }, [allowed, load]);

  if (!allowed || denied) return <NoAccess />;

  function retry() {
    setData(null);
    load();
  }

  const ledIds = new Set(myTeams.filter((t) => t.isLead).map((t) => t.id));
  const creatable = data ? (user.role === 'admin' ? data.teams : data.teams.filter((t) => ledIds.has(t.id))) : [];

  const newButton = (
    <button type="button" onClick={() => setDialog(true)} className={primaryButton}>
      <Icon name="add" />New course
    </button>
  );

  const usage = data?.usage;
  const full = usage && usage.limit && usage.stored >= usage.limit;

  let body;
  if (error && !data) body = <ErrorState message={error} onRetry={retry} />;
  else if (!data) body = <Loading label="Loading courses…" />;
  else if (data.courses.length === 0) {
    body = <EmptyState title="No courses yet" text="Courses belong to a team. Create one to start adding lessons." action={newButton} />;
  } else {
    body = (
      <div className="space-y-8">
        {groupByTeam(data.courses, data.teams).map((group) => (
          <section key={group.id} aria-labelledby={`team-${group.id}`}>
            <h2 id={`team-${group.id}`} className="mb-3 flex items-center gap-2 text-xl font-bold">
              {group.colour && <span aria-hidden="true" className="size-3 shrink-0 rounded-full border border-line" style={{ backgroundColor: group.colour }} />}
              <span className="min-w-0 break-words">{group.name}</span>
            </h2>
            <ul className="grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3">
              {group.courses.map((course) => <CourseCard key={course.id} course={course} />)}
            </ul>
          </section>
        ))}
      </div>
    );
  }

  return (
    <>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div className="max-w-2xl">
          <h1 ref={heading} tabIndex={-1} className="text-3xl font-bold tracking-tight focus:outline-none">Media Hub</h1>
          <p className="mt-1 text-ink-soft">Courses and lessons for your teams: add lessons, put them in order and open them to edit.</p>
        </div>
        {data?.courses.length > 0 && newButton}
      </div>
      {error && data && (
        <p role="alert" className="mb-4 rounded-sm border border-danger bg-danger-soft px-3 py-2 text-danger">
          The list may be out of date: {error}
        </p>
      )}
      {usage && (
        <div className="mb-6 space-y-3">
          <p className="flex items-center gap-2 font-semibold">
            <Icon name="video_library" className="text-primary" />
            Videos stored: {usage.limit ? `${usage.stored} of ${usage.limit}` : usage.stored}
          </p>
          {!usage.available && <Notice>Video is not set up on this server. You can still add courses, lessons and documents.</Notice>}
          {full && <Notice>Video storage is full. Delete an unused draft video before uploading another.</Notice>}
        </div>
      )}
      {body}
      {dialog && (
        <CourseDialog
          teams={creatable}
          onClose={() => setDialog(false)}
          onSaved={(course) => { setDialog(false); navigate(`/manage/courses/${course.id}`); }}
        />
      )}
    </>
  );
}
