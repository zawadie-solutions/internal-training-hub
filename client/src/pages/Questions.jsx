import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, ApiError } from '../api.js';
import { useAuth } from '../auth.jsx';
import Dialog from '../components/Dialog.jsx';
import FormError from '../components/FormError.jsx';
import Icon from '../components/Icon.jsx';
import { EmptyState, ErrorState, Loading, NoAccess } from '../components/States.jsx';
import Tabs from '../components/Tabs.jsx';
import { card, inputClass, labelClass, primaryButton, secondaryButton, smallButton } from '../components/ui.js';
import { setOpenQuestions } from '../openQuestions.js';

const TABS = [{ id: 'open', label: 'Open' }, { id: 'answered', label: 'Answered' }, { id: 'closed', label: 'Closed' }, { id: 'all', label: 'All' }];
const TEXT_MAX = 2000;
const STATUS_WORDS = { open: 'Open', answered: 'Answered', closed: 'Closed' };
const STATUS_STYLES = {
  open: 'bg-amber-50 border border-amber-200 text-amber-800',
  answered: 'bg-success-soft text-success',
  closed: 'bg-surface-low border border-line text-ink-soft',
};
const TYPE_WORDS = { uncovered: 'Not covered by the lesson', conflict: 'Material disagrees' };
const EMPTY = {
  open: 'Questions appear here when a learner sends one on from the lesson coach, or when the coach finds the material disagreeing with itself.',
  answered: 'Questions you or another lead replied to appear here.',
  closed: 'Closed questions appear here.',
  all: 'Questions appear here when a learner sends one on from the lesson coach, or when the coach finds the material disagreeing with itself.',
};
const when = (iso) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/**
 * Reply (to an open uncovered question) or close (with an optional note). `onDone(message)` after it worked;
 * `onStale(message)` when the question changed meanwhile (409) or is no longer there (404): the list is out of date.
 */
