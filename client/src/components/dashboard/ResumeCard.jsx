import { Link } from 'react-router-dom';
import { dayText } from '../DueDate.jsx';
import Icon from '../Icon.jsx';
import ProgressBar from '../ProgressBar.jsx';
import { card, primaryButton } from '../ui.js';

/** Where to carry on: the unfinished lesson used last, or the next one once it is done. `course` is that course's entry. */
export default function ResumeCard({ resume, course }) {
  return (
    <section aria-labelledby="resume-heading" className={`${card} min-w-0`}>
      <p className="break-words text-xs font-bold uppercase tracking-wider text-ink-soft">{resume.teamName}</p>
      <h2 id="resume-heading" className="mt-1 break-words text-xl font-bold">{resume.courseTitle}</h2>
      <p className="mt-1 break-words text-base text-ink-soft">Lesson {resume.number} of {resume.lessonCount}: {resume.lessonTitle}</p>
      {course && <div className="mt-4"><ProgressBar progress={course.progress} /></div>}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-ink-soft">Last activity {dayText(resume.lastActivity)}</p>
        <Link to={`/lessons/${resume.lessonId}`} className={primaryButton}>
          <Icon name="play_arrow" />{resume.next ? 'Start next lesson' : 'Resume lesson'}<span className="sr-only">: {resume.lessonTitle}</span>
        </Link>
      </div>
    </section>
  );
}
