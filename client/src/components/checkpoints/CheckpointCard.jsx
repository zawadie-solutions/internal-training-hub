import { useEffect, useId, useRef, useState } from 'react';
import FormError from '../FormError.jsx';
import Icon from '../Icon.jsx';
import { formatClock } from '../lesson/format.js';
import { inputClass, primaryButton, secondaryButton, smallButton } from '../ui.js';
import { VERDICT_WORDS } from './useCheckpoints.js';

const clock = (seconds) => formatClock(seconds * 1000);
const amberBox = 'rounded-md border border-amber-200 bg-amber-50 p-4 text-amber-800';
const chip = 'inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold';
const VERDICTS = ['correct', 'partial', 'incorrect'];
// Chips and the feedback panel: the verdict is always said in words too.
const VERDICT_STYLE = {
  correct: { icon: 'check_circle', chip: 'border-success bg-success-soft text-success', box: 'border-success bg-success-soft/40', title: 'text-success', iconClass: 'text-success' },
  partial: { icon: 'info', chip: 'border-amber-200 bg-amber-50 text-amber-800', box: 'border-amber-200 bg-amber-50', title: 'text-amber-900', iconClass: 'text-amber-600' },
  incorrect: { icon: 'cancel', chip: 'border-danger bg-danger-soft text-danger', box: 'border-danger bg-danger-soft/50', title: 'text-danger', iconClass: 'text-danger' },
};
const SOURCE_ICONS = { video: 'play_circle', sop: 'description', screenshot: 'image' };

/** Where the feedback came from. Each one goes there (for a checkpoint, a time in the video). */
function Sources({ sources, onSource }) {
  const [note, setNote] = useState('');
  if (!sources?.length) return null;
  return (
    <div className="mt-2">
      <p className="sr-only">Sources</p>
      <ul className="flex flex-wrap gap-1.5">
        {sources.map((s, i) => (
          <li key={s.id ?? i} className="min-w-0 max-w-full">
            <button type="button" className={`${smallButton} max-w-full px-2 py-1 text-left text-xs`} onClick={() => setNote(onSource(s.link) ?? '')}>
              <Icon name={SOURCE_ICONS[s.type ?? s.link?.type] ?? 'play_circle'} className="!text-sm shrink-0 text-primary" />
              <span className="min-w-0 break-words">{s.label}</span>
            </button>
          </li>
        ))}
      </ul>
      {note && <p role="status" className="mt-1 text-sm text-ink-soft">{note}</p>}
    </div>
  );
}

