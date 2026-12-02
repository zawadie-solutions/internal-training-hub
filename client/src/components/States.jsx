import Icon from './Icon.jsx';

const card = 'rounded-md border border-line bg-surface p-8 text-center';

export function Loading({ label = 'Loading…' }) {
  return (
    <div className={card} role="status" aria-live="polite">
      <Icon name="progress_activity" className="animate-spin text-primary" />
      <p className="mt-2 text-ink-soft">{label}</p>
    </div>
  );
}

export function EmptyState({ title, text, action }) {
  return (
    <div className={card}>
      <Icon name="inbox" className="text-ink-soft" />
      <h2 className="mt-2 text-lg font-bold">{title}</h2>
      {text && <p className="mt-1 text-ink-soft">{text}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function ErrorState({ message = 'Something went wrong.', onRetry }) {
  return (
    <div className={card} role="alert">
      <Icon name="error" className="text-danger" />
      <h2 className="mt-2 text-lg font-bold text-danger">We could not load this</h2>
      <p className="mt-1 text-ink-soft">{message}</p>
      {onRetry && (
        <button type="button" onClick={onRetry} className="mt-4 rounded-sm bg-primary-fill px-4 py-2 font-semibold text-white">
          Try again
        </button>
      )}
    </div>
  );
}

export function NoAccess() {
  return (
    <div className={card} role="alert">
      <Icon name="lock" className="text-ink-soft" />
      <h2 className="mt-2 text-lg font-bold">You do not have access to this</h2>
      <p className="mt-1 text-ink-soft">Ask an administrator if you think you should.</p>
    </div>
  );
}
