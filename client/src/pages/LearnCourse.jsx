import { useRef } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api.js';
import DueDate from '../components/DueDate.jsx';
import Icon from '../components/Icon.jsx';
import ProgressBar from '../components/ProgressBar.jsx';
import RefreshProblem from '../components/RefreshProblem.jsx';
import { ErrorState, Loading, NoAccess } from '../components/States.jsx';
import StatusWord from '../components/StatusWord.jsx';
import { SopList } from '../components/lesson/MaterialLists.jsx';
import { card } from '../components/ui.js';
import { useLearnPage } from '../useLearnPage.js';

const fileHref = (id) => `/api/learn/materials/${id}/download`;

/** A course as a learner takes it: its published lessons and the course SOPs (FR-LRN-01). */
export default function LearnCourse() {
  const { courseId } = useParams();
  const [state, reload, refresh] = useLearnPage(`/learn/courses/${encodeURIComponent(courseId)}`);
  const heading = useRef(null);

  // The mark is saved when the POST answers; the figures follow in the background (FR-PRG-02, FR-PRG-03).
  const onRead = async (material) => {
    await api(`/progress/materials/${material.id}/read`, { method: 'POST' });
    refresh();
  };

  if (state.phase === 'loading') return <Loading label="Loading course…" />;
  if (state.phase === 'denied') return <NoAccess />;
  if (state.phase === 'error') return <ErrorState message={state.message} onRetry={reload} />;
  // A course that opens always has a published lesson (otherwise the server answers 404).
  const { course, lessons, sops = [] } = state.data;
  return (
    <div className="space-y-6">
      <nav aria-label="Breadcrumb" className="flex items-center gap-1 text-sm text-ink-soft">
        <Link to="/courses" className="font-semibold text-primary underline-offset-2 hover:underline">Courses</Link>
        <Icon name="chevron_right" className="!text-base" />
        <span aria-current="page" className="min-w-0 truncate">{course.title}</span>
      </nav>
      <header>
        <h1 ref={heading} tabIndex={-1} className="break-words text-3xl font-bold tracking-tight focus:outline-none">{course.title}</h1>
        {course.dueDate && <div className="mt-2"><DueDate dueDate={course.dueDate} overdue={course.overdue} /></div>}
        <p className="mt-1 break-words text-ink-soft">Team: <span className="font-semibold text-ink">{course.teamName}</span></p>
        {course.description && <p className="mt-2 max-w-2xl break-words text-ink-soft">{course.description}</p>}
        <div className="mt-3 max-w-2xl"><ProgressBar progress={course.progress} /></div>
      </header>
      {state.refreshError && (
        <RefreshProblem message={state.refreshError} onRetry={async () => { if (await refresh()) heading.current?.focus(); }} />
      )}
      <section aria-labelledby="course-lessons" className={card}>
        <h2 id="course-lessons" className="mb-3 text-lg font-bold">Lessons</h2>
        <ol className="space-y-2">
          {lessons.map((lesson, i) => (
            <li key={lesson.id}>
              <Link to={`/lessons/${lesson.id}`} className="flex flex-wrap items-center gap-3 rounded-sm border border-line bg-surface-low p-3 hover:bg-surface-high">
                <span className="font-bold text-ink-soft">{i + 1}.</span>
                <span className="min-w-0 flex-1 break-words font-semibold">{lesson.title}</span>
                <span className="text-xs text-ink-soft">{lesson.isRequired ? 'Required' : 'Optional'}</span>
                <StatusWord status={lesson.status} />
              </Link>
            </li>
          ))}
        </ol>
      </section>
      <SopList sops={sops} href={fileHref} onRead={onRead} emptyText="This course has no course SOPs." />
    </div>
  );
}
