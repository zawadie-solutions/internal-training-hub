/**
 * One-off checks that the real OpenAI and SMTP settings work (scripts/check-ai.js, scripts/check-mail.js). They use
 * the same provider and mailer as the app, so a pass here means quiz drafts, the coach and invitation emails can work.
 * Nothing secret is returned: no key, password or token.
 */

const CHECK_SCHEMA = {
  type: 'object',
  properties: { reply: { type: 'string' } },
  required: ['reply'],
  additionalProperties: false,
};

/**
 * One small structured call through `ai.structured`, so it passes the monthly budget stop and is logged in ai_usage
 * (task `connection_check`, no person) like any other call. Returns what the script prints.
 */
export async function checkAi({ ai, db }) {
  if (!ai.available) {
    return { ok: false, message: 'AI is off. Set AI_ENABLED=true and OPENAI_API_KEY in .env, then run this again.' };
  }
  const model = ai.models.default;
  const started = Date.now();
  try {
    const data = await ai.structured({
      db,
      task: 'connection_check',
      model,
      instructions: 'You are checking a connection. Answer with the JSON the schema asks for.',
      input: 'Reply with the single word: ready',
      schemaName: 'connection_check',
      schema: CHECK_SCHEMA,
      maxOutputTokens: 200,
      validate: (d) => d,
    });
    return { ok: true, message: `OpenAI answered with model ${model} in ${Date.now() - started} ms: "${String(data.reply).slice(0, 40)}". The call is logged on the AI usage screen as "Connection checks".` };
  } catch (err) {
    return { ok: false, message: `OpenAI call failed with model ${model}: ${err.publicMessage ?? err.message}` };
  }
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Sends one test message through the configured mailer. */
export async function checkMail({ mailer, config, to }) {
  if (!to || !EMAIL.test(to)) return { ok: false, message: 'Give the address to send to: npm run check:mail -- you@example.com' };
  if (!config.smtp) {
    return { ok: false, message: 'SMTP_HOST is empty, so mail is only saved in UPLOAD_DIR/dev-mail. Set SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD and MAIL_FROM in .env, then run this again.' };
  }
  try {
    await mailer.send({
      to,
      subject: 'Internal Training Hub: test email',
      text: `This is a test email from the Internal Training Hub at ${config.appUrl}.\n\nIf you can read it, invitation and password reset emails can be sent.\n`,
    });
    return { ok: true, message: `Sent through ${config.smtp.host}:${config.smtp.port} from ${config.smtp.from} to ${to}. Check the inbox (and the spam folder).` };
  } catch (err) {
    // Nodemailer errors carry the server's answer, never the password.
    return { ok: false, message: `Sending through ${config.smtp.host}:${config.smtp.port} failed: ${err.message}` };
  }
}
