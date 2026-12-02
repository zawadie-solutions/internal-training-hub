import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import nodemailer from 'nodemailer';

/**
 * With SMTP settings, mail goes out through Nodemailer. In development without them, each message is written
 * to UPLOAD_DIR/dev-mail so an invite can be completed on localhost. Nothing is ever written to the console.
 */
export function createMailer(config) {
  if (config.smtp) {
    const { host, port, user, password, from } = config.smtp;
    const transport = nodemailer.createTransport({ host, port, secure: port === 465, requireTLS: port !== 465, auth: { user, pass: password } });
    return { send: ({ to, subject, text }) => transport.sendMail({ from, to, subject, text }) };
  }
  if (config.production) throw new Error('SMTP is not configured.');

  const dir = path.join(config.uploadDir, 'dev-mail');
  return {
    async send({ to, subject, text }) {
      await mkdir(dir, { recursive: true });
      const name = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomBytes(3).toString('hex')}.txt`;
      await writeFile(path.join(dir, name), `To: ${to}\nSubject: ${subject}\n\n${text}\n`, 'utf8');
    },
  };
}
