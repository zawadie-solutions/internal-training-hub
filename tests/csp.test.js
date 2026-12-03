import request from 'supertest';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createTestApp } from './helpers/app.js';

const MUX = { tokenId: 'id', tokenSecret: 's', webhookSecret: 'w', signingKeyId: 'k', signingPrivateKey: 'cGVt', testAssets: false };
const directive = (policy, name) => policy.split(';').map((d) => d.trim()).find((d) => d.startsWith(`${name} `)) ?? '';
let withMux, without;
beforeAll(async () => {
  withMux = await createTestApp({ mux: MUX });
  without = await createTestApp({ mux: null });
});
afterAll(async () => { await withMux?.drop(); await without?.drop(); });

const policyOf = async (t) => (await request(t.app).get('/api/health')).headers['content-security-policy'];

describe('content security policy (spec section 12: allows Mux, nothing more)', () => {
  test('with Mux set up: video, posters and uploads may come from Mux and Google storage, and nothing else changes', async () => {
    const policy = await policyOf(withMux);
    expect(directive(policy, 'media-src')).toMatch(/'self'/);
    expect(directive(policy, 'media-src')).toMatch(/blob:/);
    expect(directive(policy, 'media-src')).toMatch(/https:\/\/stream\.mux\.com/);
    expect(directive(policy, 'img-src')).toMatch(/https:\/\/image\.mux\.com/);
    expect(directive(policy, 'img-src')).toMatch(/data:/);
    expect(directive(policy, 'connect-src')).toMatch(/https:\/\/stream\.mux\.com/);
    expect(directive(policy, 'connect-src')).toMatch(/https:\/\/storage\.googleapis\.com/);
    expect(directive(policy, 'worker-src')).toMatch(/blob:/);
  });

  test('it stays strict: no wildcard host, no unsafe-eval, no unsafe-inline for scripts, default-src self, no framing', async () => {
    const policy = await policyOf(withMux);
    expect(policy).not.toMatch(/\s\*[\s;]|https:\/\/\*(\s|;|$)/);
    expect(policy).not.toContain("'unsafe-eval'");
    expect(directive(policy, 'script-src')).not.toContain("'unsafe-inline'");
    expect(directive(policy, 'default-src')).toBe("default-src 'self'");
    expect(directive(policy, 'object-src')).toBe("object-src 'none'");
    expect(directive(policy, 'frame-ancestors')).toMatch(/'self'/);
  });

  test('without Mux, no Mux host appears at all', async () => {
    const policy = await policyOf(without);
    expect(policy).not.toMatch(/mux\.com|googleapis/);
  });

  test('the other security headers are still there', async () => {
    const { headers } = await request(withMux.app).get('/api/health');
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['x-powered-by']).toBeUndefined();
    expect(headers['referrer-policy']).toBe('no-referrer');
  });
});

// Helmet's defaults use only 'self', 'none' and data:; nothing in them is unsafe-inline or unsafe-eval.
const ALLOWED = new Set(["'self'", "'none'", 'blob:', 'data:', 'https://stream.mux.com', 'https://image.mux.com', 'https://storage.googleapis.com']);
const sourcesOf = (policy) => policy.split(';').map((d) => d.trim()).filter(Boolean).flatMap((d) => d.split(/\s+/).slice(1));

describe('content security policy: exact allow-list', () => {
  test('style-src is exactly self, with and without Mux', async () => {
    expect(directive(await policyOf(withMux), 'style-src')).toBe("style-src 'self'");
    expect(directive(await policyOf(without), 'style-src')).toBe("style-src 'self'");
  });

  test('every source in every directive is on the allow-list (no other host, no wildcard, no unsafe-*)', async () => {
    for (const t of [withMux, without]) {
      for (const source of sourcesOf(await policyOf(t))) expect(ALLOWED.has(source), source).toBe(true);
    }
  });

  test('the allow-list check would reject a subdomain wildcard or an extra host', () => {
    const bad = (policy) => sourcesOf(policy).some((s) => !ALLOWED.has(s));
    expect(bad("img-src 'self' https://*.mux.com")).toBe(true);
    expect(bad("connect-src 'self' https://evil.example")).toBe(true);
    expect(bad("style-src 'self' 'unsafe-inline'")).toBe(true);
  });

  test('upgrade-insecure-requests is absent in development and present in production', async () => {
    expect(await policyOf(withMux)).not.toContain('upgrade-insecure-requests');
    const production = withMux.appWith({ production: true, appUrl: 'https://training.example.com', allowedOrigins: ['https://training.example.com'] });
    const policy = (await request(production).get('/api/health')).headers['content-security-policy'];
    expect(policy).toContain('upgrade-insecure-requests');
  });
});
