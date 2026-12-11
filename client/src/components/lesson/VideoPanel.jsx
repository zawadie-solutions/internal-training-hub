import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api.js';
import { usePolling } from '../../usePolling.js';
import { useUnsavedWarning } from '../../useUnsavedWarning.js';
import Icon from '../Icon.jsx';
import Notice from '../Notice.jsx';
import { Loading } from '../States.jsx';
import { card, primaryButton, smallDangerButton } from '../ui.js';
import ConfirmDialog from './ConfirmDialog.jsx';
import { formatClock } from './format.js';

// The uploader is a web component with its own code: load it only when someone can upload.
const MuxUploader = lazy(() => import('@mux/mux-uploader-react'));

const GIVE_UP_AFTER_MS = 30 * 60 * 1000;
const NOT_SET_UP = 'Video is not set up on this server. SOP lessons and screenshots still work. Ask whoever runs the server to add the Mux settings.';

const PHASE_WORDS = { Uploading: 'Uploading', Processing: 'Processing', Ready: 'Ready', Failed: 'Failed' };

function phaseOf(video, uploadDone) {
  if (video.status === 'errored') return 'Failed';
  if (video.status === 'ready') return 'Ready';
  if (video.status === 'processing' || uploadDone) return 'Processing';
  return 'Uploading';
}

const phaseStyle = {
  Uploading: 'bg-surface-high text-ink',
  Processing: 'bg-amber-50 border border-amber-200 text-amber-800',
  Ready: 'bg-success-soft text-success',
  Failed: 'bg-danger-soft text-danger',
};

