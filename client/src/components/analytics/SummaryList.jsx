import { countOf } from '../assignments/shared.jsx';
import Overdue from './Overdue.jsx';

/** One row per course or per team. A course also names its team, as two teams may use one title. */
export default function SummaryList({ items }) {
  return (
    <ul className="space-y-3">
      {items.map((item) => (
        <li key={item.id} className="rounded-md border border-line bg-surface p-4">
          <h2 className="break-words text-lg font-bold">{item.title ?? item.name}</h2>
          {item.title && <p className="break-words text-ink-soft">{item.teamName}</p>}
          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>{countOf(item.people, 'person', 'people')}</span>
            {/* A course counts who has finished it; a team averages how far its people are. */}
            <span>{item.percent}% {item.title ? 'completed' : 'average progress'}</span>
            <Overdue count={item.overdue} />
          </p>
          {/* It only illustrates the percentage above. */}
          <progress aria-hidden="true" value={item.percent} max="100" className="mt-2 block h-2 w-full" />
        </li>
      ))}
    </ul>
  );
}
