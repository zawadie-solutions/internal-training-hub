import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { api, ApiError } from '../api.js';
import { useAuth } from '../auth.jsx';
import Icon from '../components/Icon.jsx';
import ConfirmDialog from '../components/lesson/ConfirmDialog.jsx';
import KindWord from '../components/lesson/KindWord.jsx';
import KindControl from '../components/lesson/KindControl.jsx';
import LessonPreview from '../components/lesson/LessonPreview.jsx';
import SopPanel from '../components/lesson/SopPanel.jsx';
import MaterialsPanel from '../components/lesson/MaterialsPanel.jsx';
import QuizPanel from '../components/lesson/QuizPanel.jsx';
import CheckpointPanel from '../components/lesson/CheckpointPanel.jsx';
import PublishBar from '../components/lesson/PublishBar.jsx';
import TranscriptPanel from '../components/lesson/TranscriptPanel.jsx';
import VideoPanel from '../components/lesson/VideoPanel.jsx';
import { ErrorState, Loading, NoAccess } from '../components/States.jsx';
import StatusWord from '../components/StatusWord.jsx';
import { card, inputClass, labelClass, primaryButton } from '../components/ui.js';
import { useUnsavedWarning } from '../useUnsavedWarning.js';

const OPEN = ['draft', 'in_review'];
const UPLOAD_REASON = 'Switching versions is paused while a video upload is running.';
const WORDS = { draft: 'Draft', in_review: 'In review', published: 'Published', archived: 'Archived' };

/** The version to show: the one in the address if it belongs to this lesson, else the open one, the published one, the latest. */
function pickVersion(lesson, wanted) {
  const byId = lesson.versions.find((v) => String(v.id) === String(wanted));
  return (byId
    ?? lesson.versions.find((v) => OPEN.includes(v.status))
    ?? lesson.versions.find((v) => v.id === lesson.publishedVersionId)
    ?? lesson.versions[0])?.id ?? null;
}

