import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../../api.js';
import Icon from '../Icon.jsx';
import Notice from '../Notice.jsx';
import { ErrorState, Loading } from '../States.jsx';
import { card, smallButton } from '../ui.js';

// The player (and Mux's code) is fetched only when a preview with a ready video is opened.
const LessonPlayer = lazy(() => import('./LessonPlayer.jsx'));

const MAX_REFRESHES = 3;
// Mux Player's muxCode values for token problems: missing, malformed, expired, audience missing or mismatched, subject mismatch.
const TOKEN_ERRORS = [2403201, 2412202, 2403210, 2403221, 2403222, 2403232];

/** The video area: asks for signed tokens when it opens, and again if the player reports an error (an expired token). */
function PlayerArea({ lessonId, version }) {
  const ready = version.video?.status === 'ready';
  const [state, setState] = useState({ phase: ready ? 'loading' : 'none' }); // loading | ok | notice | error | none
  const refreshes = useRef(0);
  const seq = useRef(0);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const playback = await api(`/lessons/${lessonId}/playback?versionId=${version.id}`);
      if (mine === seq.current) setState({ phase: 'ok', playback });
    } catch (err) {
      if (mine !== seq.current) return;
      if (err instanceof ApiError && [409, 503].includes(err.status)) setState({ phase: 'notice', message: err.message });
      else setState({ phase: 'error', message: err.message });
    }
  }, [lessonId, version.id]);

  useEffect(() => {
    refreshes.current = 0;
    if (ready) { setState({ phase: 'loading' }); load(); }
    else setState({ phase: 'none' });
    return () => { seq.current += 1; };
  }, [ready, load]);

  // Fresh tokens only for token problems (expired, missing, malformed, wrong playback ID), and only a few times in a row:
  // a broken video must not loop. A successful start resets the count (the next expiry gets its own refreshes).
  function onPlayerError(event) {
    const error = event?.detail ?? event?.target?.error;
    if (!TOKEN_ERRORS.includes(error?.muxCode)) return;
    if (refreshes.current >= MAX_REFRESHES) return;
    refreshes.current += 1;
    load();
  }

  if (!version.video) return null;
  if (!ready) return <Notice title="The video is not ready yet">It is still being processed, or it failed. The Edit tab shows the status.</Notice>;
  if (state.phase === 'loading') return <Loading label="Preparing the video…" />;
  if (state.phase === 'notice') return <Notice>{state.message}</Notice>;
  if (state.phase === 'error') return <ErrorState message={state.message} onRetry={() => { setState({ phase: 'loading' }); load(); }} />;
  if (state.phase !== 'ok') return null;
  return (
    <Suspense fallback={<Loading label="Loading the player…" />}>
      <LessonPlayer playback={state.playback} title={version.title} onError={onPlayerError} onPlaying={() => { refreshes.current = 0; }} />
    </Suspense>
  );
}

/** The Preview tab: the lesson as learners will see it (no coach panel in V1). */
export default function LessonPreview({ lesson, version }) {
  const byPosition = (a, b) => a.position - b.position || a.id - b.id;
  // The course's SOPs first, then any that belong to this lesson alone.
  const sops = [...version.courseMaterials, ...version.materials.filter((m) => m.type === 'sop').sort(byPosition)];
  const shots = version.materials.filter((m) => m.type === 'screenshot').sort(byPosition);

  return (
    <div className="space-y-6">
      <p className="rounded-sm border border-line bg-surface-low px-3 py-2 text-ink-soft">
        This is how the lesson looks to learners. Only your team and administrators can see a draft.
      </p>

      <PlayerArea lessonId={lesson.id} version={version} />

      <article className={card}>
        <h2 className="break-words text-2xl font-bold tracking-tight">{version.title}</h2>
        {version.summary && <p className="mt-2 whitespace-pre-line break-words text-ink-soft">{version.summary}</p>}
      </article>

      <section aria-labelledby="preview-sops" className={card}>
        <h2 id="preview-sops" className="mb-3 text-lg font-bold">SOPs</h2>
        {sops.length === 0 ? (
          <p className="text-ink-soft">This lesson has no SOPs.</p>
        ) : (
          <ul className="space-y-2">
            {sops.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line bg-surface-low p-3">
                <span className="flex min-w-0 items-center gap-2 font-semibold"><Icon name="description" className="shrink-0 text-primary" /><span className="min-w-0 break-all">{m.originalName}</span></span>
                <a href={`/api/materials/${m.id}/download`} className={smallButton}>
                  <Icon name="download" className="!text-base" />Download<span className="sr-only">: {m.originalName}</span>
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="preview-shots" className={card}>
        <h2 id="preview-shots" className="mb-3 text-lg font-bold">Screenshots</h2>
        {shots.length === 0 ? (
          <p className="text-ink-soft">This lesson has no screenshots.</p>
        ) : (
          <ol className="space-y-5">
            {shots.map((m) => (
              <li key={m.id}>
                <figure>
                  <img src={`/api/materials/${m.id}/download`} alt={m.caption} loading="lazy" className="max-h-[32rem] w-full rounded-sm border border-line bg-surface-low object-contain" />
                  <figcaption className="mt-2 break-words font-semibold">{m.caption}</figcaption>
                </figure>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}