/** Step 1 of the editor: upload to Mux, watch the status, delete. Video never passes through our server. */
export default function VideoPanel({ version, onChanged, onGuard }) {
  const isDraft = version.status === 'draft';
  const [video, setVideo] = useState(version.video);
  const [usage, setUsage] = useState(undefined); // undefined while loading; null if it could not be read; else { available, stored, limit }
  const [alertText, setAlertText] = useState('');
  const [percent, setPercent] = useState(null);
  const [uploading, setUploading] = useState(false); // the browser is sending (or about to send) the file right now
  const [uploadDone, setUploadDone] = useState(false);
  const [timedOut, setTimedOut] = useState(false);
  const [dialog, setDialog] = useState(null); // 'delete' | 'again'
  const videoRef = useRef(version.video);
  const pollStart = useRef(null);
  const loadSeq = useRef(0);
  const heading = useRef(null);

  const createdHere = useRef(false); // this panel created the row (in this session) and has not deleted it
  const uploadingRef = useRef(false);

  // The page reloads the version after actions and polls; take its video, except a reload that still shows no video
  // (it may have been read before the row was created) while this panel has a created row or an upload running.
  useEffect(() => {
    if (!version.video && videoRef.current && (createdHere.current || uploadingRef.current)) return;
    setVideo(version.video);
    videoRef.current = version.video;
  }, [version.video]);

  // A running upload: the page blocks switching versions, and leaving the tab asks first.
  useUnsavedWarning(uploading);
  useEffect(() => {
    uploadingRef.current = uploading;
    onGuard?.('upload', uploading);
    return () => onGuard?.('upload', false);
  }, [uploading, onGuard]);
  const setBoth = (next) => { videoRef.current = next; setVideo(next); };

  const loadUsage = useCallback(async () => {
    try { setUsage(await api('/videos/usage')); } catch { setUsage(null); }
  }, []);
  const needsUsage = isDraft && (!video || video.status === 'uploading');
  useEffect(() => { if (needsUsage) loadUsage(); }, [needsUsage, loadUsage]);

  const loadVideo = useCallback(async () => {
    const current = videoRef.current;
    if (!current) return;
    const mine = ++loadSeq.current;
    try {
      const { video: fresh } = await api(`/videos/${current.id}`);
      if (mine !== loadSeq.current) return;
      const changed = fresh.status !== current.status || fresh.transcriptStatus !== current.transcriptStatus || fresh.transcriptChecked !== current.transcriptChecked;
      setBoth(fresh);
      if (changed) await onChanged(); // problems and the transcript panel depend on it
    } catch {
      // A failed poll is retried on the next tick; the page keeps showing the last known status.
    }
  }, [onChanged]);

  const polling = !!video && !timedOut
    && (['uploading', 'processing'].includes(video.status) || (video.status === 'ready' && video.transcriptStatus === 'pending'));
  // The 30 minutes count from when polling started or the status last changed, not from when the row was created.
  useEffect(() => { pollStart.current = polling ? Date.now() : null; }, [polling, video?.status, video?.transcriptStatus]);
  usePolling(() => {
    if (pollStart.current && Date.now() - pollStart.current > GIVE_UP_AFTER_MS) { setTimedOut(true); return; }
    loadVideo();
  }, polling, 5000);
  useEffect(() => { setTimedOut(false); }, [video?.id]);

  // The uploader asks for its address when a file is chosen. A video row that already exists (a retry, or an interrupted
  // upload) gets a fresh address for the same Mux upload; otherwise the row is created first.
  const endpoint = useCallback(async () => {
    setAlertText('');
    setUploadDone(false);
    setPercent(null);
    setUploading(true);
    try {
      if (videoRef.current) {
        const { uploadUrl } = await api(`/videos/${videoRef.current.id}/upload-url`, { method: 'POST' });
        return uploadUrl;
      }
      const { video: created, uploadUrl } = await api('/videos', { method: 'POST', body: { versionId: version.id } });
      createdHere.current = true;
      setBoth(created);
      loadUsage();
      return uploadUrl;
    } catch (err) {
      setUploading(false);
      setAlertText(err.message); // 409 storage full, 503 not set up, and the like
      throw err;
    }
  }, [version.id, loadUsage]);

  function onSuccess() {
    setUploading(false);
    setUploadDone(true);
    loadVideo();
  }
  function onUploadError(event) {
    setUploading(false);
    setAlertText(`The upload stopped: ${(event.detail?.message ?? 'unknown problem').replace(/[.\s]+$/, '')}. Choose the file again to retry.`);
  }

  async function removeVideo() {
    await api(`/videos/${video.id}`, { method: 'DELETE', body: { confirm: true } });
    setDialog(null);
    createdHere.current = false;
    setBoth(null);
    setUploadDone(false);
    setUploading(false);
    setAlertText('');
    await onChanged();
    heading.current?.focus();
  }

  const phase = video ? phaseOf(video, uploadDone) : null;
  // Not before the usage answer is in: a flash of the uploader (and loading its code) on a server without Mux would be wrong.
  const showUploader = isDraft && usage !== undefined && usage?.available !== false && (!video || (video.status === 'uploading' && !uploadDone));
  const checkingSetup = isDraft && usage === undefined && (!video || video.status === 'uploading');
  const interrupted = video?.status === 'uploading' && !uploading && !uploadDone;

  return (
    <section aria-labelledby="video-heading" className={card}>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <span className="rounded-sm bg-surface-high px-2 py-0.5 text-xs font-bold">Step 1</span>
        <h2 id="video-heading" ref={heading} tabIndex={-1} className="text-lg font-bold focus:outline-none">Video</h2>
        {phase && <span className={`rounded-sm px-2 py-0.5 text-xs font-semibold ${phaseStyle[phase]}`}>{PHASE_WORDS[phase]}</span>}
      </div>

      <p role="status" className="sr-only">{phase ?? ''}</p>
      {alertText && <p role="alert" className="mb-4 rounded-sm border border-danger bg-danger-soft px-3 py-2 text-danger">{alertText}</p>}

      {!video && !isDraft && <p className="text-ink-soft">This version has no video.</p>}

      {!video && isDraft && usage?.available === false && <Notice title="Video is not set up">{NOT_SET_UP}</Notice>}

      {video && (
        <div className="space-y-3">
          {phase === 'Uploading' && !interrupted && <p>Uploading the video. Keep this page open until the upload is complete.</p>}
          {interrupted && (
            <Notice title="The upload did not finish">Choose the same file again to continue.</Notice>
          )}
          {phase === 'Processing' && <p>Mux is preparing the video. This usually takes a few minutes.</p>}
          {phase === 'Ready' && (
            <p>
              The video is ready{video.durationSeconds ? <> and runs for {formatClock(video.durationSeconds * 1000)}</> : null}.
              {' '}Use the Preview tab to watch it.
            </p>
          )}
          {phase === 'Failed' && (
            <div className="space-y-3">
              <p className="rounded-sm border border-danger bg-danger-soft px-3 py-2 text-danger">
                The video could not be processed{video.errorMessage ? `: ${video.errorMessage}` : '.'}
              </p>
              {isDraft && (
                <button type="button" onClick={() => setDialog('again')} className={primaryButton}>
                  <Icon name="upload" />Upload again
                </button>
              )}
            </div>
          )}
          {timedOut && (
            <Notice title="This is taking longer than usual">Check back later; the system keeps trying in the background.</Notice>
          )}
        </div>
      )}

      {checkingSetup && <div className="mt-4"><Loading label="Checking video storage…" /></div>}

      {showUploader && (
        <div className="mt-4 space-y-3">
          {usage && usage.available && (
            <p className="text-sm text-ink-soft">Videos stored: {usage.stored}{usage.limit ? ` of ${usage.limit}` : ''}</p>
          )}
          <Suspense fallback={<Loading label="Loading the uploader…" />}>
            <MuxUploader
              endpoint={endpoint}
              onSuccess={onSuccess}
              onUploadError={onUploadError}
              onProgress={(e) => setPercent(Math.round(Number(e.detail)))}
              style={{ '--progress-bar-fill-color': '#e51a5a', width: '100%' }}
            />
          </Suspense>
          {percent !== null && uploading && <p className="text-sm font-semibold">Uploading: {percent}%</p>}
        </div>
      )}

      {isDraft && video && phase !== 'Failed' && (
        <div className="mt-4">
          <button type="button" onClick={() => setDialog('delete')} className={smallDangerButton}>
            <Icon name="delete" className="!text-base" />Delete video
          </button>
        </div>
      )}

      {dialog === 'delete' && (
        <ConfirmDialog title="Delete the video?" confirmLabel="Delete video" busyLabel="Deleting…" onConfirm={removeVideo} onClose={() => setDialog(null)}>
          <p>This removes the video, and its transcript, from this draft.</p>
          <p className="text-ink-soft">The video is also removed from Mux, unless another version of this lesson still uses it.</p>
        </ConfirmDialog>
      )}
      {dialog === 'again' && (
        <ConfirmDialog title="Upload the video again?" confirmLabel="Remove and upload again" busyLabel="Removing…" onConfirm={removeVideo} onClose={() => setDialog(null)}>
          <p>The video that failed is removed so you can upload a new file.</p>
        </ConfirmDialog>
      )}
    </section>
  );
}
