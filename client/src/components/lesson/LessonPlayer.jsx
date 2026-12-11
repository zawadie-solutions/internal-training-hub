import MuxPlayer from '@mux/mux-player-react/lazy';

/**
 * Signed playback only. Tracking is off, so nothing is sent to Mux Data.
 * `onError` and `onPlaying` let the page ask for fresh tokens after an expiry and reset its counter after a good start.
 * `startTime` is where the video starts each time it loads. `events` are more player handlers, for the page that
 * records what is watched. `playerRef` (optional) receives the player element, so the page can move it to a time.
 */
export default function LessonPlayer({ playback, title, onError, onPlaying, startTime, events, playerRef }) {
  return (
    <MuxPlayer
      {...events}
      ref={playerRef}
      startTime={startTime || undefined}
      playbackId={playback.playbackId}
      // One prop each: they become attributes, so fresh tokens reload the video. The `tokens` object prop does not.
      playbackToken={playback.tokens.playback}
      thumbnailToken={playback.tokens.thumbnail}
      storyboardToken={playback.tokens.storyboard}
      streamType="on-demand"
      metadata={{ video_title: title }}
      disableTracking
      disableCookies
      accentColor="#bb0045"
      onError={onError}
      // The page's own handler for this event (in `events`) runs too.
      onPlaying={(event) => { events?.onPlaying?.(event); onPlaying?.(event); }}
      style={{ aspectRatio: '16 / 9', width: '100%', borderRadius: 12 }}
    />
  );
}
