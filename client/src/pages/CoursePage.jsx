import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, ApiError } from '../api.js';
import { useAuth } from '../auth.jsx';
import CourseDialog from '../components/CourseDialog.jsx';
import Icon from '../components/Icon.jsx';
import SopSection from '../components/SopSection.jsx';
import { EmptyState, ErrorState, Loading, NoAccess } from '../components/States.jsx';
import StatusWord from '../components/StatusWord.jsx';
import { card, inputClass, labelClass, primaryButton, secondaryButton, smallButton } from '../components/ui.js';

const OPEN = ['draft', 'in_review'];

/** The version the team is working on: the open draft or review version, else the published one, else the latest. */
function currentVersion(lesson) {
  return lesson.versions.find((v) => OPEN.includes(v.status))
    ?? lesson.versions.find((v) => v.id === lesson.publishedVersionId)
    ?? lesson.versions[0]
    ?? null;
}

function progressNote(lesson, current) {
  if (!lesson.publishedVersionId || !current || current.id === lesson.publishedVersionId) return null;
  return current.status === 'in_review' ? 'Published, with a newer version in review' : 'Published, with a draft in progress';
}

function RequiredSwitch({ lesson, title, disabled, onChange }) {
  return (
    <div className="flex items-center gap-2">
      {/* The input sits inside the label, so the label shows the focus ring (has-[:focus-visible]) around the track and text. */}
      <label className="flex cursor-pointer items-center gap-2 rounded-sm text-sm font-semibold has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-primary has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-70">
        <input
          id={`required-${lesson.id}`}
          type="checkbox"
          role="switch"
          checked={lesson.isRequired}
          disabled={disabled}
          onChange={(e) => onChange(lesson, e.target.checked)}
          className="sr-only"
        />
        <span
          aria-hidden="true"
          className={`relative inline-block h-5 w-9 shrink-0 rounded-full border border-ink-soft transition-colors after:absolute after:left-0.5 after:top-0.5 after:size-3.5 after:rounded-full after:bg-white after:shadow after:transition-transform after:content-[''] ${lesson.isRequired ? 'bg-primary-fill after:translate-x-4' : 'bg-surface-high'}`}
        />
        <span>Required lesson<span className="sr-only">: {title}</span></span>
      </label>
      <span className="rounded-sm border border-line bg-surface-low px-2 py-0.5 text-xs font-semibold text-ink-soft">{lesson.isRequired ? 'Required' : 'Optional'}</span>
    </div>
  );
}

function LessonRow({ lesson, index, count, toggling, onMove, onRequired }) {
  const current = currentVersion(lesson);
  const note = progressNote(lesson, current);
  return (
    <li className="flex flex-col gap-3 rounded-md border border-line bg-surface p-4 md:flex-row md:items-center md:justify-between">
      <div className="flex min-w-0 items-start gap-3">
        <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-surface-high text-xs font-bold"><span className="sr-only">Lesson </span>{index + 1}</span>
        <div className="min-w-0">
          <p className="break-words text-base font-bold">{current?.title ?? 'Untitled lesson'}</p>
          <p className="mt-1 flex flex-wrap items-center gap-2">
            <StatusWord status={current?.status ?? 'none'} />
            {note && <span className="text-xs text-ink-soft">{note}</span>}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3 md:shrink-0 md:justify-end">
        <RequiredSwitch lesson={lesson} title={current?.title ?? 'Untitled lesson'} disabled={toggling} onChange={onRequired} />
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" id={`up-${lesson.id}`} onClick={() => onMove(index, -1)} disabled={index === 0} className={smallButton}>
            <Icon name="arrow_upward" className="!text-base" />Move up<span className="sr-only">: {current?.title}</span>
          </button>
          <button type="button" id={`down-${lesson.id}`} onClick={() => onMove(index, 1)} disabled={index === count - 1} className={smallButton}>
            <Icon name="arrow_downward" className="!text-base" />Move down<span className="sr-only">: {current?.title}</span>
          </button>
          <Link to={`/manage/lessons/${lesson.id}`} className={smallButton}>
            Open<span className="sr-only"> {current?.title}</span>
          </Link>
        </div>
      </div>
    </li>
  );
}

/**
 * Keyed by course: another course starts a fresh page, so an upload, retry or delete still running for the course
 * that was left cannot change the new one (FR-DOC-01).
 */
export default function CoursePage() {
  const { courseId } = useParams();
  return <Course key={courseId} courseId={courseId} />;
}

