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

## Video (Mux)
Video is optional locally: with every `MUX_*` value empty the app works without it and video endpoints answer 503 "Video is not set up on this server". Documents, screenshots and courses still work.

To use video:
1. In company-owned Mux accounts create two separate environments, Development and Production.
2. In each environment create an access token (`MUX_TOKEN_ID`, `MUX_TOKEN_SECRET`), a signing key (`MUX_SIGNING_KEY_ID`; paste the base64 private key exactly as the dashboard shows it into `MUX_SIGNING_PRIVATE_KEY`) and a webhook for `APP_URL/api/webhooks/mux`. The signing secret belongs to the endpoint (`MUX_WEBHOOK_SECRET`).
3. Locally also set `MUX_TEST_ASSETS=true` (test videos are watermarked, 10 seconds long and deleted after 24 hours). Never set it in production; the app refuses it there. Never put production keys in chat.

Notes:
- A webhook cannot reach `localhost`. Either forward Mux's events with the Mux CLI (see Mux's documentation for local webhook forwarding; its secret is per environment), or wait up to 10 minutes plus the next cron run for the `reconcile_videos` job to repair the state.
- `MUX_MAX_VIDEOS` is the most videos the app keeps (default 10, `0` means no limit). The spec assumes the free plan's 10; Mux's current pricing pages show no such cap, so confirm it on the account.
- Uploaded documents and screenshots live in `UPLOAD_DIR/materials` and are served only through authenticated routes.
- `npm run worker` must run (cron in production) for transcripts, document text extraction, `reconcile_videos` and the daily `cleanup`.
- Mux Player is in maintenance mode (Mux recommends Video.js for new projects). The spec names Mux Player and it supports React 19, so it is used; switching later means changing one component.

### Real Mux check (needs your Development environment; not done yet)
Put the Development values in the git-ignored `.env` with `MUX_TEST_ASSETS=true`, then record each answer in the roadmap's section 2 list of unconfirmed items.
1. Upload a short video from the lesson editor. Status moves Uploading, Processing, Ready. Does a test-asset direct upload work? If not, use a real short video.
2. With webhooks reaching the app, check that `video.upload.asset_created`, `video.asset.ready`, `video.asset.errored` (use a corrupt file) and `video.asset.track.ready` match the shapes in `tests/fixtures/mux-events.js`. Fix the fixtures and `server/services/videoEvents.js` for any difference and add a test.
3. Does the generated English caption track appear, and does the transcript download work with the signed token? Is the stored-video limit real on this account, and what error appears at the cap?
4. Does the preview play with the tokens? Does `https://stream.mux.com/<playback id>.m3u8` give 403 with no token, an expired token and a wrongly signed token? Confirm the playback ID is signed-only. This also proves that the custom RS256 signer in `server/video/mux.js` (token `kid` in header and payload; the SDK puts it only in the payload) is accepted by Mux.
5. Open the browser console on the editor and the preview. The policy follows Mux's documented one (https://www.mux.com/docs/core/content-security-policy: `https://*.mux.com` in `connect-src`, `media-src` and `form-action`, `https://image.mux.com` in `img-src`, `https://storage.googleapis.com` in `connect-src` and `form-action`, `worker-src blob:`, plus inline `<style>` elements). List every remaining violation (expected: Mux Data `*.litix.io`, which is switched off and deliberately not allowed, the Google Cast script, inline style attributes). Change the policy only as far as needed, keep `tests/csp.test.js` green, and allow no wildcard other than `https://*.mux.com`.
6. Start a large upload, switch the network off for a minute and on again. Does it resume? Reload mid-upload and choose the same file: does Continue upload resume the same Mux upload? If not, switch the component to `@mux/upchunk`.
7. Delete a draft video: the Mux asset disappears from the dashboard. Delete a draft that shares its video with a published version: the asset stays.
8. Note any 429 or plan error from Mux and that the app showed the safe message.

## Deployment (Hostinger)
- Node.js web app from this repository, Node 22, framework Express (or Other).
- Build command `npm run build`, entry file `server/index.js`. Every push redeploys.
- Variables are set in hPanel. `UPLOAD_DIR` must be outside `hbuilds` and `public_html`.
- Cron (UTC), the command from section 11 of the specification (`docs/requirements.md`), with Node 22.
- In production these are required: `APP_URL` (must start with `https://`), `DB_HOST`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `UPLOAD_DIR`, `SESSION_SECRET`, `SMTP_HOST`, `SMTP_USER`, `SMTP_PASSWORD` and `MAIL_FROM` (`MAIL_FROM` is also required whenever `SMTP_HOST` is set), and the five Mux values `MUX_TOKEN_ID`, `MUX_TOKEN_SECRET`, `MUX_WEBHOOK_SECRET`, `MUX_SIGNING_KEY_ID` and `MUX_SIGNING_PRIVATE_KEY` (`MUX_TEST_ASSETS=true` is refused in production). Set `BOOTSTRAP_ADMIN_EMAIL` for the first start. The cron worker sends the email.
- `NODE_ENV=production` is required on the host. Without it the app refuses to start with an `https://` `APP_URL`, so mail, secure cookies and the other production checks cannot be skipped.
- Check `/api/health`.

## Key rotation, backup and restore
Written and tested in milestone M5.
