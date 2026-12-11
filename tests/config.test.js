import os from 'node:os';
import path from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { ConfigError, loadConfig } from '../server/config.js';

const appRoot = path.resolve(os.tmpdir(), 'ith-app');
const good = {
  APP_URL: 'http://localhost:3000',
  DB_HOST: '127.0.0.1',
  DB_NAME: 'training',
  DB_USER: 'root',
  UPLOAD_DIR: path.resolve(os.tmpdir(), 'ith-uploads'),
  SESSION_SECRET: 'x'.repeat(40),
};
const load = (over = {}) => loadConfig({ ...good, ...over }, appRoot);

describe('configuration (spec section 13)', () => {
  test('returns typed settings with defaults', () => {
    expect(load()).toEqual({
      production: false,
      port: 3000,
      appUrl: 'http://localhost:3000',
      db: { host: '127.0.0.1', port: 3306, user: 'root', password: '', database: 'training' },
      uploadDir: good.UPLOAD_DIR,
      sessionSecret: good.SESSION_SECRET,
      bootstrapAdminEmail: null,
      allowedEmailDomains: [],
      smtp: null,
      allowedOrigins: ['http://localhost:3000', 'http://localhost:5173'],
      mux: null,
      maxStoredVideos: 10,
      watchThresholdPercent: 90,
      ai: null,
      aiSpend: { inputPerMTok: 0.1, outputPerMTok: 0.5, monthlyBudgetUsd: null },
      coach: { mode: 'off', dailyLimit: 50 },
    });
  });

  test('the coach is hidden by default; AI_COACH_ENABLED is false, leads or true; AI_DAILY_USER_LIMIT is 50 by default (C1, C3)', () => {
    const ai = { AI_ENABLED: 'true', OPENAI_API_KEY: 'sk-x' };
    expect(load(ai).coach).toEqual({ mode: 'off', dailyLimit: 50 });
    expect(load({ ...ai, AI_COACH_ENABLED: 'false' }).coach.mode).toBe('off');
    expect(load({ ...ai, AI_COACH_ENABLED: 'leads' }).coach.mode).toBe('leads');
    expect(load({ ...ai, AI_COACH_ENABLED: 'TRUE' }).coach.mode).toBe('on');
    expect(() => load({ AI_COACH_ENABLED: 'yes' })).toThrow(/AI_COACH_ENABLED must be true, leads or false/);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(load({ AI_COACH_ENABLED: 'true' }).ai).toBeNull();
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/AI_COACH_ENABLED is set but AI_ENABLED is not true/));
    } finally { warn.mockRestore(); }
    expect(load({ AI_DAILY_USER_LIMIT: '5' }).coach.dailyLimit).toBe(5);
    for (const bad of ['0', '-1', '2.5', 'many', '10001']) expect(() => load({ AI_DAILY_USER_LIMIT: bad })).toThrow(/AI_DAILY_USER_LIMIT must be a whole number/);
  });

  test('AI is off by default; AI_ENABLED=true needs OPENAI_API_KEY; the authoring model falls back to OPENAI_MODEL (Q1, Q10)', () => {
    expect(load().ai).toBeNull();
    expect(load({ AI_ENABLED: 'false', OPENAI_API_KEY: 'sk-x' }).ai).toBeNull();
    expect(() => load({ AI_ENABLED: 'true' })).toThrow(/OPENAI_API_KEY/);
    expect(() => load({ AI_ENABLED: 'yes' })).toThrow(/AI_ENABLED must be true or false/);
    expect(load({ AI_ENABLED: 'true', OPENAI_API_KEY: 'sk-x' }).ai).toEqual({ apiKey: 'sk-x', model: 'gpt-6-luna', authoringModel: 'gpt-6-luna' });
    expect(load({ AI_ENABLED: 'true', OPENAI_API_KEY: 'sk-x', OPENAI_MODEL: 'm1', OPENAI_MODEL_AUTHORING: 'm2' }).ai)
      .toEqual({ apiKey: 'sk-x', model: 'm1', authoringModel: 'm2' });
  });

  test('AI prices default to gpt-6-luna list prices and may be changed; the monthly budget is optional and above 0 (C6, FR-ADM-03)', () => {
    expect(load().aiSpend).toEqual({ inputPerMTok: 0.1, outputPerMTok: 0.5, monthlyBudgetUsd: null });
    expect(load({ AI_PRICE_INPUT_PER_MTOK: '1.25', AI_PRICE_OUTPUT_PER_MTOK: '10', AI_MONTHLY_BUDGET_USD: '25.50' }).aiSpend)
      .toEqual({ inputPerMTok: 1.25, outputPerMTok: 10, monthlyBudgetUsd: 25.5 });
    expect(load({ AI_PRICE_INPUT_PER_MTOK: '0' }).aiSpend.inputPerMTok).toBe(0);
    expect(() => load({ AI_PRICE_INPUT_PER_MTOK: '-1' })).toThrow(/AI_PRICE_INPUT_PER_MTOK must be a number of US dollars/);
    expect(() => load({ AI_PRICE_OUTPUT_PER_MTOK: '$0.50' })).toThrow(/AI_PRICE_OUTPUT_PER_MTOK/);
    expect(() => load({ AI_MONTHLY_BUDGET_USD: 'ten' })).toThrow(/AI_MONTHLY_BUDGET_USD must be a number/);
    expect(() => load({ AI_MONTHLY_BUDGET_USD: '0' })).toThrow(/AI_MONTHLY_BUDGET_USD must be at least 0.01/);
    expect(() => load({ AI_MONTHLY_BUDGET_USD: '0.0000001' })).toThrow(/AI_MONTHLY_BUDGET_USD must be at least 0.01/);
    expect(load({ AI_MONTHLY_BUDGET_USD: '0.01' }).aiSpend.monthlyBudgetUsd).toBe(0.01);
    // A typo such as 500000 would make costs too large to record: prices are at most 1000 dollars per million tokens.
    expect(() => load({ AI_PRICE_OUTPUT_PER_MTOK: '500000' })).toThrow(/AI_PRICE_OUTPUT_PER_MTOK must be at most 1000/);
    expect(() => load({ AI_PRICE_INPUT_PER_MTOK: '1000.01' })).toThrow(/AI_PRICE_INPUT_PER_MTOK must be at most 1000/);
    expect(load({ AI_PRICE_INPUT_PER_MTOK: '1000' }).aiSpend.inputPerMTok).toBe(1000);
  });

  test('WATCH_THRESHOLD_PERCENT is a whole number from 1 to 100, 90 by default (FR-PRG-02)', () => {
    expect(load().watchThresholdPercent).toBe(90);
    expect(load({ WATCH_THRESHOLD_PERCENT: '75' }).watchThresholdPercent).toBe(75);
    expect(load({ WATCH_THRESHOLD_PERCENT: '1' }).watchThresholdPercent).toBe(1);
    expect(load({ WATCH_THRESHOLD_PERCENT: '100' }).watchThresholdPercent).toBe(100);
    for (const bad of ['0', '101', 'x', '89.5', '-1']) {
      expect(() => load({ WATCH_THRESHOLD_PERCENT: bad })).toThrow(ConfigError);
      expect(() => load({ WATCH_THRESHOLD_PERCENT: bad })).toThrow(/WATCH_THRESHOLD_PERCENT/);
    }
  });

  test('Mux is optional locally: no MUX_TOKEN_ID means no Mux and a default storage limit of 10', () => {
    const config = load();
    expect(config.mux).toBeNull();
    expect(config.maxStoredVideos).toBe(10);
  });

  test('once MUX_TOKEN_ID is set, the other Mux values are required and named', () => {
    expect(() => load({ MUX_TOKEN_ID: 'id' })).toThrow(/MUX_TOKEN_SECRET, MUX_WEBHOOK_SECRET, MUX_SIGNING_KEY_ID, MUX_SIGNING_PRIVATE_KEY/);
    const mux = { MUX_TOKEN_ID: 'id', MUX_TOKEN_SECRET: 's', MUX_WEBHOOK_SECRET: 'w', MUX_SIGNING_KEY_ID: 'k', MUX_SIGNING_PRIVATE_KEY: 'cGVt' };
    expect(load(mux).mux).toEqual({
      tokenId: 'id', tokenSecret: 's', webhookSecret: 'w', signingKeyId: 'k', signingPrivateKey: 'cGVt', testAssets: false,
    });
    expect(load({ ...mux, MUX_TEST_ASSETS: 'true' }).mux.testAssets).toBe(true);
  });

  test('Mux values set without MUX_TOKEN_ID log one warning that names them (never their values) and says Mux is off', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(load({ MUX_TOKEN_SECRET: 'super-secret-value', MUX_WEBHOOK_SECRET: 'whsec_hidden' }).mux).toBeNull();
      expect(warn).toHaveBeenCalledTimes(1);
      const line = String(warn.mock.calls[0][0]);
      expect(line).toContain('MUX_TOKEN_SECRET');
      expect(line).toContain('MUX_WEBHOOK_SECRET');
      expect(line).not.toContain('MUX_SIGNING_KEY_ID');
      expect(line).toMatch(/MUX_TOKEN_ID is empty/);
      expect(line).toMatch(/Mux is off/);
      expect(line).not.toMatch(/super-secret-value|whsec_hidden/);
      warn.mockClear();
      load();                                              // nothing set: no warning
      load({ MUX_MAX_VIDEOS: '5' });                       // not a credential: no warning
      expect(warn).not.toHaveBeenCalled();
    } finally { warn.mockRestore(); }
  });

  test('production requires every Mux value and refuses test assets', () => {
    const base = {
      NODE_ENV: 'production', APP_URL: 'https://training.example.com', DB_PASSWORD: 'x',
      SMTP_HOST: 'smtp.example.com', SMTP_USER: 'u', SMTP_PASSWORD: 'p', MAIL_FROM: 'Hub <hub@example.com>',
    };
    expect(() => load(base)).toThrow(/MUX_TOKEN_ID, MUX_TOKEN_SECRET, MUX_WEBHOOK_SECRET, MUX_SIGNING_KEY_ID, MUX_SIGNING_PRIVATE_KEY/);
    const mux = { MUX_TOKEN_ID: 'id', MUX_TOKEN_SECRET: 's', MUX_WEBHOOK_SECRET: 'w', MUX_SIGNING_KEY_ID: 'k', MUX_SIGNING_PRIVATE_KEY: 'cGVt' };
    expect(load({ ...base, ...mux }).mux.tokenId).toBe('id');
    expect(() => load({ ...base, ...mux, MUX_TEST_ASSETS: 'true' })).toThrow(/MUX_TEST_ASSETS/);
  });

  test('MUX_MAX_VIDEOS is a whole number, 0 means no limit', () => {
    expect(load({ MUX_MAX_VIDEOS: '25' }).maxStoredVideos).toBe(25);
    expect(load({ MUX_MAX_VIDEOS: '0' }).maxStoredVideos).toBe(0);
    expect(() => load({ MUX_MAX_VIDEOS: 'many' })).toThrow(/MUX_MAX_VIDEOS/);
    expect(() => load({ MUX_MAX_VIDEOS: '-1' })).toThrow(/MUX_MAX_VIDEOS/);
  });

  test('names every missing value', () => {
    expect(() => loadConfig({}, appRoot)).toThrow(ConfigError);
    expect(() => loadConfig({}, appRoot)).toThrow(/APP_URL, DB_HOST, DB_NAME, DB_USER, UPLOAD_DIR, SESSION_SECRET/);
  });

  test('production needs a database password, https and a mailbox', () => {
    expect(() => load({ NODE_ENV: 'production' })).toThrow(/DB_PASSWORD, SMTP_HOST, SMTP_USER, SMTP_PASSWORD, MAIL_FROM/);
    const mail = {
      DB_PASSWORD: 'x', SMTP_HOST: 'smtp.example.com', SMTP_USER: 'u', SMTP_PASSWORD: 'p', MAIL_FROM: 'Hub <hub@example.com>',
      MUX_TOKEN_ID: 'id', MUX_TOKEN_SECRET: 's', MUX_WEBHOOK_SECRET: 'w', MUX_SIGNING_KEY_ID: 'k', MUX_SIGNING_PRIVATE_KEY: 'cGVt',
    };
    expect(() => load({ NODE_ENV: 'production', ...mail })).toThrow(/https/);
    const prod = load({ NODE_ENV: 'production', APP_URL: 'https://training.example.com', ...mail });
    expect(prod.allowedOrigins).toEqual(['https://training.example.com']);
    expect(prod.smtp).toEqual({ host: 'smtp.example.com', port: 587, user: 'u', password: 'p', from: 'Hub <hub@example.com>' });
  });

  test('an https APP_URL without NODE_ENV=production is refused, plain localhost still loads', () => {
    expect(() => load({ APP_URL: 'https://training.example.com' })).toThrow(ConfigError);
    expect(() => load({ APP_URL: 'https://training.example.com' })).toThrow(/NODE_ENV/);
    expect(() => load({ APP_URL: 'https://training.example.com', NODE_ENV: 'development' })).toThrow(/NODE_ENV/);
    expect(load({ APP_URL: 'http://localhost:3000' }).production).toBe(false);
  });

  test('the session secret must be long enough to be a secret', () => {
    expect(() => load({ SESSION_SECRET: 'short' })).toThrow(/SESSION_SECRET must be at least 32/);
  });

  test('reads the bootstrap admin and the allowed email domains', () => {
    const config = load({ BOOTSTRAP_ADMIN_EMAIL: ' Admin@Zawadie.com ', ALLOWED_EMAIL_DOMAINS: 'zawadie.com, @Example.org ,' });
    expect(config.bootstrapAdminEmail).toBe('admin@zawadie.com');
    expect(config.allowedEmailDomains).toEqual(['zawadie.com', 'example.org']);
  });

  test('SMTP_HOST without MAIL_FROM is refused', () => {
    expect(() => load({ SMTP_HOST: 'smtp.example.com' })).toThrow(/MAIL_FROM/);
  });
  test.each([
    ['a relative path', 'uploads', /absolute/],
    ['inside the app folder', path.join(appRoot, 'uploads'), /outside/],
    ['the app folder itself', appRoot, /outside/],
    ['inside a Hostinger build folder', path.resolve('/home/u1/domains/x/hbuilds/uploads'), /hbuilds/],
    ['inside the public folder', path.resolve('/home/u1/domains/x/public_html/files'), /public_html/],
  ])('refuses an upload folder that is %s', (_name, dir, message) => {
    expect(() => load({ UPLOAD_DIR: dir })).toThrow(message);
  });
});
