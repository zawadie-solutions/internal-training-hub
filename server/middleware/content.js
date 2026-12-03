import { contentAccess } from '../services/permissions.js';

/** Use after requireAuth. Sets req.access, or answers 404 when the person may not manage the thing. */
export const loadAccess = (kind, param = 'id') => async (req, res, next) => {
  const access = await contentAccess(req.app.locals.db, req.auth.user, kind, req.params[param]);
  if (!access) return res.status(404).json({ error: 'Not found.' });
  req.access = access;
  return next();
};
