import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { aiUsageReport } from '../services/aiUsage.js';

/** Admin-only screens (FR-ADM-03). Leads and learners get 403. */
export function adminRouter({ db, config }) {
  const router = Router();
  router.use(requireAuth, requireRole('admin'));
  router.get('/ai-usage', async (_req, res) => res.json(await aiUsageReport(db, config)));
  return router;
}