/** The question the video stopped at, with the answer box and, once assessed, the result (shown, never kept). */
function Question({ checkpoint, takeFocus, cps, max, remaining, dailyLimit, onSource, onContinue, titleId }) {
  const { answer, sending, result, clearResult, problem, noteTyping } = cps;
  const [draft, setDraft] = useState('');
  const box = useRef(null);
  const resultBox = useRef(null);
  const ids = useId();
  const used = remaining <= 0;

  // Focus comes to the answer box when the person was at the video; otherwise the hook announced the question.
  const focusOnOpen = useRef(takeFocus);
  useEffect(() => { if (focusOnOpen.current) box.current?.focus({ preventScroll: true }); }, []);
  // An answer being typed keeps this question on screen when the video passes another checkpoint.
  const typed = !result && draft.trim() !== '';
  useEffect(() => { noteTyping(typed); }, [typed, noteTyping]);
  useEffect(() => () => noteTyping(false), [noteTyping]);

  async function onSubmit(event) {
    event.preventDefault();
    if (sending || used || result) return;
    if (await answer(checkpoint.id, draft)) setTimeout(() => resultBox.current?.focus());
    else box.current?.focus();
  }

  function again() {
    clearResult();
    setTimeout(() => box.current?.focus());
  }

  const style = result ? VERDICT_STYLE[result.verdict] ?? VERDICT_STYLE.partial : null;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span aria-hidden="true" className="flex h-7 w-7 items-center justify-center rounded-sm bg-surface-low text-primary">
            <Icon name="quiz" className="!text-lg" />
          </span>
          <h2 id={titleId} className="font-bold">Checkpoint question</h2>
          <span className={`${chip} border-line bg-surface-low text-ink-soft`}><span className="sr-only">at </span>{clock(checkpoint.seconds)}</span>
        </div>
        {/* The verdict is said in words in the feedback below; the chips only show it at a glance. */}
        <div aria-hidden="true" className="flex flex-wrap items-center gap-1.5">
          {VERDICTS.map((v) => (
            <span key={v} className={`${chip} ${result?.verdict === v ? VERDICT_STYLE[v].chip : 'border-line bg-surface text-ink-soft'}`}>{VERDICT_WORDS[v]}</span>
          ))}
        </div>
      </div>
      <p id={`${ids}-question`} className="whitespace-pre-wrap break-words font-semibold">{checkpoint.question}</p>

      <form onSubmit={onSubmit} noValidate className="space-y-2">
        <label htmlFor={`${ids}-answer`} className="sr-only">Your answer</label>
        <textarea id={`${ids}-answer`} ref={box} rows={2} maxLength={max} value={draft} readOnly={sending || !!result}
          placeholder="Type your answer here…" aria-describedby={`${ids}-question ${ids}-help ${ids}-left`}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) onSubmit(e); }}
          className={`${inputClass} resize-y bg-surface-low read-only:text-ink-soft`} />
        <div className="flex flex-wrap justify-between gap-x-4 gap-y-1 text-xs text-ink-soft">
          <p id={`${ids}-help`}>Optional: it does not affect completing the lesson. Up to {max.toLocaleString('en-GB')} characters ({draft.length.toLocaleString('en-GB')} used). Ctrl+Enter sends.</p>
          <p id={`${ids}-left`} className="font-semibold text-ink">
            {used ? `No coach requests left today (${dailyLimit} a day). You can answer again after midnight (UTC).` : `${remaining} of ${dailyLimit} coach requests left today`}
          </p>
        </div>

        {problem?.kind === 'error' && <FormError>{problem.message}</FormError>}
        {problem && problem.kind !== 'error' && (
          <div role="alert" className={amberBox}>
            <p className="font-bold text-amber-900">{problem.kind === 'limit' ? 'No requests left today' : 'Try again later'}</p>
            <p className="break-words">{problem.message} Your answer is still in the box.</p>
          </div>
        )}

        {result && (
          <div ref={resultBox} tabIndex={-1} className={`flex items-start gap-2 rounded-md border p-4 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary ${style.box}`}>
            <Icon name={style.icon} className={`mt-0.5 shrink-0 ${style.iconClass}`} />
            <div className="min-w-0">
              <p className={`font-bold ${style.title}`}>{VERDICT_WORDS[result.verdict] ?? result.verdict}</p>
              {/* Plain text: React escapes it. */}
              {result.feedback && <p className="mt-0.5 whitespace-pre-wrap break-words text-ink">{result.feedback}</p>}
              <Sources sources={result.sources} onSource={onSource} />
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          {result ? (
            <>
              <button type="button" onClick={again} className={secondaryButton}><Icon name="refresh" />Try again</button>
              <button type="button" onClick={onContinue} className={primaryButton}>Continue watching<Icon name="arrow_forward" /></button>
            </>
          ) : (
            <>
              <button type="button" onClick={onContinue} className={secondaryButton}>Continue without answering</button>
              <button type="submit" aria-disabled={sending || used || undefined} className={`${primaryButton} aria-disabled:cursor-not-allowed aria-disabled:opacity-70`}>
                {sending ? <><Icon name="progress_activity" className="animate-spin" />Checking…</> : <>Submit answer<Icon name="arrow_forward" /></>}
              </button>
            </>
          )}
        </div>
      </form>
    </div>
  );
}

/**
 * Video checkpoints for the learner (C5, D1; FR-AI-03), shown under the video: the question the video paused at, with
 * the answer box and the result in words. `cps` is useCheckpoints's result; `onSource(link)` moves the player;
 * `onContinue()` closes the question and goes back to the player. Renders only a short note while no question is open,
 * and nothing while checkpoints are hidden or there are none.
 */
export default function CheckpointCard({ cps, onSource, onContinue }) {
  return (
    <>
      <CardBody cps={cps} onSource={onSource} onContinue={onContinue} />
      {/* One region, always in the page, so that screen readers hear results and questions whatever the card shows. */}
      <p role="status" className="sr-only">{cps.said}</p>
    </>
  );
}

function CardBody({ cps, onSource, onContinue }) {
  const { state, active, reload } = cps;
  const ids = useId();
  if (state.phase === 'hidden' || state.phase === 'loading') return null;
  if (state.phase === 'error') {
    return (
      <div className="border-t border-line p-4">
        <div role="alert" className={`${amberBox} flex flex-wrap items-center justify-between gap-2`}>
          <p className="break-words">The video&apos;s checkpoint questions could not be loaded ({state.message}). The video still plays.</p>
          <button type="button" onClick={reload} className={smallButton}>Try again</button>
        </div>
      </div>
    );
  }
  const { checkpoints, answerMaxChars, remaining, dailyLimit } = state.data;
  if (!checkpoints.length) return null;
  const current = active && checkpoints.find((c) => c.id === active.id);
  if (!current) {
    const n = checkpoints.length;
    return (
      <p className="flex items-center gap-2 border-t border-line px-5 py-3 text-sm text-ink-soft">
        <Icon name="quiz" className="!text-lg text-primary" />
        {n === 1 ? 'This video pauses once for a checkpoint question.' : `This video pauses for ${n} checkpoint questions.`} Answering is optional and does not affect completing the lesson.
      </p>
    );
  }
  return (
    <section aria-labelledby={`${ids}-title`} className="border-t border-line p-5">
      <Question key={current.id} checkpoint={current} takeFocus={active.focus !== false} cps={cps} max={answerMaxChars ?? 1000}
        remaining={remaining ?? 0} dailyLimit={dailyLimit ?? 0} onSource={onSource} onContinue={onContinue} titleId={`${ids}-title`} />
    </section>
  );
}