function DetailsCard({ lessonId, version, onChanged, onGuard }) {
  const editable = version.status === 'draft';
  const [title, setTitle] = useState(version.title);
  const [summary, setSummary] = useState(version.summary ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');

  const dirty = editable && (title !== version.title || summary !== (version.summary ?? ''));
  useUnsavedWarning(dirty);
  useEffect(() => {
    onGuard('details', dirty);
    return () => onGuard('details', false);
  }, [dirty, onGuard]);

  async function onSubmit(event) {
    event.preventDefault();
    if (!title.trim()) { setError('Enter a title of up to 200 characters.'); return; }
    setBusy(true);
    setError('');
    setSaved('');
    try {
      const { version: saved } = await api(`/lessons/${lessonId}/versions/${version.id}`, { method: 'PATCH', body: { title, summary } });
      // The server trims; show (and compare with) what it stored, so "unsaved changes" clears.
      setTitle(saved.title);
      setSummary(saved.summary ?? '');
      setSaved('Details saved.');
      await onChanged();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="details-heading" className={card}>
      <h2 id="details-heading" className="mb-4 flex items-center gap-2 text-lg font-bold"><Icon name="description" className="text-primary" />Details</h2>
      {editable ? (
        <form onSubmit={onSubmit} className="space-y-4">
          {error && <p role="alert" className="rounded-sm border border-danger bg-danger-soft px-3 py-2 text-danger">{error}</p>}
          <div>
            <label htmlFor="lesson-title" className={labelClass}>Title</label>
            <input id="lesson-title" value={title} onChange={(e) => { setTitle(e.target.value); setSaved(''); }} maxLength={200} required className={inputClass} />
          </div>
          <div>
            <label htmlFor="lesson-summary" className={labelClass}>Summary</label>
            <textarea id="lesson-summary" value={summary} onChange={(e) => { setSummary(e.target.value); setSaved(''); }} maxLength={2000} rows={4} className={inputClass} />
            <p className="mt-1 text-xs text-ink-soft">What learners will get from this lesson. Up to 2000 characters.</p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button type="submit" disabled={busy} className={primaryButton}>{busy ? 'Saving…' : 'Save details'}</button>
            <span role="status" className="text-sm font-semibold text-success">{saved}</span>
            {dirty && <span className="text-sm text-ink-soft">You have unsaved changes.</span>}
          </div>
        </form>
      ) : (
        <div className="space-y-3">
          <p className="rounded-sm border border-line bg-surface-low px-3 py-2 text-ink-soft">
            This version is {WORDS[version.status].toLowerCase()}. Start a new draft to change it.
          </p>
          <dl className="space-y-3">
            <div><dt className="text-sm font-semibold">Title</dt><dd className="break-words">{version.title}</dd></div>
            <div><dt className="text-sm font-semibold">Summary</dt><dd className="whitespace-pre-line break-words">{version.summary || 'No summary.'}</dd></div>
          </dl>
        </div>
      )}
    </section>
  );
}

const TABS = [{ id: 'edit', label: 'Edit' }, { id: 'preview', label: 'Preview' }];

function Tabs({ tab, onTab }) {
  function onKey(event) {
    const at = TABS.findIndex((t) => t.id === tab);
    const target = { ArrowRight: (at + 1) % TABS.length, ArrowLeft: (at - 1 + TABS.length) % TABS.length, Home: 0, End: TABS.length - 1 }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    const next = TABS[target].id;
    onTab(next);
    document.getElementById(`tab-${next}`)?.focus();
  }
  return (
    <div role="tablist" aria-label="Lesson sections" className="mb-5 flex gap-1 border-b border-line">
      {TABS.map((t) => (
        <button
          key={t.id}
          id={`tab-${t.id}`}
          type="button"
          role="tab"
          aria-selected={tab === t.id}
          aria-controls={`panel-${t.id}`}
          tabIndex={tab === t.id ? 0 : -1}
          onClick={() => onTab(t.id)}
          onKeyDown={onKey}
          className={`-mb-px rounded-t-sm border-b-2 px-4 py-2 font-semibold ${tab === t.id ? 'border-primary text-primary' : 'border-transparent text-ink-soft hover:text-ink'}`}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

export default function LessonEditor() {
  const { lessonId } = useParams();
  const { user } = useAuth();
  const allowed = user.role === 'admin' || user.role === 'team_lead';
  const [search, setSearch] = useSearchParams();
  const [lesson, setLesson] = useState(null);
  const [course, setCourse] = useState(null);
  const [version, setVersion] = useState(null); // the version on screen; it stays while the next one loads
  const [error, setError] = useState('');
  const [versionError, setVersionError] = useState('');
  const [switchError, setSwitchError] = useState('');
  const [denied, setDenied] = useState(false);
  const [tab, setTab] = useState('edit');
  const [guards, setGuards] = useState({}); // details / transcript: unsaved edits; upload: a video is being sent
  const [pendingSwitch, setPendingSwitch] = useState(null);
  const [done, setDone] = useState(''); // "Version N deleted", announced in the status region
  const titleRef = useRef(null);
  const focusVersion = useRef(null); // id of the version whose heading takes focus when it appears
  const lessonSeq = useRef(0);
  const versionSeq = useRef(0);
  const shownId = useRef(null);

  const selectedId = lesson ? pickVersion(lesson, search.get('version')) : null;
  const setGuard = useCallback((key, value) => setGuards((g) => (g[key] === value ? g : { ...g, [key]: value })), []);
  const unsaved = !!(guards.details || guards.transcript || guards.captions || guards.quiz || guards.checkpoints);
  const uploading = !!guards.upload;
  const [blockNotice, setBlockNotice] = useState('');
  const guardsRef = useRef({});
  guardsRef.current = { unsaved, uploading };
  const queryRef = useRef(search.get('version')); // the ?version= value this page itself set last
  useEffect(() => { if (!uploading) setBlockNotice(''); }, [uploading]);
  const switching = !!version && version.id !== selectedId;

  const loadLesson = useCallback(async () => {
    const mine = ++lessonSeq.current;
    try {
      const { lesson: result } = await api(`/lessons/${lessonId}`);
      if (mine !== lessonSeq.current) return undefined;
      setLesson(result);
      setError('');
      return result;
    } catch (err) {
      if (mine !== lessonSeq.current) return undefined;
      // Another team's lesson and a missing one look the same to a lead.
      if (err instanceof ApiError && [403, 404].includes(err.status)) setDenied(true);
      else setError(err.message);
    }
  }, [lessonId]);

  const loadVersion = useCallback(async (versionId) => {
    if (!versionId) return;
    const mine = ++versionSeq.current;
    try {
      const { version: result } = await api(`/lessons/${lessonId}/versions/${versionId}`);
      if (mine !== versionSeq.current) return;
      shownId.current = result.id;
      setVersion(result);
      setVersionError('');
      setSwitchError('');
    } catch (err) {
      if (mine !== versionSeq.current) return;
      if (err instanceof ApiError && [403, 404].includes(err.status)) { setDenied(true); return; }
      if (shownId.current) {
        // A version is on screen: keep it, say what failed and put the Version select back on it.
        setSwitchError(err.message);
        queryRef.current = String(shownId.current);
        setSearch({ version: String(shownId.current) }, { replace: true });
      } else setVersionError(err.message);
    }
  }, [lessonId, setSearch]);

  useEffect(() => {
    setLesson(null);
    setCourse(null);
    setVersion(null);
    shownId.current = null;
    queryRef.current = new URLSearchParams(window.location.search).get('version');
    setDenied(false);
    setError('');
    setGuards({});
    setPendingSwitch(null);
    setBlockNotice('');
    setDone('');
    focusVersion.current = null;
    if (allowed) loadLesson();
    return () => { lessonSeq.current += 1; versionSeq.current += 1; };
  }, [allowed, loadLesson]);

  // The breadcrumb needs the course name; if that call fails the page still works.
  useEffect(() => {
    if (!lesson?.courseId) return undefined;
    let cancelled = false;
    api(`/courses/${lesson.courseId}`).then((r) => { if (!cancelled) setCourse(r.course); }).catch(() => {});
    return () => { cancelled = true; };
  }, [lesson?.courseId]);

  // Not while the previous lesson is still in state right after a change of lesson: its version id would answer 404 here.
  const lessonIsCurrent = String(lesson?.id) === String(lessonId);
  useEffect(() => { if (selectedId && lessonIsCurrent) loadVersion(selectedId); }, [selectedId, lessonIsCurrent, loadVersion]);

  const refresh = useCallback(() => Promise.all([loadLesson(), loadVersion(selectedId)]), [loadLesson, loadVersion, selectedId]);
  const reloadVersionOnly = useCallback(() => loadVersion(selectedId), [loadVersion, selectedId]);
  const select = useCallback((id) => {
    queryRef.current = id ? String(id) : null;
    setSearch(id ? { version: String(id) } : {}, { replace: false });
  }, [setSearch]);
  // Anything that moves away from this version (Version select, "open it", Start a new draft, browser back/forward):
  // refused while a video upload runs; asks first when there are unsaved edits; otherwise runs at once.
  const guarded = useCallback((run) => {
    if (guardsRef.current.uploading) { setBlockNotice(UPLOAD_REASON); return; }
    setBlockNotice('');
    if (guardsRef.current.unsaved) setPendingSwitch({ run });
    else run();
  }, []);
  const requestSelect = useCallback((id) => {
    if (String(id) === String(selectedId)) return;
    guarded(() => select(id));
  }, [selectedId, guarded, select]);

  // Browser back/forward changes ?version= without going through requestSelect (useBlocker needs a data router, which this
  // app does not use). While an upload runs or edits are unsaved, put the previous value back and ask / explain instead.
  const wantedQuery = search.get('version');
  useEffect(() => {
    if (wantedQuery === queryRef.current) return;
    const { unsaved: dirty, uploading: busy } = guardsRef.current;
    if (!dirty && !busy) { queryRef.current = wantedQuery; return; }
    const keep = queryRef.current;
    setSearch(keep ? { version: keep } : {}, { replace: true });
    if (busy) setBlockNotice(UPLOAD_REASON);
    else setPendingSwitch({ run: () => select(wantedQuery) });
  }, [wantedQuery, setSearch, select]);

  // After a version is deleted: reload the lesson and pick the version to show. A deleted archived version leaves the
  // published version on screen (else the newest remaining); a deleted draft leaves the page's usual choice.
  const afterRemoved = useCallback(async ({ message = '', selectPublished = false } = {}) => {
    setLesson(null); // the old list still names the deleted version: nothing may be loaded from it
    setVersion(null);
    shownId.current = null;
    versionSeq.current += 1;
    queryRef.current = null;
    setSearch({}, { replace: true });
    setDone(message);
    const fresh = await loadLesson();
    if (!fresh) return;
    if (!selectPublished) { focusVersion.current = pickVersion(fresh, null); return; }
    const target = fresh.versions.find((v) => v.id === fresh.publishedVersionId)
      ?? [...fresh.versions].sort((a, b) => b.versionNo - a.versionNo)[0];
    if (target) {
      focusVersion.current = target.id;
      queryRef.current = String(target.id);
      setSearch({ version: String(target.id) }, { replace: true });
    }
  }, [loadLesson, setSearch]);

  // After a deletion, focus goes to the lesson heading once the version chosen above is on screen.
  useEffect(() => {
    if (!version || version.id !== focusVersion.current) return;
    focusVersion.current = null;
    titleRef.current?.focus();
  }, [version]);

  // "Version N deleted" goes away at the next thing the person does: any click or typing, or browser back/forward.
  useEffect(() => {
    if (!done) return undefined;
    const clear = () => setDone('');
    const events = ['click', 'input', 'popstate'];
    events.forEach((name) => window.addEventListener(name, clear, true));
    return () => events.forEach((name) => window.removeEventListener(name, clear, true));
  }, [done]);

  // One status region for the whole page, rendered in every state below so it is still there while the lesson reloads.
  const live = <p role="status" className={done ? 'mb-3 flex items-center gap-2 font-semibold text-success' : 'sr-only'}>{done}</p>;
  if (!allowed || denied) return <NoAccess />;
  if (error && !lesson) return <ErrorState message={error} onRetry={() => { setError(''); loadLesson(); }} />;
  if (!lesson) return <>{live}<Loading label="Loading lesson…" /></>;
  if (versionError && !version) return <ErrorState message={versionError} onRetry={() => { setVersionError(''); loadVersion(selectedId); }} />;
  if (!version) return <>{live}<Loading label="Loading lesson…" /></>;

  const courseTitle = course?.title ?? 'Course';
  const unsavedNames = [guards.details && 'the details', guards.transcript && 'the transcript', guards.captions && 'screenshot captions or descriptions', guards.quiz && 'the quiz', guards.checkpoints && 'a checkpoint'].filter(Boolean);

  return (
    <>
      {live}
      <nav aria-label="Breadcrumb" className="mb-3 flex flex-wrap items-center gap-1 text-sm text-ink-soft">
        <Link to="/manage" className="font-semibold text-primary underline-offset-2 hover:underline">Media Hub</Link>
        <Icon name="chevron_right" className="!text-base" />
        <Link to={`/manage/courses/${lesson.courseId}`} className="min-w-0 truncate font-semibold text-primary underline-offset-2 hover:underline">{courseTitle}</Link>
        <Icon name="chevron_right" className="!text-base" />
        <span aria-current="page" className="min-w-0 truncate">Lesson</span>
      </nav>

      <div className="mb-5 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 max-w-3xl">
          <h1 ref={titleRef} tabIndex={-1} className="break-words text-3xl font-bold tracking-tight">{version.title || 'Untitled lesson'}</h1>
          <p className="mt-2 flex flex-wrap items-center gap-2 text-ink-soft">
            <span>Version {version.versionNo}</span>
            <KindWord kind={lesson.kind} />
            <StatusWord status={version.status} />
            {lesson.publishedVersionId && lesson.publishedVersionId !== version.id && <span className="text-xs">Learners see a different version.</span>}
          </p>
        </div>
        <div className="max-w-xs">
          <label htmlFor="version-select" className={labelClass}>Version</label>
          <select
            id="version-select"
            value={selectedId}
            onChange={(e) => requestSelect(e.target.value)}
            disabled={uploading}
            aria-describedby="version-note"
            className={`${inputClass} min-w-[11rem]`}
          >
            {lesson.versions.map((v) => <option key={v.id} value={v.id}>Version {v.versionNo}, {WORDS[v.status]}</option>)}
          </select>
          <p id="version-note" role="status" className="mt-1 min-h-4 text-xs text-ink-soft">
            {uploading ? UPLOAD_REASON : switching ? 'Loading version…' : ''}
          </p>
        </div>
      </div>
      {blockNotice && <p role="alert" className="mb-4 rounded-sm border border-amber-200 bg-amber-50 px-3 py-2 font-semibold text-amber-800">{blockNotice} Wait for it to finish, then try again.</p>}
      {switchError && <p role="alert" className="mb-4 rounded-sm border border-danger bg-danger-soft px-3 py-2 text-danger">Could not open that version: {switchError}</p>}

      <Tabs tab={tab} onTab={setTab} />

      {/* While the next version loads the current one stays on screen, but cannot be used (inert), so nothing acts on the wrong version. */}
      <div aria-busy={switching} inert={switching} className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-6">
          {/* The edit panel stays mounted (hidden) on the Preview tab, so a running video upload is not cut off. */}
          <div role="tabpanel" id="panel-edit" aria-labelledby="tab-edit" tabIndex={0} hidden={tab !== 'edit'} className="space-y-6">
            <DetailsCard key={version.id} lessonId={lesson.id} version={version} onChanged={reloadVersionOnly} onGuard={setGuard} />
            <KindControl lesson={lesson} version={version} onChanged={refresh} onDenied={() => setDenied(true)} />
            {lesson.kind === 'sop' ? (
              <SopPanel key={`sop-${version.id}`} version={version} onChanged={reloadVersionOnly} />
            ) : (
              <>
                <VideoPanel key={`video-${version.id}`} version={version} onChanged={reloadVersionOnly} onGuard={setGuard} />
                <TranscriptPanel key={`transcript-${version.id}`} version={version} onChanged={reloadVersionOnly} onGuard={setGuard} />
              </>
            )}
            <MaterialsPanel key={`materials-${version.id}`} version={version} onChanged={reloadVersionOnly} onGuard={setGuard} />
            <QuizPanel key={`quiz-${version.id}-${version.status}`} version={version} onChanged={reloadVersionOnly} onGuard={setGuard} />
            {lesson.kind !== 'sop' && (
              <CheckpointPanel key={`checkpoints-${version.id}-${version.status}`} version={version} onChanged={reloadVersionOnly} onGuard={setGuard} />
            )}
          </div>
          <div role="tabpanel" id="panel-preview" aria-labelledby="tab-preview" tabIndex={0} hidden={tab !== 'preview'}>
            {tab === 'preview' && <LessonPreview lesson={lesson} version={version} />}
          </div>
        </div>
        <div className="min-w-0 lg:sticky lg:top-4">
          <PublishBar lesson={lesson} version={version} detailsUnsaved={!!guards.details} quizUnsaved={!!guards.quiz} checkpointsUnsaved={!!guards.checkpoints} onChanged={refresh} onSelect={select} onOpen={requestSelect} onGuarded={guarded} onRemoved={afterRemoved} />
        </div>
      </div>

      {pendingSwitch && (
        <ConfirmDialog
          title="Discard unsaved changes?"
          confirmLabel="Discard changes and continue"
          busyLabel="Working…"
          onConfirm={() => { const { run } = pendingSwitch; setPendingSwitch(null); run(); }}
          onClose={() => setPendingSwitch(null)}
        >
          <p>You have changes that are not saved in {unsavedNames.length ? unsavedNames.join(' and ') : 'this version'}. Continuing discards them.</p>
        </ConfirmDialog>
      )}
    </>
  );
}
