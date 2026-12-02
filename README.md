# Internal Training Hub

Private training platform for Zawadie Solutions.

## Local setup
1. Node.js 22 and a MySQL or MariaDB server.
2. `npm install`, copy `.env.example` to `.env` and fill it in.
3. `npm run build`, then `npm run dev:api` (it reads `.env`; `npm start` does not). Migrations run at start.

## Tests
Set `TEST_DB_URL` to an account that may create and drop databases, then `npm test`.

## Deployment (Hostinger)
- Node.js web app from this repository, Node 22, framework Express (or Other).
- Build command `npm run build`, entry file `server/index.js`. Every push redeploys.
- Variables are set in hPanel. `UPLOAD_DIR` must be outside `hbuilds` and `public_html`.
- Cron (UTC), the command from section 11 of the specification (`docs/requirements.md`), with Node 22.
- Check `/api/health`.

## Key rotation, backup and restore
Written and tested in milestone M5.
