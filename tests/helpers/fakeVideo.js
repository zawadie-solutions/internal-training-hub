/** An in-memory stand-in for the Mux adapter. Records every call; failNext(method, error) makes the next call throw. */
export function fakeVideo({ available = true } = {}) {
  const calls = [];
  const failures = new Map();
  let uploads = 0;
  const hooks = new Map();
  const answers = new Map();      // name -> queue of answers that replace the normal result, one per call
  const run = async (name, args, result) => {
    calls.push({ name, args });
    if (hooks.has(name)) { const hook = hooks.get(name); hooks.delete(name); await hook(...args); }
    if (failures.has(name)) { const error = failures.get(name); failures.delete(name); throw error; }
    if (answers.get(name)?.length) return answers.get(name).shift();
    return typeof result === 'function' ? result() : result;
  };
  const video = {
    available,
    calls,
    assets: new Map(),            // assetId -> normalized asset a test wants getAsset to return
    uploadsById: new Map(),       // uploadId -> { id, status, assetId, url }
    onCall: (name, fn) => hooks.set(name, fn),   // runs fn(...args) once, inside the next call to `name`, before it answers
    failNext: (name, error) => failures.set(name, error),
    // The next calls to `name` answer with these values in order (null stands for Mux answering 404: the adapter returns null for a gone upload or asset).
    answerNext: (name, ...values) => answers.set(name, [...(answers.get(name) ?? []), ...values]),
    clearAnswers: () => { answers.clear(); failures.clear(); hooks.clear(); },
    callsTo: (name) => calls.filter((c) => c.name === name),
    createUpload: async (args) => run('createUpload', args, () => {
      uploads += 1;
      const upload = { id: `up_${uploads}`, status: 'waiting', assetId: null, url: `https://storage.example/upload-${uploads}` };
      video.uploadsById.set(upload.id, upload);
      return { uploadId: upload.id, url: upload.url };
    }),
    getUpload: async (id) => run('getUpload', [id], () => video.uploadsById.get(id) ?? { id, status: 'timed_out', assetId: null, url: null }),
    // Like the adapter: a refusal that means "nothing to cancel" (400 not waiting, 404 gone, 409 already cancelled) is swallowed.
    cancelUpload: async (id) => {
      try { return await run('cancelUpload', [id], undefined); } catch (err) { if (![400, 404, 409].includes(err?.status)) throw err; return undefined; }
    },
    getAsset: async (id) => run('getAsset', [id], () => video.assets.get(id) ?? null),
    deleteAsset: async (id) => run('deleteAsset', [id], undefined),
    verifyWebhook: async (raw, headers) => run('verifyWebhook', [raw, headers], () => JSON.parse(Buffer.from(raw).toString('utf8'))),
    signPlayback: async (playbackId, seconds) => run('signPlayback', [playbackId, seconds], { playback: `v-${playbackId}`, thumbnail: `t-${playbackId}`, storyboard: `s-${playbackId}` }),
    transcriptUrl: async (playbackId, trackId) => run('transcriptUrl', [playbackId, trackId], `https://stream.example/${playbackId}/text/${trackId}.vtt?token=x`),
  };
  return video;
}
