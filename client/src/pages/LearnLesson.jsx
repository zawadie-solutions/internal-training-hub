import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api.js';
import { dayText } from '../components/DueDate.jsx';
import Icon from '../components/Icon.jsx';
import { Meter } from '../components/ProgressBar.jsx';
import RefreshProblem from '../components/RefreshProblem.jsx';
import { ErrorState, Loading, NoAccess } from '../components/States.jsx';
import StatusPill from '../components/StatusPill.jsx';
import Tabs from '../components/Tabs.jsx';
import KindWord from '../components/lesson/KindWord.jsx';
import NextStep from '../components/lesson/NextStep.jsx';
import LearnerTranscript from '../components/lesson/LearnerTranscript.jsx';
import { ScreenshotList } from '../components/lesson/MaterialLists.jsx';
import PlayerArea from '../components/lesson/PlayerArea.jsx';
import { formatClock } from '../components/lesson/format.js';
import CheckpointCard from '../components/checkpoints/CheckpointCard.jsx';
import { useCheckpoints } from '../components/checkpoints/useCheckpoints.js';
import CoachPanel from '../components/coach/CoachPanel.jsx';
import { useCoach } from '../components/coach/useCoach.js';
import LessonQuiz from '../components/quiz/LessonQuiz.jsx';
import SopLesson from '../components/reader/SopLesson.jsx';
import { card, secondaryButton } from '../components/ui.js';
import { useLearnPage } from '../useLearnPage.js';
import { useMediaQuery } from '../useMediaQuery.js';
import { useWatchReporting } from '../useWatchReporting.js';

// Screenshots only: an SOP is read through the reader address and never downloaded.
const fileHref = (id) => `/api/learn/materials/${id}/download`;
const pill = 'inline-flex shrink-0 items-center rounded-full px-2.5 py-0.5 text-xs font-semibold';
const STATUS_WORDS = { not_started: 'Not started', in_progress: 'In progress', completed: 'Completed' };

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
 * `moreEvents` are further player handlers (the checkpoints); they never replace the watch record's. `onStart(seconds)`
 * hears where the player starts.
 */
function WatchedVideo({ lesson, onSaved, playerRef, onPhase, moreEvents, onStart }) {
  // Where to start is decided once: a background refresh must not move a player that is in use.
  const [resumeAt] = useState(lesson.video.resumeAt);
  const startHeard = useRef(onStart);
  useEffect(() => { startHeard.current?.(resumeAt); }, [resumeAt]);
  const events = useWatchReporting(lesson.id, (result) => onSaved(lesson.id, result));
  const playerEvents = useMemo(() => bothEvents(events, moreEvents), [events, moreEvents]);
  return (
    <PlayerArea path={`/learn/lessons/${lesson.id}/playback`} ready={lesson.video.ready} title={lesson.title} startTime={resumeAt} events={playerEvents}
      playerRef={playerRef} onPhase={onPhase} notReadyText="This video is not available yet. Tell your team lead if it stays like this." />
  );
}

/** Brings a place on the page into view and gives it focus (the coach's sources). */
function show(element, focus = element) {
  element.scrollIntoView({ block: 'start' });
  focus.focus({ preventScroll: true });
}

/** One thing the lesson asks for, with its status in words (FR-PRG-02). */
function CheckItem({ item }) {
  return (
    <li className="space-y-2 rounded-sm border border-line bg-surface p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex min-w-0 items-center gap-2 font-semibold">
          <Icon name={item.done ? 'check_circle' : item.icon} className={item.done ? 'text-success' : 'text-ink-soft'} />
          <span className="min-w-0 break-words">{item.label}</span>
        </p>
        <span className={`${pill} ${item.done ? 'bg-success-soft text-success' : item.percent !== undefined ? 'text-primary' : 'bg-surface-high text-ink'}`}>
          <span className="sr-only">Status: </span>{item.status}
        </span>
      </div>
      {item.percent !== undefined && (
        <div className="h-2 overflow-hidden rounded-full bg-surface-high">
          <Meter value={Math.min(item.percent, 100)} />
        </div>
      )}
    </li>
  );
}

