import express from 'express';
import { handleMuxEvent } from '../services/videoEvents.js';

/** Mounted before express.json(): the signature covers the exact bytes, so the body stays raw here. */
export function muxWebhook({ db, video }) {
  const router = express.Router();
  router.post('/mux', express.raw({ type: () => true, limit: '1mb' }), async (req, res) => {
    if (!video.available) return res.status(503).json({ error: 'Video is not set up on this server.' });
    let event;
    try {
      event = await video.verifyWebhook(req.body, req.headers);
    } catch {
      // Whatever the SDK threw (bad signature, unreadable body, missing header), it is a refusal, never a server error.
      return res.status(400).json({ error: 'Invalid signature.' });
    }
    // An event without an id cannot be deduplicated: never store or process it.
    if (event?.id === undefined || event?.id === null || event.id === '') return res.json({ ok: true, ignored: true });
    try {
      await db.transaction(async (tx) => {
        const stored = await tx.query('INSERT IGNORE INTO webhook_events (provider, event_id) VALUES (?, ?)', ['mux', String(event.id)]);
        if (stored.affectedRows === 0) return;                 // a repeat: already handled
        await handleMuxEvent(tx, event);
      });
    } catch (err) {
      console.error('[webhook] could not handle a Mux event:', err.message);
      return res.status(500).json({ error: 'Could not handle the event.' });  // rolled back: Mux will retry
    }
    return res.json({ ok: true });
  });
  return router;
}
