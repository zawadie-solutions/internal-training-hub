import { useEffect, useState } from 'react';
import { api } from '../../api.js';
import { ErrorState, Loading } from '../States.jsx';
import { card } from '../ui.js';

const LETTERS = ['A', 'B', 'C', 'D'];

/**
 * The quiz as a learner meets it: question, four options, one choice each. Nothing is scored and nothing is sent
 * (the answer key stays with the questions in the editor).
 */
export function QuizPreview({ questions, note }) {
  const [picked, setPicked] = useState({});
  if (questions.length === 0) return <p className={`${card} text-ink-soft`}>There are no questions to preview yet.</p>;
  return (
    <div className="space-y-4">
      <p className="rounded-sm border border-line bg-surface-low px-3 py-2 text-ink-soft">
        {note ?? 'This is how the quiz looks to learners.'} Preview only: your choices are not scored or saved.
      </p>
      <ol className="space-y-4">
        {questions.map((q, i) => (
          <li key={q.id ?? q.key}>
            <fieldset className={card}>
              <legend className="px-1 font-bold break-words">{i + 1}. {q.question || 'Question text is empty'}</legend>
              <div className="mt-2 space-y-2">
                {q.options.map((option, n) => {
                  const id = `preview-${q.id ?? q.key}-${n}`;
                  return (
                    <label key={n} htmlFor={id} className="flex cursor-pointer items-start gap-3 rounded-sm border border-line px-3 py-2 hover:bg-surface-low">
                      <input id={id} type="radio" name={`preview-${q.id ?? q.key}`} checked={picked[q.id ?? q.key] === n} onChange={() => setPicked((p) => ({ ...p, [q.id ?? q.key]: n }))} className="mt-1" />
                      <span className="break-words"><span className="font-semibold">{LETTERS[n]}.</span> {option || 'Empty option'}</span>
                    </label>
                  );
                })}
              </div>
            </fieldset>
          </li>
        ))}
      </ol>
    </div>
  );
}

/** The Preview tab's quiz: the saved questions of this version, loaded on their own. */
export default function QuizPreviewLoader({ versionId }) {
  const [state, setState] = useState({ phase: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setState({ phase: 'loading' });
    api(`/versions/${versionId}/quiz`)
      .then(({ quiz }) => { if (!cancelled) setState({ phase: 'ok', quiz }); })
      .catch((err) => { if (!cancelled) setState({ phase: 'error', message: err.message }); });
    return () => { cancelled = true; };
  }, [versionId, attempt]);

  if (state.phase === 'loading') return <Loading label="Loading quiz…" />;
  if (state.phase === 'error') return <ErrorState message={state.message} onRetry={() => setAttempt((n) => n + 1)} />;
  const { quiz } = state;
  return (
    <section aria-labelledby="quiz-preview-heading" className="space-y-4">
      <h2 id="quiz-preview-heading" className="text-2xl font-bold tracking-tight">Quiz</h2>
      {quiz.questions.length === 0
        ? <p className={`${card} text-ink-soft`}>This version has no quiz. The Edit tab is where it is written.</p>
        : (
          <>
            {quiz.status !== 'approved' && <p className="rounded-sm border border-amber-200 bg-amber-50 px-3 py-2 font-semibold text-amber-800">This quiz is not approved yet, so learners would not see it.</p>}
            <QuizPreview questions={quiz.questions} />
          </>
        )}
    </section>
  );
}
