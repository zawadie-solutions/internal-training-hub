import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import FormError from '../FormError.jsx';
import Icon from '../Icon.jsx';
import { ErrorState, Loading } from '../States.jsx';
import { card, smallButton, smallPrimaryButton } from '../ui.js';
import { WATCH_MORE } from './useCoach.js';

const SOURCE_ICONS = { video: 'play_circle', sop: 'description', screenshot: 'image' };
const when = (iso) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const amberBox = 'rounded-sm border border-amber-200 bg-amber-50 px-3 py-2 text-amber-800';
const initials = (name) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');

/** Where an answer came from. Each one goes to that place on this page: a video time, an SOP page, a screenshot. */
function Sources({ sources, onSource }) {
  const [note, setNote] = useState('');
  if (!sources.length) return null;
  return (
    <div>
      <p className="sr-only">Sources</p>
      <ul className="flex flex-wrap gap-1.5">
        {sources.map((s) => (
          <li key={s.id} className="min-w-0 max-w-full">
            <button type="button" onClick={() => setNote(onSource(s.link) ?? '')}
              className="inline-flex max-w-full items-center gap-1 rounded-sm border border-line bg-surface-low px-2 py-1 text-left text-xs font-semibold text-ink hover:border-primary">
              <Icon name={SOURCE_ICONS[s.type] ?? 'link'} className="!text-sm shrink-0 text-primary" />
              <span className="min-w-0 break-words">{s.label}</span>
            </button>
          </li>
        ))}
      </ul>
      {note && <p role="status" className="mt-1 text-sm text-ink-soft">{note}</p>}
    </div>
  );
}

/** The team lead's reply to an escalated question, as a card of its own. */
function LeadReply({ escalation }) {
  // repliedBy is { name } once a named person has replied (D5); otherwise the card says "Your team lead".
  const lead = typeof escalation.repliedBy?.name === 'string' && escalation.repliedBy.name.trim() ? escalation.repliedBy.name.trim() : null;
  const name = lead ?? 'Your team lead';
  return (
    <div className="w-full space-y-1 rounded-md border border-line bg-surface-low p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex min-w-0 items-center gap-2 text-sm font-semibold">
          <span aria-hidden="true" className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-ink text-[11px] font-bold text-white">
            {lead ? initials(lead) : <Icon name="person" className="!text-sm" />}
          </span>
          <span className="min-w-0 break-words">{name}{lead ? ' · Team lead' : ''}</span>
        </p>
        {escalation.repliedAt && <p className="text-xs text-ink-soft"><span className="sr-only">Replied </span><time dateTime={escalation.repliedAt}>{when(escalation.repliedAt)}</time></p>}
      </div>
      <p className="whitespace-pre-wrap break-words">{escalation.reply}</p>
    </div>
  );
}

/** Sending a question the lesson does not cover to the team lead (FR-AI-05), after the learner confirms; then its state. */
function Escalation({ message, onEscalate }) {
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const askButton = useRef(null);
  const sendButton = useRef(null);
  const sentNote = useRef(null);
  const justSent = useRef(false);
  const { escalation } = message;

  useEffect(() => { if (confirming) sendButton.current?.focus(); }, [confirming]);
  useEffect(() => { if (escalation && justSent.current) { justSent.current = false; sentNote.current?.focus(); } }, [escalation]);

  function cancel() {
    if (sending) return;
    setConfirming(false);
    setError('');
    setTimeout(() => askButton.current?.focus());
  }

  async function send() {
    if (sending) return;
    setSending(true);
    setError('');
    const problem = await onEscalate(message.id);
    setSending(false);
    if (problem) { setError(problem); return; }
    justSent.current = true;
    setConfirming(false);
  }

  if (escalation) {
    const { status, reply } = escalation;
    return (
      <div ref={sentNote} tabIndex={-1} className="space-y-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary">
        {status === 'open' && (
          <p className="flex items-start gap-1.5 text-sm font-semibold"><Icon name="schedule_send" className="!text-base shrink-0 text-ink-soft" />Sent to your team lead. Waiting for a reply; you will get an email when it comes.</p>
        )}
        {reply && <LeadReply escalation={escalation} />}
        {status === 'closed' && <p className="text-sm text-ink-soft">{reply ? 'This question is closed.' : 'Your team lead closed this question without a reply.'}</p>}
      </div>
    );
  }
  if (!message.canEscalate) return null;
  return (
    <div className="space-y-2">
      {!confirming ? (
        <>
          <p className="text-sm">Your team lead can answer what the lesson does not cover.</p>
          <button ref={askButton} type="button" className={smallPrimaryButton} onClick={() => setConfirming(true)}>
            <Icon name="support_agent" className="!text-base" />Ask my team lead
          </button>
        </>
      ) : (
        // Escape cancels, as in a dialog.
        <div role="group" aria-label="Send to your team lead" className="space-y-2"
          onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); } }}>
          <p className="text-sm">Send this question and the coach&apos;s answer to your team lead? They will see your name and email.</p>
          <FormError>{error}</FormError>
          <div className="flex flex-wrap gap-2">
            <button ref={sendButton} type="button" className={smallPrimaryButton} aria-disabled={sending || undefined} onClick={send}>
              {sending ? 'Sending…' : 'Send to team lead'}
            </button>
            <button type="button" className={smallButton} onClick={cancel}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}

