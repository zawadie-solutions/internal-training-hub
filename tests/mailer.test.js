import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, test, vi } from 'vitest';

const sendMail = vi.fn(async () => ({}));
const createTransport = vi.fn(() => ({ sendMail }));
vi.mock('nodemailer', () => ({ default: { createTransport } }));

const { createMailer } = await import('../server/services/mail.js');

describe('mailer (spec section 3)', () => {
  test('sends through the configured SMTP server', async () => {
    const mailer = createMailer({
      smtp: { host: 'smtp.example.com', port: 465, user: 'hub', password: 'pw', from: 'Training Hub <hub@example.com>' },
    });
    await mailer.send({ to: 'ada@example.com', subject: 'Hello', text: 'Body' });
    expect(createTransport).toHaveBeenCalledWith({
      host: 'smtp.example.com', port: 465, secure: true, requireTLS: false, auth: { user: 'hub', pass: 'pw' },
    });
    expect(sendMail).toHaveBeenCalledWith({ from: 'Training Hub <hub@example.com>', to: 'ada@example.com', subject: 'Hello', text: 'Body' });
  });

  test('uses STARTTLS (not implicit TLS) on port 587', async () => {
    createTransport.mockClear();
    createMailer({ smtp: { host: 'h', port: 587, user: 'u', password: 'p', from: 'f@example.com' } });
    expect(createTransport.mock.calls[0][0]).toMatchObject({ secure: false, requireTLS: true });
  });

  test('without SMTP, development writes the message to a text file', async () => {
    const uploadDir = await mkdtemp(path.join(os.tmpdir(), 'ith-mail-'));
    const mailer = createMailer({ production: false, smtp: null, uploadDir });
    await mailer.send({ to: 'ada@example.com', subject: 'Welcome', text: 'Open https://x.example/invite#token=abc' });
    const files = await readdir(path.join(uploadDir, 'dev-mail'));
    expect(files).toHaveLength(1);
    const content = await readFile(path.join(uploadDir, 'dev-mail', files[0]), 'utf8');
    expect(content).toContain('To: ada@example.com');
    expect(content).toContain('Subject: Welcome');
    expect(content).toContain('token=abc');
  });

  test('production without SMTP refuses instead of dropping mail', () => {
    expect(() => createMailer({ production: true, smtp: null, uploadDir: '/x' })).toThrow(/SMTP/);
  });
});
