import MuxPlayer from '@mux/mux-player-react/lazy';

/**
 * Signed playback only. Tracking is off, so nothing is sent to Mux Data.
 * `onError` and `onPlaying` let the page ask for fresh tokens after an expiry and reset its counter after a good start.
 */
export default function LessonPlayer({ playback, title, onError, onPlaying }) {
  return (
    <MuxPlayer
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
