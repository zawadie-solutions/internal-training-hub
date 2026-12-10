import { useEffect, useId, useRef, useState } from 'react';
import FormError from '../FormError.jsx';
import Icon from '../Icon.jsx';
import { formatClock } from '../lesson/format.js';
import { card, inputClass, primaryButton, secondaryButton, smallButton } from '../ui.js';
import { VERDICT_WORDS } from './useCheckpoints.js';

const clock = (seconds) => formatClock(seconds * 1000);
const amberBox = 'rounded-sm border border-amber-200 bg-amber-50 px-3 py-2 text-amber-800';
const VERDICT_STYLE = {
  correct: { icon: 'check_circle', className: 'border-success bg-success-soft text-success' },
  partial: { icon: 'adjust', className: 'border-amber-200 bg-amber-50 text-amber-800' },
  incorrect: { icon: 'cancel', className: 'border-danger bg-danger-soft text-danger' },
};

/** Where a checkpoint stands for this person, in words. */
function standing(c) {
  if (c.latest?.status === 'pending') return 'Answer waiting to be assessed';
  if (c.best) return `Best result: ${VERDICT_WORDS[c.best]}`;
  if (c.latest?.status === 'failed') return 'Answer could not be assessed';
  return 'Not answered';
}

/** Video times the feedback cites. Each one moves the player there. */
function Sources({ sources, onSource }) {
  const [note, setNote] = useState('');
  if (!sources?.length) return null;
  return (
    <div className="mt-2">
      <p className="text-xs font-bold text-ink-soft">Sources</p>
      <ul className="mt-1 flex flex-wrap gap-2">
        {sources.map((s) => (
          <li key={s.id} className="min-w-0 max-w-full">
            <button type="button" className={`${smallButton} max-w-full text-left`} onClick={() => setNote(onSource(s.link) ?? '')}>
              <Icon name="play_circle" className="!text-base shrink-0" />
              <span className="min-w-0 break-words">{s.label}</span>
            </button>
          </li>
        ))}
      </ul>
      {note && <p role="status" className="mt-1 text-sm text-ink-soft">{note}</p>}
    </div>
  );
}

/** The person's last answer to the question on screen and what became of it. */
function LastAnswer({ answer, onSource }) {
  if (answer.status === 'pending') {
    return (
      <div className="rounded-sm border border-line bg-surface-low p-3">
        <p className="flex items-center gap-2 font-semibold"><Icon name="hourglass_top" className="text-ink-soft" />Your answer is waiting to be assessed</p>
        <p className="mt-1 text-ink-soft">It is saved. You can keep watching; the feedback appears here when it is ready.</p>
        <p className="mt-2 whitespace-pre-wrap break-words">{answer.answer}</p>
      </div>
    );
  }
  if (answer.status === 'failed') {
    return (
      <div role="alert" className={amberBox}>
        <p className="font-bold text-amber-900">Your answer could not be assessed</p>
        <p className="break-words">{answer.error ?? 'Answer again.'}</p>
      </div>
    );
  }
  const style = VERDICT_STYLE[answer.verdict] ?? VERDICT_STYLE.partial;
  return (
    <div className="space-y-2">
      <p className={`inline-flex items-center gap-2 rounded-sm border px-2 py-1 font-bold ${style.className}`}>
        <Icon name={style.icon} />Result: {VERDICT_WORDS[answer.verdict] ?? answer.verdict}
      </p>
      <div>
        <p className="text-xs font-bold text-ink-soft">Your answer</p>
        <p className="whitespace-pre-wrap break-words">{answer.answer}</p>
      </div>
      {answer.feedback && (
        <div>
          <p className="text-xs font-bold text-ink-soft">Feedback</p>
          {/* Plain text: React escapes it. */}
          <p className="whitespace-pre-wrap break-words">{answer.feedback}</p>
        </div>
      )}
      <Sources sources={answer.sources} onSource={onSource} />
    </div>
  );
}