function Checklist({ items }) {
  if (items.length === 0) return null;
  const done = items.filter((i) => i.done).length;
  return (
    <section aria-labelledby="checklist-title" className="space-y-3 rounded-md border border-line bg-surface-low p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="checklist-title" className="font-bold">Completion checklist</h2>
        <p className="text-sm text-ink-soft">{done} of {items.length} completed</p>
      </div>
      <ul className="space-y-2">{items.map((item) => <CheckItem key={item.id} item={item} />)}</ul>
    </section>
  );
}

/** Where the person stands on the course, in the words the dashboard uses (StatusPill; the server decides "overdue"). */
function courseStatus(course, lessons) {
  const { completed, total } = course.progress;
  if (!total) return 'optional';
  if (completed >= total) return 'completed';
  if (course.overdue) return 'overdue';
  return completed > 0 || lessons.some((l) => l.status !== 'not_started') ? 'in_progress' : 'not_started';
}

/** The first section of the page: the course, where the person stands on it, and the way back to it (FR-PRG-01). */
function CourseHeader({ course, lessons }) {
  const { completed, total } = course.progress;
  const status = courseStatus(course, lessons);
  return (
    <section aria-label="Course" className={`${card} flex flex-wrap items-center justify-between gap-4`}>
      <div className="min-w-0 flex-1 basis-72 space-y-2">
        {course.teamName && <p className="break-words text-xs font-bold uppercase tracking-wider text-ink-soft">{course.teamName}</p>}
        <p className="break-words text-xl font-bold tracking-tight">{course.title}</p>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <span className="sr-only">Course status: </span><StatusPill status={status} />
          {total > 0 && <span className="font-semibold">{completed} of {total} required {total === 1 ? 'lesson' : 'lessons'} complete</span>}
          {course.dueDate && <span className={course.overdue ? 'font-semibold text-amber-800' : 'text-ink-soft'}>{course.overdue ? 'Was due' : 'Due'} {dayText(course.dueDate)}</span>}
        </p>
        {total > 0 && <div className="h-2 max-w-md overflow-hidden rounded-full bg-surface-high"><Meter value={completed} max={total} /></div>}
      </div>
      <Link to={`/courses/${course.id}`} className={`${secondaryButton} shrink-0`}><Icon name="arrow_back" />Back to the course</Link>
    </section>
  );
}

