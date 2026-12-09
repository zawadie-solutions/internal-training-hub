import { useEffect, useRef, useState } from 'react';
import { inputClass, labelClass, smallButton } from '../ui.js';
import { searchText, STATUS_CHOICES } from './filters.js';

const WAIT_MS = 300; // the report is rate limited, so typing is not sent letter by letter

/** The search box shows what is typed at once and passes it on when typing pauses. */
function Search({ value, onChange }) {
  const [text, setText] = useState(value);
  const passed = useRef(value);
  // The address changed by other means (Clear filters, the menu link): show what it says.
  useEffect(() => {
    if (value === passed.current) return;
    passed.current = value;
    setText(value);
  }, [value]);
  useEffect(() => {
    const wanted = searchText(text);
    if (wanted === value) return undefined;
    const timer = setTimeout(() => { passed.current = wanted; onChange(wanted); }, WAIT_MS);
    return () => clearTimeout(timer);
  }, [text, value, onChange]);
  return (
    <div className="min-w-0">
      <label htmlFor="filter-search" className={labelClass}>Search by name or email</label>
      <input id="filter-search" type="search" value={text} onChange={(e) => setText(e.target.value)} maxLength={100} autoComplete="off" className={inputClass} />
    </div>
  );
}

function Select({ id, label, value, all, choices, unknown, onChange }) {
  // An address can name something that is not on the list. It must not look like "all".
  const missing = value && !choices.some(([choice]) => choice === value);
  return (
    <div className="min-w-0">
      <label htmlFor={id} className={labelClass}>{label}</label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)} className={inputClass}>
        <option value="">{all}</option>
        {choices.map(([choice, words]) => <option key={choice} value={choice}>{words}</option>)}
        {missing && <option value={value}>{unknown}</option>}
      </select>
    </div>
  );
}

/** `options` are the teams and courses of everything this person may see, whatever is filtered. */
export default function Filters({ filters, options, onChange, onSearch, onClear, searchKey }) {
  return (
    <div role="group" aria-label="Filters" className="mb-5">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Select
          id="filter-team" label="Course team" value={filters.teamId} all="All teams" unknown="A team with nothing to report"
          choices={options.teams.map((t) => [String(t.id), t.name])} onChange={(teamId) => onChange({ teamId })}
        />
        <Select
          id="filter-course" label="Course" value={filters.courseId} all="All courses" unknown="A course with nothing to report"
          choices={options.courses.map((c) => [String(c.id), `${c.title} (${c.teamName})`])} onChange={(courseId) => onChange({ courseId })}
        />
        <Select id="filter-status" label="Status" value={filters.status} all="All" choices={STATUS_CHOICES} onChange={(status) => onChange({ status })} />
        <Search key={searchKey} value={filters.q} onChange={onSearch} />
      </div>
      {Object.values(filters).some(Boolean) && (
        <button type="button" onClick={onClear} className={`${smallButton} mt-3`}>Clear filters</button>
      )}
    </div>
  );
}
