import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import FormError from '../FormError.jsx';
import Icon from '../Icon.jsx';
import { ErrorState, Loading } from '../States.jsx';
import { card, inputClass, primaryButton, smallButton } from '../ui.js';

const SOURCE_ICONS = { video: 'play_circle', sop: 'description', screenshot: 'image' };
const when = (iso) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const amberBox = 'rounded-sm border border-amber-200 bg-amber-50 px-3 py-2 text-amber-800';

/** Where an answer came from. Each one goes to that place on this page: a video time, an SOP page, a screenshot. */
function Sources({ sources, onSource }) {
  const [note, setNote] = useState('');
  if (!sources.length) return null;
  return (
    <div className="mt-2">
      <p className="text-xs font-bold text-ink-soft">Sources</p>
      <ul className="mt-1 flex flex-wrap gap-2">
        {sources.map((s) => (
          <li key={s.id} className="min-w-0 max-w-full">
            <button type="button" className={`${smallButton} max-w-full text-left`} onClick={() => setNote(onSource(s.link) ?? '')}>
              <Icon name={SOURCE_ICONS[s.type] ?? 'link'} className="!text-base shrink-0" />
              <span className="min-w-0 break-words">{s.label}</span>
            </button>
          </li>
        ))}
      </ul>
      {note && <p role="status" className="mt-1 text-sm text-ink-soft">{note}</p>}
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
    const { status, reply, repliedAt } = escalation;
    return (
      <div ref={sentNote} tabIndex={-1} className="mt-3 space-y-2 border-t border-line pt-3 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary">
        {status === 'open' && <p className="font-semibold">Sent to your team lead. Waiting for a reply; you will get an email when it comes.</p>}
        {reply && (
          <div>
            <p className="font-semibold">Your team lead replied{repliedAt ? ` on ${when(repliedAt)}` : ''}:</p>
            <p className="mt-1 whitespace-pre-wrap break-words rounded-sm border border-line bg-surface p-3">{reply}</p>
          </div>
        )}
        {status === 'closed' && <p className="text-ink-soft">{reply ? 'This question is closed.' : 'Your team lead closed this question without a reply.'}</p>}
      </div>
    );
  }
  if (!message.canEscalate) return null;
  return (
    <div className="mt-3 space-y-2 border-t border-line pt-3">
      {!confirming ? (
        <>
          <p>Your team lead can answer what the lesson does not cover.</p>
          <button ref={askButton} type="button" className={smallButton} onClick={() => setConfirming(true)}>
            <Icon name="forward_to_inbox" className="!text-base" />Ask your team lead
          </button>
        </>
      ) : (
        // Escape cancels, as in a dialog.
        <div role="group" aria-label="Send to your team lead" className="space-y-2"
          onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); } }}>
          <p>Send this question and the coach&apos;s answer to your team lead? They will see your name and email.</p>
          <FormError>{error}</FormError>
          <div className="flex flex-wrap gap-2">
            <button ref={sendButton} type="button" className={smallButton} aria-disabled={sending || undefined} onClick={send}>
              {sending ? 'Sending…' : 'Send to team lead'}
            </button>
            <button type="button" className={smallButton} onClick={cancel}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function Message({ message, onSource, onEscalate }) {
  if (message.role === 'learner') {
    return (
      <div className="ml-6 rounded-md bg-surface-high p-3">
        <p className="text-xs font-bold text-ink-soft">You <span className="font-normal">· <time dateTime={message.createdAt}>{when(message.createdAt)}</time></span></p>
        <p className="mt-1 whitespace-pre-wrap break-words">{message.text}</p>
      </div>
    );
  }
  return (
    <div className="mr-6 rounded-md border border-line bg-surface-low p-3">
      <p className="text-xs font-bold text-ink-soft">Coach <span className="font-normal">· <time dateTime={message.createdAt}>{when(message.createdAt)}</time></span></p>
      {!message.covered && <p className="mt-1"><span className="inline-block rounded-sm border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-800">Not covered by this lesson</span></p>}
      {/* Plain text: React escapes it. */}
      <p className="mt-1 whitespace-pre-wrap break-words">{message.text}</p>
      <Sources sources={message.sources ?? []} onSource={onSource} />
      <Escalation message={message} onEscalate={onEscalate} />
    </div>
  );
}

