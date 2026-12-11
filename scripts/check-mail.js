import { loadConfig } from '../server/config.js';
import { createMailer } from '../server/services/mail.js';
import { checkMail } from '../server/services/checks.js';

// npm run check:mail -- you@example.com: sends one test email with the SMTP settings in .env (spec section 13).
try {
  const config = loadConfig();
  const { ok, message } = await checkMail({ mailer: createMailer(config), config, to: process.argv[2] });
  console.log(`[check:mail] ${ok ? 'OK' : 'FAILED'}: ${message}`);
  if (!ok) process.exitCode = 1;
} catch (err) {
  console.error(`[check:mail] ${err.message}`);
  process.exitCode = 1;
}