/** The course's published lessons, numbered, with what is done, what is required and where the person is (FR-LRN-01). */
function CourseLessons({ lessons, lessonId, completed }) {
  const done = lessons.filter((l) => l.status === 'completed' || (l.id === lessonId && completed)).length;
  return (
    <nav aria-labelledby="lesson-list" className={`${card} space-y-4`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="lesson-list" className="text-lg font-bold">Course lessons</h2>
        <p className="text-sm text-ink-soft">{done} of {lessons.length} completed</p>
      </div>
      <ol className="space-y-2">
        {lessons.map((l, i) => {
          const current = l.id === lessonId;
          // The current lesson's word follows the banner even if the refresh has not arrived.
          const status = current && completed ? 'completed' : l.status;
          const isDone = status === 'completed';
          return (
            <li key={l.id}>
              <Link to={`/lessons/${l.id}`} aria-current={current ? 'page' : undefined}
                className={`flex items-start gap-2 rounded-md border p-2 sm:gap-3 sm:p-3 ${current ? 'border-ink-soft bg-surface-low' : 'border-transparent bg-surface-low/60 hover:bg-surface-low'}`}>
                <span aria-hidden="true" className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm font-bold ${isDone ? 'bg-success-soft text-success' : current ? 'bg-primary-fill text-white' : 'bg-surface-high text-ink'}`}>
                  {isDone ? <Icon name="check" className="!text-lg" /> : i + 1}
                </span>
                {/* Marks wrap under the title, so that the list fits the narrow left column from 1440 px. */}
                <span className="min-w-0 flex-1">
                  <span className="block break-words font-semibold">{i + 1}. {l.title}</span>
                  <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-soft">
                    <KindWord kind={l.kind} />
                    {l.durationSeconds != null && <><span aria-hidden="true">·</span><span><span className="sr-only">Length </span>{formatClock(l.durationSeconds * 1000)}</span></>}
                    <span aria-hidden="true">·</span><span className={isDone ? 'font-semibold text-success' : ''}>{STATUS_WORDS[status] ?? STATUS_WORDS.not_started}</span>
                  </span>
                  <span className="mt-1.5 flex flex-wrap items-center gap-1.5">
                    <span className={`${pill} ${l.isRequired === false ? 'border border-line bg-surface text-ink-soft' : current ? 'bg-primary-fill text-white' : 'bg-surface-high text-ink'}`}>
                      {l.isRequired === false ? 'Optional' : 'Required'}
                    </span>
                    {current && <span className={`${pill} border border-line bg-surface text-ink-soft`}>Current</span>}
                  </span>
                </span>
              </Link>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/**
 * The published version of a lesson (FR-LRN-01, FR-PUB-01, D5, D6): first the course with where the person stands on it
 * and the way back; then the video with its checkpoint question under it (or the SOP reader), the coach (C3) where it
 * is open, the title with the completion checklist, the screenshots and transcript, the quiz and the way back and on,
 * and the course's lessons. Three columns from 1440 px (lessons | lesson | coach), two (lessons under the lesson) from
 * 1024 px, one below in that order.
 */
export default function LearnLesson() {
  const { lessonId } = useParams();
  const [state, reload, refresh] = useLearnPage(`/learn/lessons/${encodeURIComponent(lessonId)}`);
  // Coach questions and checkpoint answers use the same daily requests (C5): what each action leaves is passed to the other.
  const coachLeft = useRef(null);
  const checkpointsLeft = useRef(null);
  const coach = useCoach(lessonId, { onRemaining: (n) => checkpointsLeft.current?.(n) });
  const checkpoints = useCheckpoints(lessonId, { onRemaining: (n) => coachLeft.current?.(n) });
  coachLeft.current = coach.setRemaining;
  checkpointsLeft.current = checkpoints.setRemaining;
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
  // The quiz standing the quiz reported, for the checklist, for this lesson only.
  const [quiz, setQuiz] = useState({ id: null });
  // The tab under the lesson: screenshots or transcript (video lessons).
  const [tab, setTab] = useState('learn-shots');
  useEffect(() => { setTab('learn-shots'); }, [lessonId]);

  // Choosing another lesson moves focus to its heading (from the top of the page); the first load and a refresh do not.
  const heading = useRef(null);
  const shownBefore = useRef(false);
  const shownLesson = state.phase === 'ok' ? state.data.lesson.id : null;
  useEffect(() => {
    if (shownLesson === null) return;
    if (shownBefore.current) {
      window.scrollTo({ top: 0 });
      heading.current?.focus({ preventScroll: true });
    }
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
  const watched = lesson.video ? Math.max(lesson.video.percent, liveNow.percent) : 0;
  const watchedEnough = lesson.video ? watched >= lesson.video.threshold : false;
  const unlockKey = `${watchedEnough}:${liveNow.marks}:${sops.filter((x) => x.read).length}`;
  // A lesson missing from the list has no "next" or "previous": the person is offered the course instead.
  const at = lessons.findIndex((l) => l.id === lesson.id);
  const next = at < 0 ? undefined : lessons[at + 1];
  const previous = at < 1 ? undefined : lessons[at - 1];
  const isVideo = lesson.kind !== 'sop';
  const quizNow = quiz.id === lesson.id ? quiz.standing : null;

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
    // The coach answers an SOP lesson once it is read (D2).
    if (coach.state.phase === 'ok') coach.reload();
  };

  // What completing the lesson asks for, each with its status in words (FR-PRG-02).
  const items = [];
  if (isVideo && lesson.video) {
    const { threshold, ready } = lesson.video;
    items.push({
      id: 'watch', icon: 'play_circle', label: `Watch ${threshold}% of the video`, done: watchedEnough || completed,
      // A lesson already completed (an earlier version, say) is done whatever this video's figure.
      status: watchedEnough ? `${Math.min(watched, 100)}% watched` : completed ? 'Done' : ready ? `${watched}% watched` : 'Video not ready yet',
      percent: ready && !watchedEnough && !completed ? watched : undefined,
    });
  }
  if (!isVideo && sops.length > 0) {
    const unread = sops.filter((s) => !s.read).length;
    const read = unread === 0 || liveNow.marks >= unread;
    items.push({ id: 'read', icon: 'radio_button_unchecked', label: sops.length > 1 ? 'Read the SOPs and mark them as read' : 'Read the SOP and mark it as read', done: read, status: read ? 'Read' : 'Not read yet' });
  }
  if (lesson.hasQuiz) {
    let status;
    let done;
    if (quizNow?.passed) { done = true; status = 'Passed'; }
    else if (quizNow?.completed || (!quizNow && completed)) { done = true; status = quizNow ? 'Not needed' : 'Done'; }
    else { done = false; status = quizNow?.bestScore != null ? `Best score ${quizNow.bestScore}%` : 'Not passed yet'; }
    items.push({ id: 'quiz', icon: 'quiz', label: `Pass the quiz (${quizNow?.passPercent ?? 80}% or more)`, done, status });
  }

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
      if (!document.getElementById(`shot-${link.materialId}`)) return GONE;
      // In a video lesson the screenshots are a tab: open it first.
      setTab('learn-shots');
      setTimeout(() => { const shot = document.getElementById(`shot-${link.materialId}`); if (shot) show(shot); });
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
  const lessonLabel = at >= 0 ? `Lesson ${at + 1}` : undefined;
  const paused = checkpoints.active && !checkpoints.active.resumed && checkpoints.state.phase === 'ok' ? checkpoints.state.data.checkpoints.find((c) => c.id === checkpoints.active.id) : null;

  // The header follows a completion that happens on this page before (or without) the refresh, as the lessons list does.
  const here = lessons.find((l) => l.id === lesson.id);
  const justCompleted = completed && here && here.status !== 'completed';
  const lessonsNow = justCompleted ? lessons.map((l) => (l.id === lesson.id ? { ...l, status: 'completed' } : l)) : lessons;
  const { completed: done, total } = course.progress;
  const courseNow = justCompleted && here.isRequired !== false && done < total
    ? { ...course, progress: { ...course.progress, completed: done + 1, percent: Math.floor(((done + 1) * 100) / total) } }
    : course;

  const tabs = [{ id: 'learn-shots', label: `Screenshots (${screenshots.length})` }];
  if (isVideo && lesson.video) tabs.push({ id: 'learn-transcript', label: 'Transcript' });

  // One structure at every width and whether or not the coach is shown, so that nothing remounts when the coach
  // arrives or the window crosses a breakpoint: the four parts are always the same children, and CSS grid lines place
  // them. Their order in the page (video or reader, coach, the rest of the lesson, lessons) is the reading order of
  // the screen: below 1024 px one column in that order; from 1024 px the coach is beside the video in the right column
  // and the lessons come under the lesson; from 1440 px the lessons take a left column (the one part read out of
  // place: after the lesson, as a list of where to go next). Without the coach, the lesson takes its space.
  // The last row is flexible, so that a tall coach or lessons list never pushes the rest of the lesson down.
  const grid = `grid grid-cols-1 items-start gap-6 lg:grid-rows-[auto_auto_1fr] ${coachShown
    ? 'lg:grid-cols-[minmax(0,1fr)_20rem] min-[90rem]:grid-cols-[15rem_minmax(0,1fr)_20rem]'
    : 'lg:grid-cols-[minmax(0,1fr)] min-[90rem]:grid-cols-[15rem_minmax(0,1fr)]'}`;

  return (
    <div className="space-y-6">
      <CourseHeader course={courseNow} lessons={lessonsNow} />
      {state.refreshError && (
        <RefreshProblem message={state.refreshError} saved={markedLesson === lesson.id ? 'Your mark was saved.' : undefined} onRetry={async () => { if (await refresh()) heading.current?.focus(); }} />
      )}
      <div className={grid}>
        {/* The video (keyed by lesson, so a player, its tokens and its record are never carried over to another lesson)
            or the SOP reader. */}
        <div className="min-w-0 space-y-6 empty:hidden lg:col-start-1 lg:row-start-1 min-[90rem]:col-start-2">
          {isVideo && lesson.video && (
            <section aria-label="Video" className="overflow-hidden rounded-md border border-line bg-surface">
              <div id="lesson-video" tabIndex={-1} className="relative scroll-mt-20 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary">
                <WatchedVideo key={`video-${lesson.id}`} lesson={lesson} onSaved={onWatched} playerRef={playerRef} onPhase={onPlayerPhase} moreEvents={checkpoints.events} onStart={checkpoints.setStart} />
                {paused && (
                  <p className="pointer-events-none absolute left-3 top-3 z-10 flex items-center gap-1 rounded-full bg-surface/95 px-3 py-1 text-xs font-semibold text-ink shadow-sm">
                    <Icon name="pause_circle" className="!text-base text-primary" />Paused at checkpoint · {formatClock(paused.seconds * 1000)}
                  </p>
                )}
              </div>
              <CheckpointCard cps={checkpoints} onSource={goTo} onContinue={continueWatching} />
            </section>
          )}
          {!isVideo && <SopLesson key={`sop-${lesson.id}`} sops={sops} onRead={onRead} completed={completed} next={next} courseId={course.id} />}
        </div>

        {/* Always in the page (empty while the coach is loading or hidden), so that it never moves the lesson. */}
        <div className={`min-w-0 self-stretch lg:col-start-2 lg:row-[1/-1] min-[90rem]:col-start-3 ${coachShown ? '' : 'hidden'}`}>
          {coachShown && <CoachPanel coach={coach} onSource={goTo} sticky={desktop} lessonLabel={lessonLabel} watchedPercent={lesson.video ? watched : undefined} />}
        </div>

        <div className="min-w-0 space-y-6 lg:col-start-1 lg:row-start-2 min-[90rem]:col-start-2">
          <section aria-labelledby="lesson-title" className={`${card} space-y-4`}>
            <h1 id="lesson-title" ref={heading} tabIndex={-1} className="break-words text-2xl font-bold tracking-tight focus:outline-none sm:text-3xl">
              {at >= 0 ? `${at + 1}. ` : ''}{lesson.title}
            </h1>
            {/* The one completion message. Always in the page, so that screen readers hear it when it arrives (FR-PRG-02). */}
            <p role="status" className={completed ? 'flex items-center gap-2 rounded-md bg-success-soft p-4 font-bold text-success' : 'sr-only'}>
              {completed && <><Icon name="check_circle" />Lesson completed</>}
            </p>
            {completed && <p><NextStep next={next} courseId={course.id} /></p>}
            {lesson.summary && <p className="whitespace-pre-line break-words">{lesson.summary}</p>}
            <Checklist items={items} />
          </section>

          {isVideo ? (
            <section aria-label="Lesson material" className={`${card} !pt-3`}>
              <Tabs tabs={tabs} tab={tab} onTab={setTab} label="Lesson material" />
              <div id="panel-learn-shots" role="tabpanel" aria-labelledby="tab-learn-shots" hidden={tab !== 'learn-shots'}>
                <ScreenshotList shots={screenshots} href={fileHref} anchors bare />
              </div>
              {lesson.video && (
                <div id="panel-learn-transcript" role="tabpanel" aria-labelledby="tab-learn-transcript" hidden={tab !== 'learn-transcript'}>
                  <LearnerTranscript key={`transcript-${lesson.id}`} path={`/learn/lessons/${lesson.id}/transcript`} shown={tab === 'learn-transcript'} />
                </div>
              )}
            </section>
          ) : (
            <ScreenshotList shots={screenshots} href={fileHref} anchors />
          )}

          {lesson.hasQuiz && (
            <LessonQuiz key={`quiz-${lesson.id}`} lessonId={lesson.id} unlockKey={unlockKey} next={next} courseId={course.id}
              onStanding={(standing) => setQuiz({ id: lesson.id, standing })}
              onPassed={() => { setCompletedByVideo(lesson.id); refresh(); }} />
          )}

          <nav aria-label="Lessons before and after" className="flex flex-wrap items-center justify-between gap-3">
            {previous ? (
              <Link to={`/lessons/${previous.id}`} className={`${secondaryButton} max-w-full`}>
                <Icon name="arrow_back" /><span className="min-w-0 break-words">Previous lesson<span className="sr-only">: {previous.title}</span></span>
              </Link>
            ) : <span />}
            {next ? (
              <Link to={`/lessons/${next.id}`} className={`${secondaryButton} max-w-full`}>
                <span className="min-w-0 break-words">Next lesson<span className="sr-only">: {next.title}</span></span><Icon name="arrow_forward" />
              </Link>
            ) : (
              <Link to={`/courses/${course.id}`} className={secondaryButton}>Back to the course<Icon name="arrow_forward" /></Link>
            )}
          </nav>
        </div>

        <div className="min-w-0 lg:col-start-1 lg:row-start-3 min-[90rem]:row-[1/-1]">
          <CourseLessons lessons={lessons} lessonId={lesson.id} completed={completed} />
        </div>
      </div>
    </div>
  );
}
