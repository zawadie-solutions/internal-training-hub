import MuxPlayer from '@mux/mux-player-react/lazy';

/**
 * Signed playback only. Tracking is off, so nothing is sent to Mux Data.
 * `onError` and `onPlaying` let the page ask for fresh tokens after an expiry and reset its counter after a good start.
 * `startTime` is where the video starts each time it loads. `events` are more player handlers, for the page that
 * records what is watched.
 */
export default function LessonPlayer({ playback, title, onError, onPlaying, startTime, events }) {
  return (
    <MuxPlayer
      {...events}
      startTime={startTime || undefined}
      playbackId={playback.playbackId}
      tokens={playback.tokens}
      streamType="on-demand"
      metadata={{ video_title: title }}
      disableTracking
      disableCookies
      accentColor="#bb0045"
      onError={onError}
      onPlaying={onPlaying}
      style={{ aspectRatio: '16 / 9', width: '100%', borderRadius: 12 }}
    />
  );
}