function Course({ courseId }) {
  const { user } = useAuth();
  const allowed = user.role === 'admin' || user.role === 'team_lead';
  const navigate = useNavigate();
  const [data, setData] = useState(null); // { course, lessons, materials }
  const [error, setError] = useState('');
  const [materialsError, setMaterialsError] = useState('');
  const materialsSeq = useRef(0);
  const [denied, setDenied] = useState(false);
  const [actionError, setActionError] = useState('');
  const [announcement, setAnnouncement] = useState('');
  const [dialog, setDialog] = useState(false);
  const [busy, setBusy] = useState(false);
  const [title, setTitle] = useState('');
  const [titleError, setTitleError] = useState('');
  const [adding, setAdding] = useState(false);
  const [toggling, setToggling] = useState(() => new Set());
  const togglingRef = useRef(new Set());
  const loadSeq = useRef(0);
  const moving = useRef(false);
  const pendingFocus = useRef(null);
  const heading = useRef(null);

  const load = useCallback(async () => {
    const mine = ++loadSeq.current;
    setError('');
    try {
      const result = await api(`/courses/${courseId}`);
      if (mine === loadSeq.current) setData(result);
    } catch (err) {
      if (mine !== loadSeq.current) return; // a newer load (or leaving the page) made this answer stale
      // A lead cannot tell another team's course from a missing one, so both show the no-access state.
      if (err instanceof ApiError && [403, 404].includes(err.status)) setDenied(true);
      else setError(err.message);
    }
  }, [courseId]);
  useEffect(() => {
    if (allowed) load();
    return () => { loadSeq.current += 1; materialsSeq.current += 1; };
  }, [allowed, load]);

  // After an SOP change, and while one is being read. Only the SOP list is replaced: an answer that was asked for
  // before a lesson move or switch must not put the old lesson list back.
  const refreshMaterials = useCallback(async () => {
    const mine = ++materialsSeq.current;
    try {
      const { materials } = await api(`/courses/${courseId}`);
      if (mine !== materialsSeq.current) return;
      setData((d) => d && { ...d, materials });
      setMaterialsError('');
    } catch (err) {
      if (mine !== materialsSeq.current) return;
      if (err instanceof ApiError && [403, 404].includes(err.status)) setDenied(true);
      else setMaterialsError(err.message);
    }
  }, [courseId]);

  // After a move, put focus back on the same button (or its twin when the lesson reached an end).
  useEffect(() => {
    const target = pendingFocus.current;
    if (!target) return;
    pendingFocus.current = null;
    const wanted = document.getElementById(`${target.dir}-${target.id}`);
    const twin = document.getElementById(`${target.dir === 'up' ? 'down' : 'up'}-${target.id}`);
    (wanted && !wanted.disabled ? wanted : twin)?.focus();
  }, [data]);

  if (!allowed || denied) return <NoAccess />;
  if (error && !data) return <ErrorState message={error} onRetry={() => { setData(null); load(); }} />;
  if (!data) return <Loading label="Loading course…" />;

  const { course, lessons } = data;

  async function onMove(index, delta) {
    if (moving.current || togglingRef.current.size) return;
    const target = index + delta;
    if (target < 0 || target >= lessons.length) return;
    moving.current = true;
    setActionError('');
    const ids = lessons.map((l) => l.id);
    const [moved] = ids.splice(index, 1);
    ids.splice(target, 0, moved);
    try {
      const result = await api(`/courses/${course.id}/lessons/order`, { method: 'PUT', body: { lessonIds: ids } });
      pendingFocus.current = { id: moved, dir: delta < 0 ? 'up' : 'down' };
      setData((d) => ({ ...d, lessons: result.lessons }));
      const title = currentVersion(lessons[index])?.title;
      setAnnouncement(`${title ? `${title} moved` : 'Moved'} to position ${target + 1} of ${lessons.length}`);
    } catch (err) {
      setActionError(err.message);
    } finally {
      moving.current = false;
    }
  }

  async function onRequired(lesson, isRequired) {
    if (moving.current || togglingRef.current.has(lesson.id)) return;
    togglingRef.current.add(lesson.id);
    setToggling(new Set(togglingRef.current));
    setActionError('');
    try {
      const { lesson: updated } = await api(`/lessons/${lesson.id}`, { method: 'PATCH', body: { isRequired } });
      // Only the flag is taken from the answer: the rest of the row (position, versions) stays as the screen has it.
      setData((d) => ({ ...d, lessons: d.lessons.map((l) => (l.id === updated.id ? { ...l, isRequired: updated.isRequired } : l)) }));
      setAnnouncement(`${currentVersion(updated)?.title ?? 'Lesson'} is now ${isRequired ? 'required' : 'optional'}`);
    } catch (err) {
      setActionError(err.message);
    } finally {
      togglingRef.current.delete(lesson.id);
      setToggling(new Set(togglingRef.current));
      // A disabled input drops focus; put it back on the same switch.
      requestAnimationFrame(() => document.getElementById(`required-${lesson.id}`)?.focus());
    }
  }

  async function onArchiveToggle() {
    setBusy(true);
    setActionError('');
    try {
      const { course: updated } = await api(`/courses/${course.id}`, { method: 'PATCH', body: { status: course.status === 'archived' ? 'active' : 'archived' } });
      setData((d) => ({ ...d, course: updated }));
      setAnnouncement(updated.status === 'archived' ? 'Course archived' : 'Course restored');
    } catch (err) {
      setActionError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function onAddLesson(event) {
    event.preventDefault();
    if (!title.trim()) { setTitleError('Enter a lesson title of up to 200 characters.'); return; }
    setAdding(true);
    setTitleError('');
    try {
      const { lesson } = await api(`/courses/${course.id}/lessons`, { method: 'POST', body: { title } });
      navigate(`/manage/lessons/${lesson.id}`);
    } catch (err) {
      setTitleError(err.message);
      setAdding(false);
    }
  }

  const archived = course.status === 'archived';

  return (
    <>
      <nav aria-label="Breadcrumb" className="mb-3 flex items-center gap-1 text-sm text-ink-soft">
        <Link to="/manage" className="font-semibold text-primary underline-offset-2 hover:underline">Media Hub</Link>
        <Icon name="chevron_right" className="!text-base" />
        <span aria-current="page" className="min-w-0 truncate">{course.title}</span>
      </nav>

      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 max-w-2xl">
          <h1 ref={heading} tabIndex={-1} className="break-words text-3xl font-bold tracking-tight focus:outline-none">{course.title}</h1>
          <p className="mt-1 flex flex-wrap items-center gap-2 text-ink-soft">
            <span>Team: <span className="font-semibold text-ink">{course.teamName}</span></span>
            {archived ? <StatusWord status="archived" /> : <span className="rounded-sm bg-surface-low px-2 py-0.5 text-xs font-semibold text-ink">Active</span>}
          </p>
          {course.description && <p className="mt-2 break-words text-ink-soft">{course.description}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => setDialog(true)} className={secondaryButton}>
            <Icon name="edit" />Edit course
          </button>
          <button type="button" onClick={onArchiveToggle} disabled={busy} className={secondaryButton}>
            <Icon name={archived ? 'unarchive' : 'archive'} />{archived ? 'Restore course' : 'Archive course'}
          </button>
        </div>
      </div>

      {archived && (
        <p className="mb-4 rounded-md border border-line bg-surface-low px-4 py-3 text-ink-soft">This course is archived. Restore it to make it available again.</p>
      )}
      {actionError && <p role="alert" className="mb-4 rounded-sm border border-danger bg-danger-soft px-3 py-2 text-danger">{actionError}</p>}
      <p aria-live="polite" role="status" className="sr-only">{announcement}</p>

      <section aria-label="Course SOPs" className={`${card} mb-8`}>
        {materialsError && <p role="alert" className="mb-3 rounded-sm border border-danger bg-danger-soft px-3 py-2 text-danger">Could not refresh the SOPs: {materialsError}</p>}
        <SopSection
          sops={data.materials ?? []}
          uploadPath={`/materials/for-course/${course.id}`}
          canDelete
          onChanged={refreshMaterials}
          headingLevel={2}
          intro="Learners see these as soon as the course has a published lesson. There is no review step."
          deleteNote="is removed from every lesson of this course. Published lessons stay published."
        />
      </section>

      <h2 className="mb-3 text-xl font-bold">Lessons</h2>
      {lessons.length === 0 ? (
        <EmptyState title="No lessons yet" text="Add the first lesson." />
      ) : (
        <ol className="space-y-3">
          {lessons.map((lesson, index) => (
            <LessonRow key={lesson.id} lesson={lesson} index={index} count={lessons.length} toggling={toggling.has(lesson.id)} onMove={onMove} onRequired={onRequired} />
          ))}
        </ol>
      )}

      <form onSubmit={onAddLesson} className="mt-6 rounded-md border border-line bg-surface p-4">
        <h2 className="mb-2 text-base font-bold">New lesson</h2>
        {titleError && <p role="alert" className="mb-3 rounded-sm border border-danger bg-danger-soft px-3 py-2 text-danger">{titleError}</p>}
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-[14rem] flex-1">
            <label htmlFor="lesson-title" className={labelClass}>Lesson title</label>
            <input id="lesson-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} required className={inputClass} />
          </div>
          <button type="submit" disabled={adding} className={primaryButton}>
            <Icon name="add" />{adding ? 'Adding…' : 'New lesson'}
          </button>
        </div>
      </form>

      {dialog && (
        <CourseDialog
          course={course}
          onClose={() => setDialog(false)}
          onSaved={(updated) => { setDialog(false); setData((d) => ({ ...d, course: updated })); }}
        />
      )}
    </>
  );
}
