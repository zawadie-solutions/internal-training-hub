import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import CheckpointCard from '../components/checkpoints/CheckpointCard.jsx';
import { useCheckpoints } from '../components/checkpoints/useCheckpoints.js';
import CoachPanel from '../components/coach/CoachPanel.jsx';
import { useCoach } from '../components/coach/useCoach.js';
import LessonQuiz from '../components/quiz/LessonQuiz.jsx';
import SopLesson from '../components/reader/SopLesson.jsx';
import { card } from '../components/ui.js';
import { useLearnPage } from '../useLearnPage.js';
import { useMediaQuery } from '../useMediaQuery.js';
import { useWatchReporting } from '../useWatchReporting.js';

// Screenshots only: an SOP is read through the reader address and never downloaded.
const fileHref = (id) => `/api/learn/materials/${id}/download`;
const crumbLink = 'min-w-0 break-words font-semibold text-primary underline-offset-2 hover:underline';

/** Player handlers from two sources: each event calls both, the watch record's first. */
function bothEvents(first, second) {
  if (!second) return first;
  const merged = { ...first };
  for (const [name, handler] of Object.entries(second)) {
    const before = first[name];
    merged[name] = before ? (event) => { before(event); handler(event); } : handler;
  }
  return merged;
}

/**
 * The video, recording what is watched and starting where the person stopped (FR-PRG-01, FR-LRN-01).
 * Key it by lesson: the record belongs to one lesson. `onSaved(lessonId, answer)` hears of each accepted report.
 * `moreEvents` are further player handlers (the checkpoints); they never replace the watch record's.
 */
function WatchedVideo({ lesson, onSaved, playerRef, onPhase, moreEvents }) {
  const { ready, threshold } = lesson.video;
  // Where to start is decided once: a background refresh must not move a player that is in use.
  const [resumeAt] = useState(lesson.video.resumeAt);
  const [reported, setReported] = useState(0);
  const events = useWatchReporting(lesson.id, (result) => {
    setReported((old) => Math.max(old, result.percent));
    onSaved(lesson.id, result);
  });
  const percent = Math.max(reported, lesson.video.percent);
  const playerEvents = useMemo(() => bothEvents(events, moreEvents), [events, moreEvents]);

  return (
    <div className="space-y-2">
      <PlayerArea path={`/learn/lessons/${lesson.id}/playback`} ready={ready} title={lesson.title} startTime={resumeAt} events={playerEvents} playerRef={playerRef} onPhase={onPhase}
        notReadyText="This video is not available yet. Tell your team lead if it stays like this." />
      {ready && (
        <p className="text-sm text-ink-soft">
          {percent >= threshold ? 'Video watched.' : `Watched ${percent}%. ${threshold}% is needed.`}
        </p>
      )}
    </div>
  );
}

/** Brings a place on the page into view and gives it focus (the coach's sources). */
function show(element, focus = element) {
  element.scrollIntoView({ block: 'start' });
  focus.focus({ preventScroll: true });
}

/**
 * The published version of a lesson, with the course's lesson list beside it (FR-LRN-01, FR-PUB-01). Where the coach
 * is open (C3), it takes the right column on desktop and the lesson list moves under the lesson; below 1024 px the
 * coach comes under the video or the reader.
 */
