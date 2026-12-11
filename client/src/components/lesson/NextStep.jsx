import { Link } from 'react-router-dom';
import Icon from '../Icon.jsx';
import { primaryButton } from '../ui.js';

/** After a completed lesson: the next lesson, or the course after the last (or if the lesson is not in the list). */
export default function NextStep({ next, courseId }) {
  return next ? (
    <Link to={`/lessons/${next.id}`} className={`${primaryButton} max-w-full`}>
      <span className="min-w-0 break-words">Next lesson: {next.title}</span><Icon name="arrow_forward" />
    </Link>
  ) : (
    <Link to={`/courses/${courseId}`} className={primaryButton}>Back to the course</Link>
  );
}
