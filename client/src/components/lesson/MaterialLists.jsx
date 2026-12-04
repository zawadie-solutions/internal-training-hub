import Icon from '../Icon.jsx';
import { card, smallButton } from '../ui.js';

/** `href(id)` gives the download address: the lead preview and the learner pages use different routes. */
export function SopList({ sops, href, id = 'lesson-sops', emptyText = 'This lesson has no SOPs.' }) {
  return (
    <section aria-labelledby={id} className={card}>
      <h2 id={id} className="mb-3 text-lg font-bold">SOPs</h2>
      {sops.length === 0 ? (
        <p className="text-ink-soft">{emptyText}</p>
      ) : (
        <ul className="space-y-2">
          {sops.map((m) => (
            <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line bg-surface-low p-3">
              <span className="flex min-w-0 items-center gap-2 font-semibold"><Icon name="description" className="shrink-0 text-primary" /><span className="min-w-0 break-all">{m.originalName}</span></span>
              <a href={href(m.id)} className={smallButton}>
                <Icon name="download" className="!text-base" />Download<span className="sr-only">: {m.originalName}</span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function ScreenshotList({ shots, href, id = 'lesson-shots' }) {
  return (
    <section aria-labelledby={id} className={card}>
      <h2 id={id} className="mb-3 text-lg font-bold">Screenshots</h2>
      {shots.length === 0 ? (
        <p className="text-ink-soft">This lesson has no screenshots.</p>
      ) : (
        <ol className="space-y-5">
          {shots.map((m) => (
            <li key={m.id}>
              <figure>
                <img src={href(m.id)} alt={m.caption} loading="lazy" className="max-h-[32rem] w-full rounded-sm border border-line bg-surface-low object-contain" />
                <figcaption className="mt-2 break-words font-semibold">{m.caption}</figcaption>
              </figure>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