export default function LearnLesson() {
  const { lessonId } = useParams();
  const [state, reload, refresh] = useLearnPage(`/learn/lessons/${encodeURIComponent(lessonId)}`);
  const coach = useCoach(lessonId);
  const checkpoints = useCheckpoints(lessonId, state.phase === 'ok' ? state.data.lesson.video?.resumeAt : 0);
  const desktop = useMediaQuery('(min-width: 1024px)');
  // The player element, and a time a coach source asked for before the player could take it (C3).
  const player = useRef(null);
  const playerPhase = useRef('none');
  const pendingSeek = useRef(null);
  const applySeek = useCallback((element) => {
    if (!element || pendingSeek.current === null) return;
    const seek = () => {
      if (pendingSeek.current === null || player.current !== element) return;
      element.currentTime = pendingSeek.current;
      pendingSeek.current = null;
    };
    if (element.readyState >= 1) seek();
    else element.addEventListener('loadedmetadata', seek, { once: true });
  }, []);
  const playerRef = useCallback((element) => {
    player.current = element;
    applySeek(element);
  }, [applySeek]);
  useEffect(() => { pendingSeek.current = null; }, [lessonId]);
  const onPlayerPhase = useCallback((phase) => {
    playerPhase.current = phase;
    if (phase !== 'loading' && phase !== 'ok') pendingSeek.current = null;
  }, []);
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
  // A panel that disappears (the coach was switched off, or the lesson can no longer be opened) must not take focus
  // with it: focus goes to the lesson's heading.
  const coachPhase = coach.state.phase;
  const coachWas = useRef(coachPhase);
  useEffect(() => {
    const was = coachWas.current;
    coachWas.current = coachPhase;
    if (was === 'ok' && coachPhase === 'hidden' && (document.activeElement === document.body || !document.activeElement)) heading.current?.focus();
  }, [coachPhase]);

  // Coach questions and checkpoint answers use the same daily requests (C5): each passes on what is left.
  const { setRemaining: setCoachRemaining } = coach;
  const { setRemaining: setCheckpointRemaining } = checkpoints;
  const coachLeft = coach.state.phase === 'ok' ? coach.state.coach.remaining : null;
  const checkpointLeft = checkpoints.state.phase === 'ok' ? checkpoints.state.data.remaining : null;
  useEffect(() => { if (coachLeft !== null) setCheckpointRemaining(coachLeft); }, [coachLeft, setCheckpointRemaining]);
  useEffect(() => { if (checkpointLeft !== null) setCoachRemaining(checkpointLeft); }, [checkpointLeft, setCoachRemaining]);
  // Checkpoints that disappear (switched off, or the lesson can no longer be opened) leave focus on the video.
  const checkpointPhase = checkpoints.state.phase;
  const checkpointWas = useRef(checkpointPhase);
  useEffect(() => {
    const was = checkpointWas.current;
    checkpointWas.current = checkpointPhase;
    if (was === 'ok' && checkpointPhase === 'hidden' && (document.activeElement === document.body || !document.activeElement)) {
      (document.getElementById('lesson-video') ?? heading.current)?.focus();
    }
  }, [checkpointPhase]);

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

  // A source the coach cited: the video at that time, the SOP at that page, or the screenshot. Returns null when it
  // went there (or the video will move there as soon as it has loaded), otherwise what to tell the person.
  const GONE = 'That part is no longer in this lesson. It may have changed since the answer.';
  const goTo = (link) => {
    if (link?.type === 'video') {
      const area = document.getElementById('lesson-video');
      if (!area) return GONE;
      const phase = playerPhase.current;
      if (phase !== 'loading' && phase !== 'ok') return 'The video cannot be played right now, so it cannot go to that time.';
      // Applied now if the player has loaded the video, otherwise when it does (the lazy player loads once in view).
      pendingSeek.current = link.seconds;
      applySeek(player.current);
      show(area);
      return null;
    }
    if (link?.type === 'sop') {
      const section = document.getElementById(`sop-${link.materialId}`);
      if (!section) return GONE;
      show((link.page && document.getElementById(`sop-${link.materialId}-page-${link.page}`)) || section);
      return null;
    }
    if (link?.type === 'screenshot') {
      const shot = document.getElementById(`shot-${link.materialId}`);
      if (!shot) return GONE;
      show(shot);
      return null;
    }
    return GONE;
  };

  // Closing a checkpoint question: back to the player, playing again if the question stopped it.
  const continueWatching = () => {
    const resume = checkpoints.active?.wasPlaying;
    checkpoints.close();
    document.getElementById('lesson-video')?.focus();
    if (resume) player.current?.play?.()?.catch?.(() => {});
  };

  const coachShown = coach.state.phase !== 'hidden' && coach.state.phase !== 'loading';
  const coachPanel = coachShown && <CoachPanel coach={coach} onSource={goTo} sticky={desktop} />;
  // Keyed by lesson, so a player, its tokens and its record are never carried over to another lesson.
  const media = (
    <>
      {lesson.kind !== 'sop' && lesson.video && (
        <div id="lesson-video" tabIndex={-1} className="scroll-mt-20 rounded-md focus:outline-none focus-visible:ring-2 focus-visible:ring-primary">
          <WatchedVideo key={`video-${lesson.id}`} lesson={lesson} onSaved={onWatched} playerRef={playerRef} onPhase={onPlayerPhase} moreEvents={checkpoints.events} />
        </div>
      )}
      {lesson.kind !== 'sop' && lesson.video && <CheckpointCard cps={checkpoints} onSource={goTo} onContinue={continueWatching} />}
      {lesson.kind === 'sop' && lesson.summary && <p className={`${card} whitespace-pre-line break-words`}>{lesson.summary}</p>}
      {lesson.kind === 'sop' && <SopLesson key={`sop-${lesson.id}`} sops={sops} onRead={onRead} completed={completed} next={next} courseId={course.id} />}
    </>
  );
  const rest = (
    <>
      {lesson.kind !== 'sop' && lesson.video && <LearnerTranscript key={`transcript-${lesson.id}`} path={`/learn/lessons/${lesson.id}/transcript`} />}
      {lesson.kind !== 'sop' && lesson.summary && <p className={`${card} whitespace-pre-line break-words`}>{lesson.summary}</p>}
      <ScreenshotList shots={screenshots} href={fileHref} anchors />
      {lesson.hasQuiz && (
        <LessonQuiz key={`quiz-${lesson.id}`} lessonId={lesson.id} unlockKey={unlockKey} next={next} courseId={course.id}
          onPassed={() => { setCompletedByVideo(lesson.id); refresh(); }} />
      )}
    </>
  );
  const lessonList = (
    <nav aria-labelledby="lesson-list"
      className={`${card} min-w-0 self-start ${coachShown ? 'lg:col-start-1 lg:row-start-2' : 'lg:col-start-2 lg:row-start-1'}`}>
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
  );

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
      {/* One structure whether or not the coach is shown, so that nothing in the lesson remounts when it arrives; CSS
          places the lesson list. With the coach, the second row is 1fr so the tall coach never stretches the first. */}
      <div className={`grid grid-cols-1 gap-6 ${coachShown ? 'lg:grid-cols-[minmax(0,1fr)_22rem] lg:grid-rows-[auto_1fr]' : 'lg:grid-cols-[minmax(0,1fr)_16rem]'}`}>
        <div className="min-w-0 space-y-6 lg:col-start-1 lg:row-start-1">
          {media}
          {!desktop && coachPanel}
          {rest}
        </div>
        {lessonList}
        {desktop && coachShown && <div className="min-w-0 lg:col-start-2 lg:row-span-2 lg:row-start-1">{coachPanel}</div>}
      </div>
    </div>
  );
}