function Message({ message, onSource, onEscalate }) {
  const time = <time dateTime={message.createdAt}>{when(message.createdAt)}</time>;
  if (message.role === 'learner') {
    return (
      <div className="flex flex-col items-end gap-1">
        <p className="sr-only">You asked</p>
        <p className="max-w-[90%] whitespace-pre-wrap break-words rounded-md rounded-tr-sm bg-surface-high px-3 py-2">{message.text}</p>
        <p className="text-xs text-ink-soft">{time}</p>
      </div>
    );
  }
  // The answer is in a part of the video not watched yet (D2): a neutral notice, never the answer, never escalated.
  if (message.reason === 'watch_more') {
    return (
      <div className="flex items-start gap-2 rounded-md border border-line bg-surface-low p-3">
        <Icon name="visibility" className="mt-0.5 shrink-0 text-ink-soft" />
        <div className="min-w-0">
          <p className="sr-only">Coach</p>
          <p className="break-words">{WATCH_MORE}</p>
          <p className="mt-1 text-xs text-ink-soft">{time}</p>
        </div>
      </div>
    );
  }
  const notCovered = message.reason === 'not_covered' || (message.reason == null && message.covered === false);
  return (
    <div className="flex flex-col gap-2 rounded-md rounded-tl-sm border border-line bg-surface p-3">
      <p className="text-xs font-bold text-ink-soft">Coach <span className="font-normal">· {time}</span></p>
      {notCovered && <p><span className="inline-block rounded-sm border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-800">Not covered by this lesson</span></p>}
      {/* Plain text: React escapes it. */}
      <p className="whitespace-pre-wrap break-words">{message.text}</p>
      <Sources sources={message.sources ?? []} onSource={onSource} />
      <Escalation message={message} onEscalate={onEscalate} />
    </div>
  );
}

/**
 * What the coach can answer from yet (D2), above the question box. `watchedPercent` is the page's own figure, which
 * follows the player between loads of the coach; it is preferred to the one the coach was loaded with.
 */
function ScopeHint({ scope, watchedPercent }) {
  if (scope?.kind === 'sop' && !scope.read) {
    return (
      <p className="flex items-start gap-1.5 rounded-sm border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
        <Icon name="menu_book" className="!text-base mt-0.5 shrink-0 text-amber-600" />
        The coach answers once you have read the SOP and marked it as read.
      </p>
    );
  }
  if (scope?.kind === 'video') {
    const percent = typeof watchedPercent === 'number' ? Math.max(watchedPercent, scope.watchedPercent ?? 0) : scope.watchedPercent;
    return (
      <p className="flex items-start gap-1.5 text-xs text-ink-soft">
        <Icon name="info" className="!text-sm mt-px shrink-0" />
        The coach answers from the part of the video you have watched so far{typeof percent === 'number' ? ` (${Math.min(percent, 100)}%)` : ''}, and the screenshots.
      </p>
    );
  }
  return null;
}

/**
 * The lesson coach (C3, C4, D2; FR-AI-04, FR-AI-05): the person's own questions and answers on this lesson, what is
 * left of today's requests, and the question box at the bottom. `coach` is useCoach's result; `onSource(link)` goes to
 * a source on the page and returns what to tell the person when it is not there. `lessonLabel` names the lesson in the
 * header chip; `watchedPercent` (video lessons) is how much the page knows has been watched. Renders nothing while the coach is hidden.
 */
