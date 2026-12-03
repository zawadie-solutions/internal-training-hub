import MuxPlayer from '@mux/mux-player-react/lazy';

/** Signed playback only. Tracking is off, so nothing is sent to Mux Data. `onError` lets the page ask for fresh tokens. */
export default function LessonPlayer({ playback, title, onError }) {
  return (
    <MuxPlayer
      playbackId={playback.playbackId}
      tokens={playback.tokens}
      streamType="on-demand"
      metadata={{ video_title: title }}
      disableTracking
      disableCookies
      disableRemotePlayback
      accentColor="#bb0045"
      onError={onError}
      style={{ aspectRatio: '16 / 9', width: '100%', borderRadius: 12 }}
    />
  );
}
