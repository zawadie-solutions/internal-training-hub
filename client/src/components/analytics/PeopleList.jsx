import { useState } from 'react';
import { countOf, dueText } from '../assignments/shared.jsx';
import Icon from '../Icon.jsx';
import StatusPill from '../StatusPill.jsx';
import { smallButton } from '../ui.js';
import Overdue from './Overdue.jsx';

// Each result in words; colour is not used for it.
const RESULTS = { passed: 'Passed', failed: 'Not passed yet', not_tried: 'Not tried', not_needed: 'Completed before the quiz' };

/** Quizzes passed out of those asked for, and the average best score (C7). */
const quizSummary = ({ passed, required, average }) => (required === 0 ? 'none required'
  : `${passed} of ${countOf(required, 'quiz', 'quizzes')} passed · ${average === null ? 'none tried yet' : `average best score ${average}%`}`);

function QuizLessons({ lessons }) {
  return (
    <ul className="mt-1 space-y-0.5 text-sm text-ink-soft">
      {lessons.map((l) => (
        <li key={l.id} className="break-words">
          <span className="font-semibold text-ink">{l.title}</span>{l.required ? '' : ' (optional)'}: {RESULTS[l.result]}
          {l.attempts > 0 && <>, best {l.best}%, {countOf(l.attempts, 'attempt')}</>}
        </li>
      ))}
    </ul>
  );
}

function Person({ person, open, onToggle }) {
  const headingId = `report-person-${person.id}`;
  const listId = `report-courses-${person.id}`;
  const quizzes = person.courses.reduce((sum, c) => ({ passed: sum.passed + c.quiz.passed, required: sum.required + c.quiz.required }), { passed: 0, required: 0 });
  return (
    <li aria-labelledby={headingId} className="rounded-md border border-line bg-surface p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id={headingId} className="break-words text-lg font-bold">{person.name}</h2>
          {person.name !== person.email && <p className="break-all text-ink-soft">{person.email}</p>}
          {person.invited && <p className="text-xs font-semibold text-amber-800">Invited</p>}
          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>{person.completed} of {countOf(person.enrolments, 'course')} completed</span>
            <Overdue count={person.overdue} />
          </p>
          {quizzes.required > 0 && <p className="text-ink-soft">{quizzes.passed} of {countOf(quizzes.required, 'quiz', 'quizzes')} passed</p>}
        </div>
        <button type="button" aria-expanded={open} aria-controls={listId} onClick={onToggle} className={smallButton}>
          <Icon name={open ? 'expand_less' : 'expand_more'} />Courses<span className="sr-only"> of {person.name}</span>
        </button>
      </div>
      <ul id={listId} hidden={!open} className="mt-3 divide-y divide-line border-t border-line">
        {person.courses.map((c) => (
          <li key={c.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2">
            <div className="min-w-0">
              <p className="break-words font-semibold">{c.title}</p>
              <p className="break-words text-sm text-ink-soft">{c.teamName}</p>
              <p className="text-sm text-ink-soft">
                {c.progress.completed} of {countOf(c.progress.total, 'lesson')} · {dueText(c.dueDate)}
              </p>
              {c.quiz.lessons.length > 0 && (
                <>
                  <p className="text-sm text-ink-soft">Quizzes: {quizSummary(c.quiz)}</p>
                  <QuizLessons lessons={c.quiz.lessons} />
                </>
              )}
            </div>
            <StatusPill status={c.status} />
          </li>
        ))}
      </ul>
    </li>
  );
}

/** One row per person, with their courses behind a button. The server puts the most overdue first (N3). */
export default function PeopleList({ people }) {
  const [open, setOpen] = useState(() => new Set()); // kept while the filters change
  const toggle = (id) => setOpen((old) => {
    const next = new Set(old);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  return (
    <ul className="space-y-3">
      {people.map((p) => <Person key={p.id} person={p} open={open.has(p.id)} onToggle={() => toggle(p.id)} />)}
    </ul>
  );
}
