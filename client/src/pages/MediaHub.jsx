import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, ApiError } from '../api.js';
import { useAuth } from '../auth.jsx';
import CourseDialog from '../components/CourseDialog.jsx';
import Icon from '../components/Icon.jsx';
import Notice from '../components/Notice.jsx';
import { EmptyState, ErrorState, Loading, NoAccess } from '../components/States.jsx';
import StatusWord from '../components/StatusWord.jsx';
import { primaryButton, smallButton } from '../components/ui.js';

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
  const loadSeq = useRef(0);
  const heading = useRef(null);

  const load = useCallback(async () => {
    const mine = ++loadSeq.current;
    setError('');
    try {
      // /teams only supplies the colour swatches (and the admin's team list): if it fails the page still renders.
      const [{ courses }, usage, teamsAnswer] = await Promise.all([
        api('/courses'), api('/videos/usage'), api('/teams').catch(() => null),
      ]);
      if (mine === loadSeq.current) setData({ courses, usage, teams: teamsAnswer?.teams ?? null });
    } catch (err) {
      if (mine !== loadSeq.current) return;
      if (err instanceof ApiError && err.status === 403) setDenied(true);
      else setError(err.message);
    }
  }, []);
  useEffect(() => {
    if (allowed) load();
    return () => { loadSeq.current += 1; };
  }, [allowed, load]);

  if (!allowed || denied) return <NoAccess />;

  function retry() {
    setData(null);
    load();
  }

  // A lead's teams come from the sign-in data; an admin's from /teams (or, if that failed, the teams of the listed courses).
  const knownTeams = data?.teams ?? [...new Map((data?.courses ?? []).map((c) => [c.teamId, { id: c.teamId, name: c.teamName }])).values()];
  const creatable = !data ? [] : user.role === 'admin' ? knownTeams : myTeams.filter((t) => t.isLead);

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
        {groupByTeam(data.courses, data.teams ?? []).map((group) => (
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
      {usage && (
        <div className="mb-6 space-y-3">
          <p className="flex items-center gap-2 font-semibold">
            <Icon name="video_library" className="text-primary" />
            Videos stored: {usage.limit ? `${usage.stored} of ${usage.limit}` : usage.stored}
          </p>
          {!usage.available && <Notice>Video is not set up on this server. You can still add courses, lessons and documents.</Notice>}
          {full && <Notice>Video storage is full. Delete an unused draft or archived version to free space.</Notice>}
        </div>
      )}
      {body}
      {dialog && (
        <CourseDialog
          teams={creatable}
          isAdmin={user.role === 'admin'}
          onClose={() => setDialog(false)}
          onSaved={(course) => { setDialog(false); navigate(`/manage/courses/${course.id}`); }}
        />
      )}
    </>
  );
}
