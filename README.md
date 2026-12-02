# Internal Training Hub

Private training platform for Zawadie Solutions.

## Local setup
1. Node.js 22 and a MySQL or MariaDB server.
2. `npm install`, then copy `.env.example` to `.env`.
3. Fill in `.env`. Set `SESSION_SECRET` (at least 32 characters; make one with `node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"`) and `BOOTSTRAP_ADMIN_EMAIL` to your address, plus the database and `UPLOAD_DIR` values. Leave `SMTP_HOST` empty locally.
4. `npm run build`, then `npm run dev:api` (it reads `.env`; `npm start` does not). Migrations run at start.
5. With the app running, run `npm run worker`. The worker sends the first admin's invitation: with no SMTP settings it is saved as a text file in `UPLOAD_DIR/dev-mail`. Open the file, copy the link into the browser and choose a password. Run `npm run worker` again whenever you invite someone.

## Tests
Set `TEST_DB_URL` to an account that may create and drop databases, then `npm test`.

## Deployment (Hostinger)
- Node.js web app from this repository, Node 22, framework Express (or Other).
- Build command `npm run build`, entry file `server/index.js`. Every push redeploys.
- Variables are set in hPanel. `UPLOAD_DIR` must be outside `hbuilds` and `public_html`.
- Cron (UTC), the command from section 11 of the specification (`docs/requirements.md`), with Node 22.
- In production these are required: `APP_URL` (must start with `https://`), `DB_HOST`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `UPLOAD_DIR`, `SESSION_SECRET`, `SMTP_HOST`, `SMTP_USER`, `SMTP_PASSWORD` and `MAIL_FROM` (`MAIL_FROM` is also required whenever `SMTP_HOST` is set). Set `BOOTSTRAP_ADMIN_EMAIL` for the first start. The cron worker sends the email.
- `NODE_ENV=production` is required on the host. Without it the app refuses to start with an `https://` `APP_URL`, so mail, secure cookies and the other production checks cannot be skipped.
- Check `/api/health`.

## Key rotation, backup and restore
Written and tested in milestone M5.