/** The question the video stopped at (or the person chose), with the answer box and the result. */
function Question({ checkpoint, reason, takeFocus, cps, max, remaining, dailyLimit, onSource, onContinue }) {
  const { answer, sending, problem, noteTyping } = cps;
  const latest = checkpoint.latest;
  const [again, setAgain] = useState(false);
  const [draft, setDraft] = useState(latest?.status === 'failed' ? latest.answer : '');
  const heading = useRef(null);
  const box = useRef(null);
  const ids = useId();
  const used = remaining <= 0;
  const showBox = !latest || latest.status === 'failed' || (again && latest.status !== 'pending');

  // Focus comes here when the person chose the question or was at the video; otherwise the hook announced it.
  const focusOnOpen = useRef(takeFocus);
  useEffect(() => { if (focusOnOpen.current) heading.current?.focus(); }, []);
  // An answer being typed keeps this question on screen when the video passes another checkpoint.
  const typed = showBox && draft.trim() !== '';
  useEffect(() => { noteTyping(typed); }, [typed, noteTyping]);
  useEffect(() => () => noteTyping(false), [noteTyping]);
  // A failed answer (at once or after waiting) comes back to the box so that it can be sent again.
  const failedId = latest?.status === 'failed' ? latest.id : null;
  const failedText = failedId ? latest.answer : '';
  useEffect(() => { if (failedId) setDraft((d) => d || failedText); }, [failedId, failedText]);

  async function onSubmit(event) {
    event.preventDefault();
    if (sending || used) return;
    if (await answer(checkpoint.id, draft)) {
      setAgain(false);
      setDraft('');
      heading.current?.focus();
    } else box.current?.focus();
  }

  return (
    <div className="space-y-3">
      <h3 ref={heading} tabIndex={-1} className="font-bold focus:outline-none">
        Question at {clock(checkpoint.seconds)}
      </h3>
      <p className="text-sm text-ink-soft">
        {reason === 'reached' ? 'The video paused for this question. Answering is optional and does not affect completing the lesson.' : 'Answering is optional and does not affect completing the lesson.'}
      </p>
      <p className="whitespace-pre-wrap break-words text-lg font-semibold">{checkpoint.question}</p>

      {latest && <LastAnswer answer={latest} onSource={onSource} />}
      {checkpoint.attempts > 1 && checkpoint.best && <p className="text-sm text-ink-soft">Answers given: {checkpoint.attempts}. Best result: {VERDICT_WORDS[checkpoint.best]}.</p>}

      {showBox ? (
        <form onSubmit={onSubmit} noValidate className="space-y-2">
          <label htmlFor={`${ids}-answer`} className="block font-semibold">{latest ? 'Your new answer' : 'Your answer'}</label>
          <textarea id={`${ids}-answer`} ref={box} rows={3} maxLength={max} value={draft} readOnly={sending}
            aria-describedby={`${ids}-help ${ids}-left`}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) onSubmit(e); }}
            className={`${inputClass} resize-y`} />
          <p id={`${ids}-help`} className="text-sm text-ink-soft">
            Up to {max.toLocaleString('en-GB')} characters ({draft.length.toLocaleString('en-GB')} used). Ctrl+Enter sends.
          </p>
          {problem?.kind === 'error' && <FormError>{problem.message}</FormError>}
          {problem?.kind === 'limit' && (
            <div role="alert" className={amberBox}>
              <p className="font-bold text-amber-900">No requests left today</p>
              <p className="break-words">{problem.message} Your answer is still in the box.</p>
            </div>
          )}
          <p id={`${ids}-left`} className="text-sm font-semibold">
            {used
              ? `You have used today's ${dailyLimit} coach requests. You can answer again after midnight (UTC).`
              : `${remaining} of ${dailyLimit} coach requests left today. Each answer uses one, as each coach question does.`}
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="submit" aria-disabled={sending || used || undefined} className={`${primaryButton} aria-disabled:cursor-not-allowed aria-disabled:opacity-70`}>
              {sending ? <><Icon name="progress_activity" className="animate-spin" />Sending…</> : <><Icon name="send" />Send answer</>}
            </button>
            <button type="button" onClick={onContinue} className={secondaryButton}><Icon name="play_arrow" />Continue watching</button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap gap-2">
          {latest?.status === 'assessed' && (
            <button type="button" onClick={() => { setAgain(true); setTimeout(() => box.current?.focus()); }} className={secondaryButton}>
              <Icon name="refresh" />Answer again
            </button>
          )}
          <button type="button" onClick={onContinue} className={primaryButton}><Icon name="play_arrow" />Continue watching</button>
        </div>
      )}
    </div>
  );
}

/**
 * Video checkpoints for the learner (C5, FR-AI-03): the question the video paused at, with feedback in words, and the
 * list of the video's checkpoints. `cps` is useCheckpoints's result; `onSource(link)` moves the player; `onContinue()`
 * closes the question and goes back to the player. Renders nothing while checkpoints are hidden or there are none.
 */
export default function CheckpointCard({ cps, onSource, onContinue }) {
  const { said } = cps;
  return (
    <>
      <CardBody cps={cps} onSource={onSource} onContinue={onContinue} />
      {/* One region, always in the page, so that screen readers hear results and questions whatever the card shows. */}
      <p role="status" className="sr-only">{said}</p>
    </>
  );
}

function CardBody({ cps, onSource, onContinue }) {
  const { state, active, choose, reload } = cps;
  const ids = useId();
  if (state.phase === 'hidden' || state.phase === 'loading') return null;
  if (state.phase === 'error') {
    return (
      <div role="alert" className={`${amberBox} flex flex-wrap items-center justify-between gap-2`}>
        <p className="break-words">The video&apos;s checkpoint questions could not be loaded ({state.message}). The video still plays.</p>
        <button type="button" onClick={reload} className={smallButton}>Try again</button>
      </div>
    );
  }
  const { checkpoints, answerMaxChars, remaining, dailyLimit } = state.data;
  if (!checkpoints.length) return null;
  const current = active && checkpoints.find((c) => c.id === active.id);

  return (
    <section aria-labelledby={`${ids}-title`} className={`${card} space-y-4 ${current ? 'border-primary' : ''}`}>
      <div className="flex items-center gap-2">
        <Icon name="quiz" className="text-primary" />
        <h2 id={`${ids}-title`} className="text-lg font-bold">Checkpoint questions</h2>
      </div>
      {current ? (
        <Question key={current.id} checkpoint={current} reason={active.reason} takeFocus={active.focus !== false} cps={cps} max={answerMaxChars} remaining={remaining} dailyLimit={dailyLimit}
          onSource={onSource} onContinue={onContinue} />
      ) : (
        <p className="text-ink-soft">The video pauses at each question you have not answered yet. Answering is optional and does not affect completing the lesson.</p>
      )}
      <details className="border-t border-line pt-3" open={!current}>
        <summary className="cursor-pointer font-semibold">All questions in this video ({checkpoints.length})</summary>
        <ol className="mt-2 space-y-2">
          {checkpoints.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line px-3 py-2">
              <span className="min-w-0 break-words">
                <span className="font-semibold">{clock(c.seconds)}</span> · {standing(c)}
              </span>
              <button type="button" onClick={() => choose(c.id)} disabled={current?.id === c.id} className={smallButton}
                aria-label={`${c.answered ? 'Open' : 'Answer'} the question at ${clock(c.seconds)}`}>
                {current?.id === c.id ? 'Shown above' : c.answered ? 'Open' : 'Answer'}
              </button>
            </li>
          ))}
        </ol>
      </details>
    </section>
  );
}
