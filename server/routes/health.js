import { Router } from 'express';

export function healthRouter({ db, storage }) {
  const router = Router();
  router.get('/', async (_req, res) => {
    let database = 'ok';
    let lastFinishedAt = null;
    try {
      const [row] = await db.query('SELECT MAX(finished_at) AS at FROM worker_runs');
      lastFinishedAt = row.at ? row.at.toISOString() : null;
    } catch (err) {
      database = 'error';
      console.error('[health] database check failed:', err.message);
    }
    res.status(database === 'ok' ? 200 : 503).json({
      status: database === 'ok' ? 'ok' : 'degraded',
      database,
      uploads: { since: storage.createdAt },
      worker: { lastFinishedAt },
    });
  });
  return router;
}
