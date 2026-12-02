import { existsSync } from 'node:fs';
import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import { healthRouter } from './routes/health.js';

export function createApp({ db, config, storage, clientDir }) {
  const app = express();
  app.set('trust proxy', 1);

  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        styleSrc: ["'self'"],
        fontSrc: ["'self'"],
        upgradeInsecureRequests: config.production ? [] : null,
      },
    },
  }));

  app.use('/api/health', healthRouter({ db, storage }));
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

  if (existsSync(path.join(clientDir, 'index.html'))) {
    app.use(express.static(clientDir, { index: false }));
    app.get('/{*page}', (_req, res) => res.sendFile('index.html', { root: clientDir }));
  }

  app.use((err, _req, res, next) => {
    console.error('[app] request failed:', err.message);
    if (res.headersSent) return next(err);
    res.status(err.status || 500).json({ error: 'Something went wrong. Try again shortly.' });
  });
  return app;
}
