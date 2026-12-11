import { card } from '../ui.js';

/** `anchors`: each screenshot gets the id `shot-<id>` and can take focus, so the coach's sources can go to it. */
export function ScreenshotList({ shots, href, id = 'lesson-shots', anchors = false }) {
  return (
    <section aria-labelledby={id} className={card}>
      <h2 id={id} className="mb-3 text-lg font-bold">Screenshots</h2>
      {shots.length === 0 ? (
        <p className="text-ink-soft">This lesson has no screenshots.</p>
      ) : (
        <ol className="space-y-5">
          {shots.map((m) => (
            <li key={m.id} id={anchors ? `shot-${m.id}` : undefined} tabIndex={anchors ? -1 : undefined}
              className="scroll-mt-20 rounded-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-primary">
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
