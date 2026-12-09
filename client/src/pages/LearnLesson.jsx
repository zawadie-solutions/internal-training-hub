import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api.js';
import Icon from '../components/Icon.jsx';
import ProgressBar from '../components/ProgressBar.jsx';
import RefreshProblem from '../components/RefreshProblem.jsx';
import { ErrorState, Loading, NoAccess } from '../components/States.jsx';
import StatusWord from '../components/StatusWord.jsx';
import KindWord from '../components/lesson/KindWord.jsx';
import NextStep from '../components/lesson/NextStep.jsx';
import LearnerTranscript from '../components/lesson/LearnerTranscript.jsx';
import { ScreenshotList } from '../components/lesson/MaterialLists.jsx';
import PlayerArea from '../components/lesson/PlayerArea.jsx';
import LessonQuiz from '../components/quiz/LessonQuiz.jsx';
import SopLesson from '../components/reader/SopLesson.jsx';
import { card } from '../components/ui.js';
import { useLearnPage } from '../useLearnPage.js';
import { useWatchReporting } from '../useWatchReporting.js';

// Screenshots only: an SOP is read through the reader address and never downloaded.
const fileHref = (id) => `/api/learn/materials/${id}/download`;
const crumbLink = 'min-w-0 break-words font-semibold text-primary underline-offset-2 hover:underline';

/**
 * The video, recording what is watched and starting where the person stopped (FR-PRG-01, FR-LRN-01).
 * Key it by lesson: the record belongs to one lesson. `onSaved(lessonId, answer)` hears of each accepted report.
 */
function WatchedVideo({ lesson, onSaved }) {
  const { ready, threshold } = lesson.video;
  // Where to start is decided once: a background refresh must not move a player that is in use.
  const [resumeAt] = useState(lesson.video.resumeAt);
  const [reported, setReported] = useState(0);
  const events = useWatchReporting(lesson.id, (result) => {
    setReported((old) => Math.max(old, result.percent));
    onSaved(lesson.id, result);
  });
  const percent = Math.max(reported, lesson.video.percent);

  return (
    <div className="space-y-2">
      <PlayerArea path={`/learn/lessons/${lesson.id}/playback`} ready={ready} title={lesson.title} startTime={resumeAt} events={events}
        notReadyText="This video is not available yet. Tell your team lead if it stays like this." />
      {ready && (
        <p className="text-sm text-ink-soft">
          {percent >= threshold ? 'Video watched.' : `Watched ${percent}%. ${threshold}% is needed.`}
        </p>
      )}
    </div>
  );
}

