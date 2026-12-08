import { Link } from 'react-router-dom';
import DueDate from '../DueDate.jsx';
import ProgressBar from '../ProgressBar.jsx';
import StatusPill from '../StatusPill.jsx';
import { EmptyState } from '../States.jsx';
import { card, secondaryButton } from '../ui.js';

const linkWords = (status) => ({ not_started: 'Start course', completed: 'Review' })[status] ?? 'Continue';

/** The person's own courses, in the server's order: most urgent first (N2). */
export default function TrainingList({ courses }) {
  return (
    <section aria-labelledby="training-heading">
      <h2 id="training-heading" className="mb-3 text-2xl font-bold tracking-tight">Your training</h2>
      {courses.length === 0 ? (
        <EmptyState title="No training yet" text="Courses appear here when training is published for your teams or assigned to you." />
      ) : (
        <ul className="space-y-3">
          {courses.map((c) => (
            <li key={c.id} className={`${card} grid grid-cols-1 items-center gap-4 md:grid-cols-[minmax(0,1fr)_16rem_9rem]`}>
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2">
                  <StatusPill status={c.status} />
                  <span className="min-w-0 break-words text-xs font-bold uppercase tracking-wider text-ink-soft">{c.teamName}</span>
                </p>
                <h3 className="mt-2 break-words text-lg font-bold">{c.title}</h3>
                {c.dueDate && <div className="mt-1"><DueDate dueDate={c.dueDate} overdue={c.status === 'overdue'} /></div>}
              </div>
              <div className="min-w-0"><ProgressBar progress={c.progress} /></div>
              <Link to={`/courses/${c.id}`} className={`${secondaryButton} justify-self-start md:justify-self-end`}>
                {linkWords(c.status)}<span className="sr-only">: {c.title}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
