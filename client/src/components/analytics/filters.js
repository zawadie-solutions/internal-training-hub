/** The report filters as they are kept in the page's address and sent to the server (FR-PRG-04). */
export const STATUS_CHOICES = [
  ['overdue', 'Overdue'], ['due_soon', 'Due soon'], ['in_progress', 'In progress'], ['not_started', 'Not started'], ['completed', 'Completed'],
];

const isId = (value) => /^[1-9]\d{0,14}$/.test(value);
export const searchText = (value) => value.trim().slice(0, 100).trim();

/** A value the server would refuse is ignored, so a mistyped or old address still opens the report. */
export function readFilters(params) {
  const read = (name) => params.get(name) ?? '';
  const status = read('status');
  return {
    teamId: isId(read('teamId')) ? read('teamId') : '',
    courseId: isId(read('courseId')) ? read('courseId') : '',
    status: STATUS_CHOICES.some(([value]) => value === status) ? status : '',
    q: searchText(read('q')),
  };
}

/** The filters that are set, as an address query: "" or "?status=overdue&q=ann". */
export function toQuery(filters, extra = {}) {
  const set = Object.entries({ ...filters, ...extra }).filter(([, value]) => value);
  return set.length ? `?${new URLSearchParams(set)}` : '';
}
