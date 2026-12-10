import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const APP_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

export class ConfigError extends Error {}

/** US dollars per million tokens (https://developers.openai.com/api/docs/pricing, gpt-6-luna standard, 10 December 2026). */
export const DEFAULT_AI_PRICES = { inputPerMTok: 0.1, outputPerMTok: 0.5 };
export const MAX_AI_PRICE = 1000;

const isInside = (parent, child) => {
  const rel = path.relative(parent, child);
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
};

export function loadConfig(env = process.env, appRoot = APP_ROOT) {
  const value = (name) => String(env[name] ?? '').trim();
  const production = value('NODE_ENV') === 'production';

  const required = ['APP_URL', 'DB_HOST', 'DB_NAME', 'DB_USER', 'UPLOAD_DIR', 'SESSION_SECRET'];
  const MUX_NAMES = ['MUX_TOKEN_ID', 'MUX_TOKEN_SECRET', 'MUX_WEBHOOK_SECRET', 'MUX_SIGNING_KEY_ID', 'MUX_SIGNING_PRIVATE_KEY'];
  if (production) required.push('DB_PASSWORD', 'SMTP_HOST', 'SMTP_USER', 'SMTP_PASSWORD', 'MAIL_FROM', ...MUX_NAMES);
  const missing = required.filter((name) => !value(name));
  if (missing.length) {
    throw new ConfigError(`Missing required environment variable(s): ${missing.join(', ')}. See .env.example.`);
  }

  const sessionSecret = value('SESSION_SECRET');
  if (sessionSecret.length < 32) {
    throw new ConfigError(
      'SESSION_SECRET must be at least 32 characters. Make one with: node -e "console.log(require(\'node:crypto\').randomBytes(48).toString(\'base64url\'))"',
    );
  }

  const appUrl = value('APP_URL').replace(/\/+$/, '');
  if (!URL.canParse(appUrl)) throw new ConfigError('APP_URL must be a full address, for example https://training.example.com');
  if (!production && appUrl.startsWith('https://')) {
    throw new ConfigError('APP_URL starts with https:// but NODE_ENV is not production. Set NODE_ENV=production on the host so the production checks (mail, secure cookies) apply.');
  }
  if (production && !appUrl.startsWith('https://')) throw new ConfigError('APP_URL must start with https:// in production.');

  const uploadDir = value('UPLOAD_DIR');
  if (!path.isAbsolute(uploadDir)) throw new ConfigError('UPLOAD_DIR must be an absolute path.');
  if (isInside(appRoot, uploadDir)) throw new ConfigError('UPLOAD_DIR must be outside the app folder, or a redeploy deletes the files.');
  const replaced = path.resolve(uploadDir).split(path.sep).find((part) => part === 'hbuilds' || part === 'public_html');
  if (replaced) throw new ConfigError(`UPLOAD_DIR must not be inside ${replaced}: Hostinger overwrites it on every deploy.`);

  if (value('SMTP_HOST') && !value('MAIL_FROM')) throw new ConfigError('MAIL_FROM is required when SMTP_HOST is set.');

  let mux = null;
  if (!value('MUX_TOKEN_ID')) {
    // Mux is keyed on the token ID. Other Mux values without it are almost certainly a mistake: say so (names only, never values).
    const stray = MUX_NAMES.filter((name) => name !== 'MUX_TOKEN_ID' && value(name));
    if (stray.length) console.warn(`[config] ${stray.join(', ')} ${stray.length === 1 ? 'is' : 'are'} set but MUX_TOKEN_ID is empty, so Mux is off. Set MUX_TOKEN_ID to turn video on.`);
  }
  if (value('MUX_TOKEN_ID')) {
    const missingMux = MUX_NAMES.filter((name) => !value(name));
    if (missingMux.length) throw new ConfigError(`MUX_TOKEN_ID is set, so these are required too: ${missingMux.join(', ')}.`);
    const testAssets = value('MUX_TEST_ASSETS') === 'true';
    if (production && testAssets) throw new ConfigError('MUX_TEST_ASSETS must not be true in production: test videos are watermarked and last 10 seconds.');
    mux = {
      tokenId: value('MUX_TOKEN_ID'),
      tokenSecret: value('MUX_TOKEN_SECRET'),
      webhookSecret: value('MUX_WEBHOOK_SECRET'),
      signingKeyId: value('MUX_SIGNING_KEY_ID'),
      signingPrivateKey: value('MUX_SIGNING_PRIVATE_KEY'),
      testAssets,
    };
  }
  const maxVideosText = value('MUX_MAX_VIDEOS') || '10';
  if (!/^\d+$/.test(maxVideosText)) throw new ConfigError('MUX_MAX_VIDEOS must be a whole number (0 means no limit).');

  const thresholdText = value('WATCH_THRESHOLD_PERCENT') || '90';
  if (!/^\d+$/.test(thresholdText) || Number(thresholdText) < 1 || Number(thresholdText) > 100) {
    throw new ConfigError('WATCH_THRESHOLD_PERCENT must be a whole number from 1 to 100.');
  }

  // AI drafting (plan 2026-12-09, Q1, Q10): off unless AI_ENABLED is true, so nothing is sent to OpenAI by default.
  const aiEnabled = value('AI_ENABLED').toLowerCase();
  if (!['', 'true', 'false'].includes(aiEnabled)) throw new ConfigError('AI_ENABLED must be true or false.');
  let ai = null;
  if (aiEnabled === 'true') {
    if (!value('OPENAI_API_KEY')) throw new ConfigError('AI_ENABLED is true, so OPENAI_API_KEY is required too.');
    const model = value('OPENAI_MODEL') || 'gpt-6-luna';
    ai = { apiKey: value('OPENAI_API_KEY'), model, authoringModel: value('OPENAI_MODEL_AUTHORING') || model };
  }

  // The ask-the-coach chat (plan 2026-12-10, C1, C3): false (default) hides it, leads shows it to team leads and admins
  // only (for the evaluation in spec section 9), true shows it to everyone. It also needs AI_ENABLED=true.
  const coachText = value('AI_COACH_ENABLED').toLowerCase();
  if (!['', 'false', 'leads', 'true'].includes(coachText)) throw new ConfigError('AI_COACH_ENABLED must be true, leads or false.');
  const coachMode = { true: 'on', leads: 'leads' }[coachText] ?? 'off';
  if (coachMode !== 'off' && !ai) console.warn('[config] AI_COACH_ENABLED is set but AI_ENABLED is not true, so the coach stays hidden.');
  const dailyText = value('AI_DAILY_USER_LIMIT') || '50';
  if (!/^\d+$/.test(dailyText) || Number(dailyText) < 1 || Number(dailyText) > 10000) {
    throw new ConfigError('AI_DAILY_USER_LIMIT must be a whole number from 1 to 10000.');
  }

  // AI cost estimate and monthly budget (plan 2026-12-10, C6). Read even with AI off, so the AI usage screen can show
  // past months. Defaults: gpt-6-luna standard prices, OpenAI pricing page, checked 10 December 2026.
  const dollars = (name, fallback) => {
    const text = value(name);
    if (!text) return fallback;
    if (!/^\d+(\.\d+)?$/.test(text)) throw new ConfigError(`${name} must be a number of US dollars, for example 0.5.`);
    return Number(text);
  };
  // A price typo (500000 for 0.5) would make costs too large to record, so the budget would never stop.
  const price = (name, fallback) => {
    const amount = dollars(name, fallback);
    if (amount > MAX_AI_PRICE) throw new ConfigError(`${name} must be at most ${MAX_AI_PRICE} US dollars per million tokens.`);
    return amount;
  };
  const monthlyBudgetUsd = dollars('AI_MONTHLY_BUDGET_USD', null);
  if (monthlyBudgetUsd !== null && monthlyBudgetUsd < 0.01) throw new ConfigError('AI_MONTHLY_BUDGET_USD must be at least 0.01 US dollars, or empty for no budget.');
  const aiSpend = {
    inputPerMTok: price('AI_PRICE_INPUT_PER_MTOK', DEFAULT_AI_PRICES.inputPerMTok),
    outputPerMTok: price('AI_PRICE_OUTPUT_PER_MTOK', DEFAULT_AI_PRICES.outputPerMTok),
    monthlyBudgetUsd,
  };

  return {
    production,
    port: Number(value('PORT') || 3000),
    appUrl,
    db: {
      host: value('DB_HOST'),
      port: Number(value('DB_PORT') || 3306),
      user: value('DB_USER'),
      password: String(env.DB_PASSWORD ?? ''),
      database: value('DB_NAME'),
    },
    uploadDir: path.resolve(uploadDir),
    sessionSecret,
    bootstrapAdminEmail: value('BOOTSTRAP_ADMIN_EMAIL').toLowerCase() || null,
    allowedEmailDomains: value('ALLOWED_EMAIL_DOMAINS')
      .split(',')
      .map((domain) => domain.trim().toLowerCase().replace(/^@/, ''))
      .filter(Boolean),
    smtp: value('SMTP_HOST')
      ? {
          host: value('SMTP_HOST'),
          port: Number(value('SMTP_PORT') || 587),
          user: value('SMTP_USER'),
          password: String(env.SMTP_PASSWORD ?? ''),
          from: value('MAIL_FROM'),
        }
      : null,
    // The browser addresses allowed to send changes. Vite's dev server is allowed only outside production.
    allowedOrigins: [new URL(appUrl).origin, ...(production ? [] : ['http://localhost:5173'])],
    mux,
    maxStoredVideos: Number(maxVideosText),
    watchThresholdPercent: Number(thresholdText),
    ai,
    aiSpend,
    coach: { mode: coachMode, dailyLimit: Number(dailyText) },
  };
}
