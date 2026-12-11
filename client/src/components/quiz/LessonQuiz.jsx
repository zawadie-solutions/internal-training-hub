import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../../api.js';
import Icon from '../Icon.jsx';
import NextStep from '../lesson/NextStep.jsx';
import { card, primaryButton, secondaryButton, smallButton } from '../ui.js';

const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

/** What the person is told when the quiz had to be fetched again because the server refused the attempt. */
function refusalText(err) {
  if (err.status === 409 && err.data?.code === 'changed') return 'The quiz was changed while you were answering, so your answers were cleared. Answer the new questions.';
  if (err.status === 409) return 'The quiz is locked, so the attempt was not sent. The reason is shown below.';
  if (err.status === 400) return 'Your answers could not be accepted, so the quiz was reloaded. Check your answers and send them again.';
  return 'This quiz is no longer available.';
}

/**
 * The questions answered wrongly, each with the person's answer and the explanation the server sent for it. The right
 * option is never shown: the server does not send it (decision of 10 December).
 */
function WrongAnswers({ questions, answers, results }) {
  const wrong = results.filter((r) => !r.correct);
  if (wrong.length === 0) return <p className="font-semibold">Every answer was right.</p>;
  return (
    <div className="space-y-3">
      <h4 className="font-bold">{wrong.length === 1 ? '1 answer to review' : `${wrong.length} answers to review`}</h4>
      <ol className="space-y-3">
        {wrong.map((r) => {
          const q = questions.find((x) => x.id === r.questionId);
          if (!q) return null;
          return (
            <li key={r.questionId} className="space-y-1 rounded-sm border border-line bg-surface-low p-4">
              <p className="break-words font-semibold">{q.question}</p>
              <p className="break-words"><span className="font-semibold">Your answer:</span> {q.options[answers[r.questionId]]}</p>
              {r.explanation
                ? <p className="break-words"><span className="font-semibold">Explanation:</span> {r.explanation}</p>
                : <p className="break-words text-ink-soft">Go back over the lesson material for this question.</p>}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/**
 * The quiz of a lesson (FR-PRG-02, FR-AI-02): locked until the video is watched or the SOP read, then the questions,
 * the score and, for wrong answers, the person's answer with the explanation (never the right option). Render it only when `lesson.hasQuiz`; key it
 * by lesson. `unlockKey` changes when the watch or read condition may have just been met, which fetches the quiz again.
 * `onPassed()` hears of a pass, so that the page can show the completion and update course progress.
 * `next` and `courseId` say where to go on after a pass. `onStanding({ passed, completed, bestScore, passPercent })`
 * (optional) hears the person's standing whenever it is known or changes, for the completion checklist.
 */
export default function LessonQuiz({ lessonId, unlockKey, onPassed, onStanding, next, courseId }) {
  const path = `/learn/lessons/${encodeURIComponent(lessonId)}/quiz`;
  const [state, setState] = useState({ phase: 'loading' });
  const [answers, setAnswers] = useState({});
  const [result, setResult] = useState(null); // { ...server answer, answers, questions } of the attempt just made
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(''); // said in words after a refusal or when the quiz opens
  const [problem, setProblem] = useState('');
  const seq = useRef(0);
  const ids = useRef([]);
  const wasLocked = useRef(null);
  const form = useRef(null);
  const resultHeading = useRef(null);
  const [focusWhat, setFocusWhat] = useState(null);

  const load = useCallback(async ({ silent = false, after } = {}) => {
    const mine = ++seq.current;
    if (!silent) setState({ phase: 'loading' });
    try {
      const data = await api(path);
      if (mine !== seq.current) return;
      const nowIds = data.questions.map((q) => q.id);
      if (ids.current.length > 0 && !same(ids.current, nowIds)) {
        setAnswers({});
        setResult(null);
      }
      ids.current = nowIds;
      if (wasLocked.current === true && !data.locked) setNotice('The quiz is now open.');
      wasLocked.current = data.locked;
      setState({ phase: 'ok', data });
      if (after) setNotice(after);
    } catch (err) {
      if (mine !== seq.current) return;
      if (err instanceof ApiError && err.status === 404) setState({ phase: 'gone' });
      else if (silent && ids.current.length > 0) setProblem(`The quiz could not be updated. ${err.message}`);
      else setState({ phase: 'error', message: err.message });
    }
  }, [path]);

  useEffect(() => { load(); return () => { seq.current += 1; }; }, [load]);
  // Fetch the quiz again when the video may have been watched or the SOP read, without showing the loading state.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    load({ silent: true });
  }, [unlockKey, load]);

  const standing = state.phase === 'ok' ? state.data : null;
  const standingHeard = useRef(onStanding);
  standingHeard.current = onStanding;
  const standingKey = standing ? `${standing.passed}:${standing.completed}:${standing.bestScore}:${standing.passPercent}` : '';
  useEffect(() => {
    if (!standing) return;
    standingHeard.current?.({ passed: standing.passed, completed: standing.completed, bestScore: standing.bestScore, passPercent: standing.passPercent });
  }, [standingKey]);

  useEffect(() => {
    if (focusWhat === 'questions') form.current?.querySelector('input[type="radio"]')?.focus();
    if (focusWhat === 'result') resultHeading.current?.focus();
    if (focusWhat) setFocusWhat(null);
  }, [focusWhat]);

  if (state.phase === 'gone') {
    return (
      <section aria-labelledby="quiz-title" className={card}>
        <h2 id="quiz-title" className="text-lg font-bold">Quiz</h2>
        <p role="status" className="mt-2 text-ink-soft">{notice || 'This lesson has no quiz now.'}</p>
      </section>
    );
  }
  if (state.phase === 'loading') {
    return (
      <section aria-labelledby="quiz-title" className={card}>
        <h2 id="quiz-title" className="text-lg font-bold">Quiz</h2>
        <p role="status" className="mt-2 text-ink-soft">Loading quiz…</p>
      </section>
    );
  }
  if (state.phase === 'error') {
    return (
      <section aria-labelledby="quiz-title" className={card}>
        <h2 id="quiz-title" className="text-lg font-bold">Quiz</h2>
        <p role="alert" className="mt-2 break-words font-semibold text-danger">The quiz could not be loaded. {state.message}</p>
        <button type="button" onClick={() => load()} className={`${smallButton} mt-3`}>Try again</button>
      </section>
    );
  }

  const quiz = state.data;
  const total = quiz.questions.length;
  const left = quiz.questions.filter((q) => answers[q.id] === undefined).length;
  const practice = quiz.completed && !quiz.passed;
  const best = quiz.attempts === 0 ? 'No attempts yet.' : `Best score: ${quiz.bestScore}%${quiz.passed ? ' (passed)' : ' (not passed yet)'}. Attempts: ${quiz.attempts}.`;

  async function submit(event) {
    event.preventDefault();
    if (busy || quiz.locked) return;
    if (left > 0) {
      // Take the person to the first question still unanswered; the hint by the button says how many are left.
      const open = quiz.questions.find((q) => answers[q.id] === undefined);
      if (open) document.getElementById(`quiz-${open.id}-0`)?.focus();
      return;
    }
    setBusy(true);
    setNotice('');
    setProblem('');
    const sent = { ...answers };
    try {
      const body = { answers: quiz.questions.map((q) => ({ questionId: q.id, choice: sent[q.id] })) };
      const got = await api(`${path}/attempts`, { method: 'POST', body });
      setResult({ ...got, answers: sent, questions: quiz.questions });
      setState({ phase: 'ok', data: { ...quiz, bestScore: got.bestScore, attempts: got.attempts, completed: got.completed || quiz.completed, passed: got.bestScore !== null && got.bestScore >= got.passPercent } });
      setFocusWhat('result');
      if (got.passed) onPassed(got);
    } catch (err) {
      if (err instanceof ApiError && [400, 404, 409].includes(err.status)) {
        if (err.status !== 400) setAnswers(err.data?.code === 'changed' ? {} : sent);
        await load({ silent: true, after: refusalText(err) });
      } else {
        setProblem(`Your answers were not sent. ${err.message}`);
      }
    } finally {
      setBusy(false);
    }
  }

  function again() {
    setResult(null);
    setAnswers({});
    setNotice('');
    setFocusWhat('questions');
  }

  return (
    <section aria-labelledby="quiz-title" className={`${card} space-y-4`}>
      <h2 id="quiz-title" className="flex items-center gap-2 text-lg font-bold"><Icon name="quiz" />Quiz</h2>
      <p className="text-ink-soft">
        {total === 1 ? '1 question' : `${total} questions`}. You need {quiz.passPercent}% to pass. {best}
      </p>
      {practice && <p className="break-words font-semibold">You have already completed this lesson. This quiz is optional practice.</p>}
      {/* Always in the page, so that screen readers hear what arrives: the result, a refusal, the quiz opening. */}
      <div role="status" className={result || notice ? 'space-y-2' : 'sr-only'}>
        {notice && <p className="break-words font-semibold">{notice}</p>}
        {result && (
          <p className={`flex flex-wrap items-center gap-2 text-xl font-bold ${result.passed ? 'text-success' : 'text-ink'}`}>
            <Icon name={result.passed ? 'check_circle' : 'cancel'} />
            <span>You scored {result.scorePercent}%. {result.passed ? 'Passed.' : `Not passed. ${quiz.passPercent}% is needed.`} Best score: {result.bestScore}%.</span>
          </p>
        )}
      </div>
      {problem && <p role="alert" className="break-words font-semibold text-danger">{problem}</p>}

      {result ? (
        <div className="space-y-4">
          <h3 ref={resultHeading} tabIndex={-1} className="text-base font-bold focus:outline-none">Your result</h3>
          <WrongAnswers questions={result.questions} answers={result.answers} results={result.results} />
          <div className="flex flex-wrap items-center gap-3">
            {result.passed && <NextStep next={next} courseId={courseId} />}
            <button type="button" onClick={again} className={result.passed ? secondaryButton : primaryButton}>
              <Icon name="refresh" className="!text-base" />Try again
            </button>
          </div>
        </div>
      ) : quiz.locked ? (
        <div className="flex items-start gap-3 rounded-sm border border-line bg-surface-low p-4">
          <Icon name="lock" className="text-ink-soft" />
          <p className="min-w-0 break-words"><span className="font-semibold">The quiz is locked.</span> {quiz.lockedReason}</p>
        </div>
      ) : total === 0 ? (
        <p className="text-ink-soft">This quiz has no questions.</p>
      ) : (
        <form ref={form} onSubmit={submit} className="space-y-5" noValidate>
          {quiz.questions.map((q, i) => (
            <fieldset key={q.id} className="min-w-0 space-y-2">
              <legend className="mb-1 break-words font-semibold">{i + 1}. {q.question}</legend>
              {q.options.map((option, c) => {
                const id = `quiz-${q.id}-${c}`;
                return (
                  <label key={c} htmlFor={id} className={`flex cursor-pointer items-start gap-3 rounded-sm border p-3 focus-within:ring-2 focus-within:ring-primary ${answers[q.id] === c ? 'border-primary bg-surface-high' : 'border-line hover:bg-surface-low'}`}>
                    <input id={id} type="radio" name={`quiz-${q.id}`} value={c} checked={answers[q.id] === c}
                      onChange={() => setAnswers((old) => ({ ...old, [q.id]: c }))} className="mt-1 h-4 w-4 shrink-0 accent-primary-fill" />
                    <span className="min-w-0 break-words">{option}</span>
                  </label>
                );
              })}
            </fieldset>
          ))}
          <div className="flex flex-wrap items-center gap-3">
            <button type="submit" aria-disabled={left > 0 || busy} aria-describedby="quiz-left" className={`${primaryButton} aria-disabled:cursor-not-allowed aria-disabled:opacity-70`}>
              {busy ? 'Sending…' : 'Submit answers'}
            </button>
            <p id="quiz-left" className="text-sm text-ink-soft">
              {left === 0 ? 'All questions answered.' : left === 1 ? '1 question left to answer.' : `${left} questions left to answer.`}
            </p>
          </div>
        </form>
      )}
    </section>
  );
}
