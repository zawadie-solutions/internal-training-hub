/**
 * A row of tabs worked with the arrow keys, Home and End. Each tab is `{ id, label }`; the page gives its panel the id
 * `panel-<id>` and labels it with `tab-<id>`.
 */
export default function Tabs({ tabs, tab, onTab, label }) {
  function onKey(event) {
    const at = tabs.findIndex((t) => t.id === tab);
    const target = { ArrowRight: (at + 1) % tabs.length, ArrowLeft: (at - 1 + tabs.length) % tabs.length, Home: 0, End: tabs.length - 1 }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    const next = tabs[target].id;
    onTab(next);
    document.getElementById(`tab-${next}`)?.focus();
  }
  return (
    <div role="tablist" aria-label={label} className="mb-5 flex gap-1 border-b border-line">
      {tabs.map((t) => (
        <button
          key={t.id}
          id={`tab-${t.id}`}
          type="button"
          role="tab"
          aria-selected={tab === t.id}
          aria-controls={`panel-${t.id}`}
          tabIndex={tab === t.id ? 0 : -1}
          onClick={() => onTab(t.id)}
          onKeyDown={onKey}
          className={`-mb-px rounded-t-sm border-b-2 px-4 py-2 font-semibold ${tab === t.id ? 'border-primary text-primary' : 'border-transparent text-ink-soft hover:text-ink'}`}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}
