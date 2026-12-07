import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import Icon from '../components/Icon.jsx';
import { ErrorState, Loading, NoAccess } from '../components/States.jsx';
import LearnerTranscript from '../components/lesson/LearnerTranscript.jsx';
import { ScreenshotList, SopList } from '../components/lesson/MaterialLists.jsx';
import PlayerArea from '../components/lesson/PlayerArea.jsx';
import { card } from '../components/ui.js';
import { useLearnPage } from '../useLearnPage.js';
import { useWatchReporting } from '../useWatchReporting.js';

const fileHref = (id) => `/api/learn/materials/${id}/download`;
const crumbLink = 'min-w-0 break-words font-semibold text-primary underline-offset-2 hover:underline';

/**
 * The video, recording what is watched and starting where the person stopped (FR-PRG-01, FR-LRN-01).
 * Key it by lesson: the record belongs to one lesson.
 */
function WatchedVideo({ lesson }) {
  const { ready, threshold, resumeAt } = lesson.video;
  const [progress, setProgress] = useState({ percent: lesson.video.percent, completed: lesson.completed });
  const [completedBefore] = useState(lesson.completed);
  const events = useWatchReporting(lesson.id, (result) => setProgress((old) => ({
    percent: Math.max(old.percent, result.percent),
    completed: old.completed || result.completed,
  })));
  const justCompleted = progress.completed && !completedBefore;

  return (
    <div className="space-y-2">
      <PlayerArea path={`/learn/lessons/${lesson.id}/playback`} ready={ready} title={lesson.title} startTime={resumeAt} events={events}
        notReadyText="This video is not available yet. Tell your team lead if it stays like this." />
      {ready && (
        <p className="text-sm text-ink-soft">
          {progress.percent >= threshold ? 'Video watched.' : `Watched ${progress.percent}%. ${threshold}% is needed.`}
        </p>
      )}
      {/* Always in the page, so that screen readers hear the text when it arrives. */}
      <p role="status" className={justCompleted ? 'font-bold' : 'sr-only'}>{justCompleted ? 'Lesson completed' : ''}</p>
    </div>
  );
}

/** The published version of a lesson, with the course's lesson list beside it (FR-LRN-01, FR-PUB-01). */
export default function LearnLesson() {
  const { lessonId } = useParams();
  const [state, reload] = useLearnPage(`/learn/lessons/${encodeURIComponent(lessonId)}`);

  // Choosing another lesson from the list moves focus to its heading; the first page load does not.
  const heading = useRef(null);
  const shownBefore = useRef(false);
  useEffect(() => {
    if (state.phase !== 'ok') return;
    if (shownBefore.current) heading.current?.focus();
    shownBefore.current = true;
  }, [state]);

  if (state.phase === 'loading') return <Loading label="Loading lesson…" />;
  if (state.phase === 'denied') return <NoAccess />;
  if (state.phase === 'error') return <ErrorState message={state.message} onRetry={reload} />;
  const { course, lessons, lesson, sops, screenshots } = state.data;
  return (
    <div className="space-y-6">
      <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-1 text-sm text-ink-soft">
        <Link to="/courses" className={crumbLink}>Courses</Link>
        <Icon name="chevron_right" className="!text-base" />
        <Link to={`/courses/${course.id}`} className={crumbLink}>{course.title}</Link>
        <Icon name="chevron_right" className="!text-base" />
        <span aria-current="page" className="min-w-0 truncate">{lesson.title}</span>
      </nav>
      <h1 ref={heading} tabIndex={-1} className="break-words text-3xl font-bold tracking-tight focus:outline-none">{lesson.title}</h1>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_16rem]">
        <div className="min-w-0 space-y-6">
          {/* Keyed by lesson, so a player, its tokens and its record are never carried over to another lesson. */}
          {lesson.video && <WatchedVideo key={lesson.id} lesson={lesson} />}
          {lesson.video && <LearnerTranscript key={lesson.id} path={`/learn/lessons/${lesson.id}/transcript`} />}
          {lesson.summary && <p className={`${card} whitespace-pre-line break-words`}>{lesson.summary}</p>}
          <SopList sops={sops} href={fileHref} />
          <ScreenshotList shots={screenshots} href={fileHref} />
        </div>
        <nav aria-labelledby="lesson-list" className={`${card} min-w-0 self-start`}>
          <h2 id="lesson-list" className="mb-3 text-lg font-bold">Lessons</h2>
          <ol className="space-y-1">
            {lessons.map((l, i) => (
              <li key={l.id}>
                <Link to={`/lessons/${l.id}`} aria-current={l.id === lesson.id ? 'page' : undefined}
                  className={`block break-words rounded-sm border-l-4 px-3 py-2 ${l.id === lesson.id ? 'border-primary bg-surface-high font-bold' : 'border-transparent hover:bg-surface-low'}`}>
                  {i + 1}. {l.title}{l.id === lesson.id && <span className="block text-xs text-ink-soft">You are here</span>}
                </Link>
              </li>
            ))}
          </ol>
        </nav>
      </div>
    </div>
  );
}