function ActDialog({ action, item, onClose, onDone, onStale }) {
  const reply = action === 'reply';
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function onSubmit(event) {
    event.preventDefault();
    if (busy) return;
    if (reply && !text.trim()) { setError('Write a reply.'); return; }
    setBusy(true);
    setError('');
    try {
      const body = reply ? { reply: text } : (text.trim() ? { note: text } : {});
      await api(`/escalations/${item.id}/${reply ? 'reply' : 'close'}`, { method: 'POST', body });
      onDone(reply ? 'Reply sent. The learner gets an email and sees it in the lesson coach.' : 'Question closed.');
    } catch (err) {
      if (err.status === 409 || err.status === 404) { onStale(err.message); return; }
      setBusy(false);
      setError(err.message);
    }
  }

  return (
    <Dialog title={reply ? 'Reply to the learner' : 'Close this question'} onClose={onClose}>
      <form onSubmit={onSubmit} noValidate className="space-y-4">
        <div>
          <p className="text-sm font-semibold">Question</p>
          <p className="mt-1 whitespace-pre-wrap break-words rounded-sm border border-line bg-surface-low p-3">{item.question}</p>
        </div>
        <div>
          <label htmlFor="act-text" className={labelClass}>{reply ? 'Your reply' : 'Note (optional, never shown to the learner)'}</label>
          <textarea id="act-text" rows={5} maxLength={TEXT_MAX} value={text} onChange={(e) => setText(e.target.value)}
            aria-describedby="act-help" className={`${inputClass} resize-y`} />
          <p id="act-help" className="mt-1 text-sm text-ink-soft">
            {reply ? 'The learner sees your reply in the lesson coach and by email. You can reply once. ' : 'Closing ends the question. '}
            Up to {TEXT_MAX.toLocaleString('en-GB')} characters ({text.length.toLocaleString('en-GB')} used).
          </p>
        </div>
        <FormError>{error}</FormError>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} className={secondaryButton}>Cancel</button>
          <button type="submit" aria-disabled={busy || undefined} className={`${primaryButton} aria-disabled:cursor-not-allowed aria-disabled:opacity-70`}>
            {busy ? 'Saving…' : reply ? 'Send reply' : 'Close question'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function Item({ item, onAct }) {
  const canReply = item.status === 'open' && item.type === 'uncovered';
  const canClose = item.status !== 'closed';
  return (
    <article aria-labelledby={`q-${item.id}`} className={`${card} min-w-0 space-y-3`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className={`inline-block rounded-sm px-2 py-0.5 text-xs font-semibold ${STATUS_STYLES[item.status]}`}>{STATUS_WORDS[item.status]}</span>
        <span className="inline-block rounded-sm border border-line px-2 py-0.5 text-xs font-semibold">{TYPE_WORDS[item.type]}</span>
        <span className="text-sm text-ink-soft"><time dateTime={item.createdAt}>{when(item.createdAt)}</time></span>
      </div>
      <h2 id={`q-${item.id}`} className="whitespace-pre-wrap break-words text-base font-bold">{item.question}</h2>
      <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[8rem_minmax(0,1fr)]">
        <dt className="text-ink-soft">Learner</dt>
        <dd className="min-w-0 break-words">
          {item.learner.name || item.learner.email}
          {item.learner.name && <span className="text-ink-soft"> ({item.learner.email})</span>}
          {item.learner.status !== 'active' && <span className="text-ink-soft"> · {item.learner.status === 'deactivated' ? 'Deactivated' : 'Invited'}</span>}
        </dd>
        <dt className="text-ink-soft">Lesson</dt>
        <dd className="min-w-0 break-words">
          {item.course.title}: <Link to={`/lessons/${item.lesson.id}`} className="font-semibold text-primary underline-offset-2 hover:underline">{item.lesson.title}</Link>
        </dd>
      </dl>
      {item.type === 'conflict' && (
        <p className="rounded-sm border border-amber-200 bg-amber-50 px-3 py-2 text-amber-800">
          The coach found that the lesson&apos;s material disagrees with itself (for example the SOP and the video or a screenshot) and followed the SOP. The learner was not told. Check the material, then close this with a note.
        </p>
      )}
      <details className="text-sm">
        <summary className="cursor-pointer font-semibold">What the coach answered</summary>
        <p className="mt-2 whitespace-pre-wrap break-words rounded-sm border border-line bg-surface-low p-3">{item.answer}</p>
      </details>
      {item.reply && (
        <div className="text-sm">
          <p className="font-semibold">Reply{item.repliedBy ? ` from ${item.repliedBy}` : ''}{item.repliedAt ? ` on ${when(item.repliedAt)}` : ''}</p>
          <p className="mt-1 whitespace-pre-wrap break-words rounded-sm border border-line bg-surface p-3">{item.reply}</p>
        </div>
      )}
      {item.status === 'closed' && (
        <div className="text-sm">
          <p className="font-semibold">Closed{item.closedBy ? ` by ${item.closedBy}` : ''}{item.closedAt ? ` on ${when(item.closedAt)}` : ''}</p>
          {item.note && <p className="mt-1 whitespace-pre-wrap break-words rounded-sm border border-line bg-surface p-3"><span className="sr-only">Note: </span>{item.note}</p>}
        </div>
      )}
      {(canReply || canClose) && (
        <div className="flex flex-wrap gap-2">
          {canReply && (
            <button type="button" className={smallButton} onClick={() => onAct('reply', item)}>
              <Icon name="reply" className="!text-base" />Reply<span className="sr-only">: {item.question.slice(0, 80)}</span>
            </button>
          )}
          {canClose && (
            <button type="button" className={smallButton} onClick={() => onAct('close', item)}>
              <Icon name="task_alt" className="!text-base" />Close<span className="sr-only">: {item.question.slice(0, 80)}</span>
            </button>
          )}
        </div>
      )}
    </article>
  );
}

/**
 * Questions learners sent on from the lesson coach, and conflicts the coach found (C4; FR-AI-05, FR-AI-06), for team
 * leads (their teams' courses) and admins (all). The emails to leads link here.
 */
export default function Questions() {
  const { user } = useAuth();
  const allowed = user.role === 'admin' || user.role === 'team_lead';
  const [params, setParams] = useSearchParams();
  const tab = TABS.some((t) => t.id === params.get('status')) ? params.get('status') : 'open';
  const [state, setState] = useState({ phase: 'loading' });
  const [acting, setActing] = useState(null);
  const [done, setDone] = useState('');
  const [stale, setStale] = useState(false);
  const doneRef = useRef(null);
  const seq = useRef(0);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    setState({ phase: 'loading' });
    try {
      const data = await api(`/escalations${tab === 'all' ? '' : `?status=${tab}`}`);
      if (mine !== seq.current) return;
      setOpenQuestions(data.openCount);
      setState({ phase: 'ok', items: data.escalations, openCount: data.openCount });
    } catch (err) {
      if (mine !== seq.current) return;
      if (err instanceof ApiError && (err.status === 403 || err.status === 404)) setState({ phase: 'denied' });
      else setState({ phase: 'error', message: err.message });
    }
  }, [tab]);
  useEffect(() => { if (allowed) load(); }, [allowed, load]);
  // Leaving the page (signing out included) drops an answer still on its way, so it cannot set the sidebar count.
  useEffect(() => () => { seq.current += 1; }, []);
  useEffect(() => { if (done) doneRef.current?.focus(); }, [done]);

  if (!allowed || state.phase === 'denied') return <NoAccess />;

  const onTab = (id) => {
    setDone('');
    setParams(id === 'open' ? {} : { status: id }, { replace: true });
  };
  const onDone = async (message, isStale = false) => {
    setActing(null);
    setStale(isStale);
    setDone(message);
    await load();
  };

  let body;
  if (state.phase === 'loading') body = <Loading label="Loading questions…" />;
  else if (state.phase === 'error') body = <ErrorState message={state.message} onRetry={load} />;
  else if (state.items.length === 0) body = <EmptyState title={tab === 'all' ? 'No questions' : `No ${tab} questions`} text={EMPTY[tab]} />;
  else {
    body = (
      <ul className="space-y-4">
        {state.items.map((item) => <li key={item.id}><Item item={item} onAct={(action, it) => { setDone(''); setActing({ action, item: it }); }} /></li>)}
      </ul>
    );
  }

  return (
    <>
      <div className="mb-6 max-w-2xl">
        <h1 className="text-3xl font-bold tracking-tight">Questions</h1>
        <p className="mt-1 text-ink-soft">
          Questions learners sent on from the lesson coach because the lesson did not cover them, and places where the coach found the material disagreeing with itself.
          {user.role === 'admin' ? ' You see every team.' : ' You see the courses of the teams you lead.'}
        </p>
        {state.phase === 'ok' && <p className="mt-2 font-semibold">{state.openCount === 1 ? '1 open question' : `${state.openCount} open questions`}</p>}
      </div>
      <p ref={doneRef} tabIndex={-1} role="status" className={done ? `mb-4 flex items-center gap-2 rounded-md p-3 font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-primary ${stale ? 'border border-amber-200 bg-amber-50 text-amber-800' : 'bg-success-soft text-success'}` : 'sr-only'}>
        {done && <><Icon name={stale ? 'warning' : 'check_circle'} className={stale ? 'text-amber-600' : ''} />{done}{stale && ' The list has been updated.'}</>}
      </p>
      <Tabs tabs={TABS} tab={tab} onTab={onTab} label="Show questions" />
      <div id={`panel-${tab}`} role="tabpanel" aria-labelledby={`tab-${tab}`}>{body}</div>
      {acting && <ActDialog action={acting.action} item={acting.item} onClose={() => setActing(null)} onDone={onDone} onStale={(message) => onDone(message, true)} />}
    </>
  );
}
