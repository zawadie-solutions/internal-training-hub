const STYLES = {
  active: 'bg-success-soft text-success',
  invited: 'bg-amber-50 border border-amber-200 text-amber-800',
  deactivated: 'bg-danger-soft text-danger',
};
const WORDS = { active: 'Active', invited: 'Invited', deactivated: 'Deactivated' };

export default function StatusBadge({ status }) {
  return <span className={`inline-block rounded-sm px-2 py-0.5 text-xs font-semibold ${STYLES[status]}`}>{WORDS[status]}</span>;
}