/** The published version of a lesson, with the course's lesson list beside it (FR-LRN-01, FR-PUB-01). */
export default function LearnLesson() {
  const { lessonId } = useParams();
  const [state, reload, refresh] = useLearnPage(`/learn/lessons/${encodeURIComponent(lessonId)}`);
  // The lesson a video report has just completed, so that it shows before (or without) the refresh.
  const [completedByVideo, setCompletedByVideo] = useState(null);
  // The lesson in which a mark was saved, so that a failed refresh can say the mark is not lost.
  const [markedLesson, setMarkedLesson] = useState(null);
  // What may have just unlocked the lesson's quiz: the best percent reported and the marks saved, for this lesson only.
  const [live, setLive] = useState({ id: null, percent: 0, marks: 0 });

  // Choosing another lesson from the list moves focus to its heading; the first page load and a refresh do not.
  const heading = useRef(null);
  const shownBefore = useRef(false);
  const shownLesson = state.phase === 'ok' ? state.data.lesson.id : null;
  useEffect(() => {
    if (shownLesson === null) return;
    if (shownBefore.current) heading.current?.focus();
    shownBefore.current = true;
  }, [shownLesson]);

  if (state.phase === 'loading') return <Loading label="Loading lesson…" />;
  if (state.phase === 'denied') return <NoAccess />;
  if (state.phase === 'error') return <ErrorState message={state.message} onRetry={reload} />;
  const { course, lessons, lesson, sops, screenshots } = state.data;
  const completed = lesson.completed || completedByVideo === lesson.id;
  const liveNow = live.id === lesson.id ? live : { percent: 0, marks: 0 };
  const watchedEnough = lesson.video ? Math.max(lesson.video.percent, liveNow.percent) >= lesson.video.threshold : false;
  const unlockKey = `${watchedEnough}:${liveNow.marks}:${sops.filter((x) => x.read).length}`;
  // A lesson missing from the list has no "next": the person is offered the course instead.
  const at = lessons.findIndex((l) => l.id === lesson.id);
  const next = at < 0 ? undefined : lessons[at + 1];

  // A report that changes a lesson's status brings the list and course progress up to date (FR-PRG-03).
  // It may be the last report of the lesson just left: refresh() then updates the page now shown.
  const onWatched = (id, result) => {
    if (result.completed) setCompletedByVideo(id);
    setLive((old) => (old.id === id ? { ...old, percent: Math.max(old.percent, result.percent) } : { id, percent: result.percent, marks: 0 }));
    const status = lessons.find((l) => l.id === id)?.status;
    if (result.completed ? status !== 'completed' : status === 'not_started' && result.percent > 0) refresh();
  };
  const onRead = async (material) => {
    await api(`/progress/materials/${material.id}/read`, { method: 'POST' });
    setMarkedLesson(lesson.id);
    setLive((old) => (old.id === lesson.id ? { ...old, marks: old.marks + 1 } : { id: lesson.id, percent: 0, marks: 1 }));
    refresh();
  };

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
      {/* The one completion message. Always in the page, so that screen readers hear it when it arrives (FR-PRG-02). */}
      <p role="status" className={completed ? 'flex items-center gap-2 rounded-md bg-success-soft p-4 font-bold text-success' : 'sr-only'}>
        {completed && <><Icon name="check_circle" />Lesson completed</>}
      </p>
      {completed && (
        <p><NextStep next={next} courseId={course.id} /></p>
      )}
      {state.refreshError && (
        <RefreshProblem message={state.refreshError} saved={markedLesson === lesson.id ? 'Your mark was saved.' : undefined} onRetry={async () => { if (await refresh()) heading.current?.focus(); }} />
      )}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_16rem]">
        <div className="min-w-0 space-y-6">
          {/* Keyed by lesson, so a player, its tokens and its record are never carried over to another lesson. */}
          {lesson.kind !== 'sop' && lesson.video && <WatchedVideo key={`video-${lesson.id}`} lesson={lesson} onSaved={onWatched} />}
          {lesson.kind !== 'sop' && lesson.video && <LearnerTranscript key={`transcript-${lesson.id}`} path={`/learn/lessons/${lesson.id}/transcript`} />}
          {lesson.summary && <p className={`${card} whitespace-pre-line break-words`}>{lesson.summary}</p>}
          {lesson.kind === 'sop' && <SopLesson key={`sop-${lesson.id}`} sops={sops} onRead={onRead} completed={completed} next={next} courseId={course.id} />}
          <ScreenshotList shots={screenshots} href={fileHref} />
          {lesson.hasQuiz && (
            <LessonQuiz key={`quiz-${lesson.id}`} lessonId={lesson.id} unlockKey={unlockKey} next={next} courseId={course.id}
              onPassed={() => { setCompletedByVideo(lesson.id); refresh(); }} />
          )}
        </div>
        <nav aria-labelledby="lesson-list" className={`${card} min-w-0 self-start`}>
          <h2 id="lesson-list" className="mb-3 text-lg font-bold">Lessons</h2>
          <div className="mb-3"><ProgressBar progress={course.progress} /></div>
          <ol className="space-y-1">
            {lessons.map((l, i) => (
              <li key={l.id}>
                <Link to={`/lessons/${l.id}`} aria-current={l.id === lesson.id ? 'page' : undefined}
                  className={`block break-words rounded-sm border-l-4 px-3 py-2 ${l.id === lesson.id ? 'border-primary bg-surface-high font-bold' : 'border-transparent hover:bg-surface-low'}`}>
                  {i + 1}. {l.title}
                  <span className="mt-1 flex flex-wrap items-center gap-2">
                    <KindWord kind={l.kind} />
                    {/* The current lesson's word follows the banner even if the refresh has not arrived. */}
                    <StatusWord status={l.id === lesson.id && completed ? 'completed' : l.status} />
                    {l.id === lesson.id && <span className="text-xs font-normal text-ink-soft">You are here</span>}
                  </span>
                </Link>
              </li>
            ))}
          </ol>
        </nav>
      </div>
    </div>
  );
}
