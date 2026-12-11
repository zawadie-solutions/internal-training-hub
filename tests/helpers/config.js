/** A complete configuration object for tests that build the app. */
export const testConfig = (overrides = {}) => ({
  production: false,
  port: 0,
  appUrl: 'http://localhost:3000',
  uploadDir: '',
  sessionSecret: 'test-secret-test-secret-test-secret-1234',
  bootstrapAdminEmail: null,
  allowedEmailDomains: [],
  smtp: null,
  allowedOrigins: ['http://localhost:3000'],
  mux: null,
  maxStoredVideos: 10,
  watchThresholdPercent: 90,
  ai: null,
  aiSpend: { inputPerMTok: 0.1, outputPerMTok: 0.5, monthlyBudgetUsd: null },
  coach: { mode: 'off', dailyLimit: 50 },
  ...overrides,
});
