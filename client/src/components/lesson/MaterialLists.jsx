import { card } from '../ui.js';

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