export default function CoachPanel({ coach, onSource, sticky = false, lessonLabel, watchedPercent }) {
  const { state, reload, draft, setDraft, ask, asking, problem, said, escalate } = coach;
  const box = useRef(null);
  const history = useRef(null);
  const ids = useId();
  const count = state.phase === 'ok' ? state.messages.length : 0;

  // New messages are shown at the bottom of the conversation (only it scrolls, never the page).
  useLayoutEffect(() => {
    if (history.current) history.current.scrollTop = history.current.scrollHeight;
  }, [count]);

  if (state.phase === 'hidden') return null;

  const frame = `${card} flex min-w-0 flex-col overflow-hidden !p-0 ${sticky ? 'lg:sticky lg:top-20 lg:max-h-[calc(100vh-6rem)]' : ''}`;
  const heading = (
    <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-4 py-3">
      <div className="flex items-center gap-2">
        <span aria-hidden="true" className="flex h-8 w-8 items-center justify-center rounded-sm bg-primary-fill text-white">
          <Icon name="smart_toy" className="!text-lg" />
        </span>
        <div>
          <h2 id={`${ids}-title`} className="font-bold leading-tight">AI Coach</h2>
          <p className="text-xs text-ink-soft">Lesson assistant</p>
        </div>
      </div>
      {lessonLabel && <span className="shrink-0 rounded-full border border-line bg-surface-low px-2.5 py-0.5 text-xs font-semibold text-ink-soft">{lessonLabel}</span>}
    </div>
  );

  if (state.phase === 'loading') return <section aria-labelledby={`${ids}-title`} className={frame}>{heading}<div className="p-4"><Loading label="Loading the coach…" /></div></section>;
  if (state.phase === 'error') {
    return <section aria-labelledby={`${ids}-title`} className={frame}>{heading}<div className="p-4"><ErrorState message={state.message} onRetry={reload} /></div></section>;
  }

  const { coach: settings, messages } = state;
  const max = settings.questionMaxChars;
  const used = settings.remaining <= 0;
  const blocked = asking || used;

  async function onSubmit(event) {
    event.preventDefault();
    if (blocked) return;
    if (await ask()) box.current?.focus();
  }

  return (
    <section aria-labelledby={`${ids}-title`} className={frame}>
      {heading}
      <div className="shrink-0 space-y-1 border-b border-line px-4 py-3 text-xs text-ink-soft">
        <p>Answers come only from this lesson&apos;s material. Only you can see this conversation, unless you send a question to your team lead.</p>
        {settings.mode === 'leads' && <p>Trial: the coach is open to team leads and admins only for now.</p>}
      </div>

      {messages.length === 0 ? (
        <p className="m-4 rounded-sm border border-dashed border-line p-3 text-ink-soft">No questions yet. Ask about anything in this lesson.</p>
      ) : (
        // Focusable, so that the keyboard can scroll the conversation.
        <div ref={history} tabIndex={0} role="region" aria-label="Your conversation with the coach"
          className="max-h-[28rem] min-h-0 overflow-y-auto p-4 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary lg:max-h-none lg:flex-1">
          <ol className="space-y-4">
            {messages.map((m) => <li key={m.id}><Message message={m} onSource={onSource} onEscalate={escalate} /></li>)}
          </ol>
        </div>
      )}

      <form onSubmit={onSubmit} noValidate className="space-y-2 border-t border-line p-4">
        <ScopeHint scope={settings.scope} watchedPercent={watchedPercent} />
        {problem?.kind === 'error' && <FormError>{problem.message}</FormError>}
        {problem && problem.kind !== 'error' && (
          <div role="alert" className={amberBox}>
            <p className="font-bold text-amber-900">
              {problem.kind === 'limit' ? 'No questions left today' : problem.kind === 'read_first' ? 'Read the SOP first' : 'The coach cannot answer right now'}
            </p>
            <p className="break-words">{problem.message} Your question is still in the box.</p>
          </div>
        )}
        <div className="flex items-end gap-2">
          <label htmlFor={`${ids}-question`} className="sr-only">Ask about this lesson</label>
          <textarea id={`${ids}-question`} ref={box} rows={2} maxLength={max} value={draft} readOnly={asking}
            placeholder="Ask about this lesson…" aria-describedby={`${ids}-help ${ids}-left`}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) onSubmit(e); }}
            className="min-w-0 flex-1 resize-y rounded-sm border border-line bg-surface-low px-3 py-2 text-ink placeholder:text-ink-soft" />
          <button type="submit" aria-disabled={blocked || undefined} aria-label={asking ? 'Asking…' : 'Send question'}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-sm bg-primary-fill text-white hover:bg-primary aria-disabled:cursor-not-allowed aria-disabled:opacity-70">
            <Icon name={asking ? 'progress_activity' : 'send'} className={`!text-lg ${asking ? 'animate-spin' : ''}`} />
          </button>
        </div>
        <div className="flex flex-wrap justify-between gap-x-3 gap-y-1 text-xs text-ink-soft">
          <p id={`${ids}-help`}>Up to {max.toLocaleString('en-GB')} characters ({draft.length.toLocaleString('en-GB')} used). Ctrl+Enter sends.</p>
          <p id={`${ids}-left`} className="font-semibold text-ink">
            {used
              ? `You have used today's ${settings.dailyLimit} questions. You can ask again after midnight (UTC).`
              : `${settings.remaining} of ${settings.dailyLimit} questions left today`}
          </p>
        </div>
      </form>
      {/* Always in the page, so that screen readers hear new answers when they arrive. */}
      <p role="status" className="sr-only">{said}</p>
    </section>
  );
}
