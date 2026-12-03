import Icon from './Icon.jsx';

/** Amber warning notice. The icon is decorative (Icon hides it from screen readers); the words carry the meaning. */
export default function Notice({ title, children }) {
  return (
    <div role="status" className="flex items-start gap-3 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-amber-800">
      <Icon name="warning" className="mt-0.5 shrink-0 text-amber-600" />
      <div className="min-w-0">
        {title && <p className="font-bold text-amber-900">{title}</p>}
        <p>{children}</p>
      </div>
    </div>
  );
}