/**
 * The lesson coach (C3, C4; FR-AI-04, FR-AI-05): the person's own questions and answers on this lesson, what is left of
 * today's requests, and the question box. `coach` is useCoach's result; `onSource(link)` goes to a source on the page
 * and returns false when it is not there. Render nothing while the coach is hidden.
 */
export default function CoachPanel({ coach, onSource, sticky = false }) {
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

  const frame = `${card} flex min-w-0 flex-col gap-3 ${sticky ? 'lg:sticky lg:top-20 lg:max-h-[calc(100vh-6rem)]' : ''}`;
  const heading = (
    <div className="flex items-center gap-2">
      <Icon name="smart_toy" className="text-primary" />
      <h2 id={`${ids}-title`} className="text-lg font-bold">Lesson coach</h2>
    </div>
  );

  if (state.phase === 'loading') return <section aria-labelledby={`${ids}-title`} className={frame}>{heading}<Loading label="Loading the coach…" /></section>;
  if (state.phase === 'error') {
    return <section aria-labelledby={`${ids}-title`} className={frame}>{heading}<ErrorState message={state.message} onRetry={reload} /></section>;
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
      <div>
        {heading}
        <p className="mt-1 text-sm text-ink-soft">Answers come only from this lesson&apos;s material. Only you can see this conversation, unless you send a question to your team lead.</p>
        {settings.mode === 'leads' && <p className="mt-1 text-sm text-ink-soft">Trial: the coach is open to team leads and admins only for now.</p>}
      </div>

      {messages.length === 0 ? (
        <p className="rounded-sm border border-dashed border-line p-3 text-ink-soft">No questions yet. Ask about anything in this lesson.</p>
      ) : (
        // Focusable, so that the keyboard can scroll the conversation.
        <div ref={history} tabIndex={0} role="region" aria-label="Your conversation with the coach"
          className="max-h-[28rem] min-h-0 overflow-y-auto rounded-sm lg:max-h-none lg:flex-1">
          <ol className="space-y-3">
            {messages.map((m) => <li key={m.id}><Message message={m} onSource={onSource} onEscalate={escalate} /></li>)}
          </ol>
        </div>
      )}

      <form onSubmit={onSubmit} noValidate className="space-y-2 border-t border-line pt-3">
        <label htmlFor={`${ids}-question`} className="block font-semibold">Your question</label>
        <textarea id={`${ids}-question`} ref={box} rows={3} maxLength={max} value={draft} readOnly={asking}
          aria-describedby={`${ids}-help ${ids}-left`}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) onSubmit(e); }}
          className={`${inputClass} resize-y`} />
        <p id={`${ids}-help`} className="text-sm text-ink-soft">
          Up to {max.toLocaleString('en-GB')} characters ({draft.length.toLocaleString('en-GB')} used). Ctrl+Enter sends.
        </p>
        {problem?.kind === 'error' && <FormError>{problem.message}</FormError>}
        {problem && problem.kind !== 'error' && (
          <div role="alert" className={amberBox}>
            <p className="font-bold text-amber-900">{problem.kind === 'limit' ? 'No questions left today' : 'The coach cannot answer right now'}</p>
            <p className="break-words">{problem.message} Your question is still in the box.</p>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p id={`${ids}-left`} className="text-sm font-semibold">
            {used
              ? `You have used today's ${settings.dailyLimit} questions. You can ask again after midnight (UTC).`
              : `${settings.remaining} of ${settings.dailyLimit} questions left today`}
          </p>
          <button type="submit" aria-disabled={blocked || undefined} className={`${primaryButton} aria-disabled:cursor-not-allowed aria-disabled:opacity-70`}>
            {asking ? <><Icon name="progress_activity" className="animate-spin" />Asking…</> : <><Icon name="send" />Ask</>}
          </button>
        </div>
      </form>
      {/* Always in the page, so that screen readers hear new answers when they arrive. */}
      <p role="status" className="sr-only">{said}</p>
    </section>
  );
}
