import { existsSync } from 'node:fs';
import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import { loadSession, verifyCsrf, verifyOrigin } from './middleware/auth.js';
import { authRouter } from './routes/auth.js';
import { coursesRouter } from './routes/courses.js';
import { healthRouter } from './routes/health.js';
import { lessonsRouter } from './routes/lessons.js';
import { materialsRouter } from './routes/materials.js';
import { playbackRouter } from './routes/playback.js';
import { teamsRouter } from './routes/teams.js';
import { usersRouter } from './routes/users.js';
import { versionsRouter } from './routes/versions.js';
import { videosRouter } from './routes/videos.js';
import { muxWebhook } from './routes/webhooks.js';
import { createSessions } from './services/sessions.js';

export function errorHandler(err, _req, res, next) {
  if (res.headersSent) return next(err);
  if (err.publicMessage && err.status >= 400 && err.status < 600) {
    console.error('[app] video request refused:', err.message);
    return res.status(err.status).json({ error: err.publicMessage });
  }
  const status = err.status >= 400 && err.status < 500 ? err.status : 500;
  if (status === 500) console.error('[app] request failed:', err.message);
  return res.status(status).json({
    error: status === 500 ? 'Something went wrong. Try again shortly.' : 'The request could not be read.',
  });
}

export function createApp({ db, config, storage, clientDir, video }) {
  const app = express();
  app.set('trust proxy', 1);

  // Mux Player and the Mux uploader need these hosts (hosts inferred from Mux's documentation, which has no CSP page;
  // confirmed in a real browser at the M3 review). Nothing is added when Mux is not set up.
  const mux = config.mux
    ? {
        media: ['blob:', 'https://stream.mux.com'],
        img: ['https://image.mux.com'],
        connect: ['https://stream.mux.com', 'https://storage.googleapis.com'],
        worker: ['blob:'],
      }
    : { media: [], img: [], connect: [], worker: [] };

  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        styleSrc: ["'self'"],
        // Mux's custom elements (<mux-uploader>, <mux-player>) inject <style> elements into their shadow DOM, which
        // style-src 'self' blocks (the uploader then renders unstyled). Only <style> elements get 'unsafe-inline', and
        // only when Mux is set up; style-src (attributes, other sources) and script-src stay strict. The player also asks
        // for Google's Cast script (gstatic): that stays blocked by script-src 'self' and shows as a console error.
        ...(config.mux ? { styleSrcElem: ["'self'", "'unsafe-inline'"] } : {}),
        fontSrc: ["'self'"],
        mediaSrc: ["'self'", ...mux.media],
        imgSrc: ["'self'", 'data:', ...mux.img],
        connectSrc: ["'self'", ...mux.connect],
        ...(mux.worker.length ? { workerSrc: ["'self'", ...mux.worker] } : {}),
        upgradeInsecureRequests: config.production ? [] : null,
      },
    },
  }));

  const sessions = createSessions({ db, secret: config.sessionSecret });

  app.use('/api/health', healthRouter({ db, storage }));
  // Before express.json() and the session, origin and CSRF checks: the signature covers the raw bytes and Mux sends no cookie.
  app.use('/api/webhooks', muxWebhook({ db, video }));
  app.use('/api', express.json({ limit: '100kb' }), loadSession({ sessions }), verifyOrigin(config), verifyCsrf);
  app.use('/api/auth', authRouter({ db, config, sessions }));
  app.use('/api/users', usersRouter({ db, config }));
  app.use('/api/teams', teamsRouter({ db }));
  app.locals.db = db;
  app.locals.video = video; // for the content routers added in later tasks
  app.use('/api/courses', coursesRouter({ db }));
  app.use('/api/lessons', versionsRouter({ db, config, video })); // before lessonsRouter: its /:id/versions paths come first
  app.use('/api/lessons', playbackRouter({ db, video })); // before lessonsRouter, like versionsRouter
  app.use('/api/lessons', lessonsRouter({ db }));
  app.use('/api/videos', videosRouter({ db, config, video }));
  app.use('/api/materials', materialsRouter({ db, config }));
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

  if (existsSync(path.join(clientDir, 'index.html'))) {
    app.use(express.static(clientDir, { index: false }));
    app.get('/{*page}', (_req, res) => res.sendFile('index.html', { root: clientDir }));
  }

  app.use(errorHandler);
  return app;
}
