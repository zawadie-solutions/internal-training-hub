import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../../api.js';
import Notice from '../Notice.jsx';
import { ErrorState, Loading } from '../States.jsx';

// The player (and Mux's code) is fetched only when a page with a ready video is opened.
const LessonPlayer = lazy(() => import('./LessonPlayer.jsx'));

const MAX_REFRESHES = 3;
// Mux Player's muxCode values for token problems: missing, malformed, expired, audience missing or mismatched, subject mismatch.
const TOKEN_ERRORS = [2403201, 2412202, 2403210, 2403221, 2403222, 2403232];

/**
 * Asks `path` for signed tokens when it opens, and again if the player reports a token error. `playerRef` (optional)
 * receives the player element once it is shown. `onPhase` (optional) hears loading, ok, notice, error or none.
 */
export default function PlayerArea({ path, ready, title, notReadyText, startTime, events, playerRef, onPhase }) {
  const [state, setState] = useState({ phase: ready ? 'loading' : 'none' }); // loading | ok | notice | error | none
  const refreshes = useRef(0);
  const seq = useRef(0);
  const [stoppedAt, setStoppedAt] = useState(null);
  const onPhaseRef = useRef(onPhase);
  useEffect(() => { onPhaseRef.current = onPhase; });
  const phase = ready ? state.phase : 'none';
  useEffect(() => { onPhaseRef.current?.(phase); }, [phase]);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const playback = await api(path);
      if (mine === seq.current) setState({ phase: 'ok', playback });
    } catch (err) {
      if (mine !== seq.current) return;
      if (err instanceof ApiError && [409, 503].includes(err.status)) setState({ phase: 'notice', message: err.message });
      else setState({ phase: 'error', message: err.message });
    }
  }, [path]);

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
    // If fresh tokens make the player load the video again, it must start where it was, not at the old resume point.
    const at = event.target?.currentTime;
    if (at > 0) setStoppedAt(at);
    load();
  }

  if (!ready) return <Notice title="The video is not ready yet">{notReadyText}</Notice>;
  if (state.phase === 'loading') return <Loading label="Preparing the video…" />;
  if (state.phase === 'notice') return <Notice>{state.message}</Notice>;
  if (state.phase === 'error') return <ErrorState message={state.message} onRetry={() => { setState({ phase: 'loading' }); load(); }} />;
  if (state.phase !== 'ok') return null;
  return (
    <Suspense fallback={<Loading label="Loading the player…" />}>
      <LessonPlayer playback={state.playback} title={title} startTime={stoppedAt ?? startTime} events={events} playerRef={playerRef}
        onError={onPlayerError} onPlaying={() => { refreshes.current = 0; }} />
    </Suspense>
  );
}
