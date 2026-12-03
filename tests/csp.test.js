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
    expect(directive(policy, 'media-src')).toBe("media-src 'self' blob: https://*.mux.com");
    expect(directive(policy, 'img-src')).toBe("img-src 'self' data: https://image.mux.com");
    expect(directive(policy, 'connect-src')).toBe("connect-src 'self' https://*.mux.com https://storage.googleapis.com");
    expect(directive(policy, 'worker-src')).toBe("worker-src 'self' blob:");
    expect(directive(policy, 'form-action')).toBe("form-action 'self' https://*.mux.com https://storage.googleapis.com");
    expect(policy).not.toMatch(/litix/);
  });

  test('it stays strict: no wildcard host, no unsafe-eval, no unsafe-inline for scripts, default-src self, no framing', async () => {
    const policy = await policyOf(withMux);
    // The only wildcard is Mux's own domain (Mux's documented policy).
    expect(policy.match(/[^\s;]*\*[^\s;]*/g).every((w) => w === 'https://*.mux.com')).toBe(true);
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
const ALLOWED = new Set(["'self'", "'none'", 'data:']);
// Mux's documented content security policy page; only when Mux is set up, and only in the directives that need them.
const MUX_ONLY = {
  'https://*.mux.com': ['media-src', 'connect-src', 'img-src', 'form-action'],
  'https://image.mux.com': ['img-src'],
  'https://storage.googleapis.com': ['connect-src', 'form-action'],
  'blob:': ['media-src', 'worker-src'],
};
// Pairs of [directive, source]. 'unsafe-inline' is allowed only for <style> elements (style-src-elem), and only with Mux.
const pairsOf = (policy) => policy.split(';').map((d) => d.trim()).filter(Boolean)
  .flatMap((d) => { const [name, ...sources] = d.split(/\s+/); return sources.map((s) => [name, s]); });
const sourcesOf = (policy) => pairsOf(policy).map(([, s]) => s);
const rejected = (policy, { mux }) => pairsOf(policy).filter(([name, s]) => !(
  ALLOWED.has(s) || (s === 'blob:' && name === 'worker-src') || (mux && MUX_ONLY[s]?.includes(name)) || (s === "'unsafe-inline'" && name === 'style-src-elem' && mux)));

describe('content security policy: exact allow-list', () => {
  test('style-src is exactly self, with and without Mux', async () => {
    expect(directive(await policyOf(withMux), 'style-src')).toBe("style-src 'self'");
    expect(directive(await policyOf(without), 'style-src')).toBe("style-src 'self'");
  });

  test('with Mux, style elements (and only they) may be inline, because Mux custom elements inject <style>', async () => {
    const policy = await policyOf(withMux);
    expect(directive(policy, 'style-src-elem')).toBe("style-src-elem 'self' 'unsafe-inline'");
    expect(directive(policy, 'script-src')).not.toContain("'unsafe-inline'");
    expect(directive(policy, 'script-src-attr')).not.toContain("'unsafe-inline'");
  });

  test('script-src and script-src-attr are exact: no Mux host, no wildcard, with or without Mux', async () => {
    for (const t of [withMux, without]) {
      const policy = await policyOf(t);
      expect(directive(policy, 'script-src')).toBe("script-src 'self'");
      expect(directive(policy, 'script-src-attr')).toBe("script-src-attr 'none'");
    }
  });

  test('without Mux there is no style-src-elem directive and nothing is inline', async () => {
    const policy = await policyOf(without);
    expect(directive(policy, 'style-src-elem')).toBe('');
    expect(policy).not.toContain("'unsafe-inline'");
  });

  test('every source in every directive is on the allow-list (no other host, no wildcard, no unsafe-* except inline style elements with Mux)', async () => {
    expect(rejected(await policyOf(withMux), { mux: true })).toEqual([]);
    expect(rejected(await policyOf(without), { mux: false })).toEqual([]);
  });

  test('the allow-list check would reject a wildcard host, an extra host, and unsafe-inline anywhere but style-src-elem with Mux', () => {
    const bad = (policy, mux = true) => rejected(policy, { mux }).length > 0;
    expect(bad("img-src 'self' https://*.example.com")).toBe(true);
    expect(bad("img-src 'self' https://*.litix.io")).toBe(true);
    expect(bad("img-src 'self' *")).toBe(true);
    expect(bad("img-src 'self' https://*.mux.com")).toBe(false);
    expect(bad("img-src 'self' https://*.mux.com", false)).toBe(true);
    expect(bad("img-src 'self' https://stream.mux.com")).toBe(true);
    expect(bad("connect-src 'self' https://evil.example")).toBe(true);
    expect(bad("style-src 'self' 'unsafe-inline'")).toBe(true);
    expect(bad("script-src 'self' 'unsafe-inline'")).toBe(true);
    expect(bad("style-src-elem 'self' 'unsafe-inline'", false)).toBe(true);
    expect(bad("style-src-elem 'self' 'unsafe-inline'")).toBe(false);
  });

  test('the allow-list check rejects a Mux host in a directive that should not carry it', () => {
    const bad = (policy) => rejected(policy, { mux: true }).length > 0;
    expect(bad("script-src 'self' https://*.mux.com")).toBe(true);
    expect(bad("script-src-attr 'self' https://*.mux.com")).toBe(true);
    expect(bad("default-src 'self' https://*.mux.com")).toBe(true);
    expect(bad("script-src 'self' blob:")).toBe(true);
    expect(bad("img-src 'self' https://storage.googleapis.com")).toBe(true);
    expect(bad("media-src 'self' blob: https://*.mux.com")).toBe(false);
    expect(bad("worker-src 'self' blob:")).toBe(false);
    expect(bad("form-action 'self' https://*.mux.com https://storage.googleapis.com")).toBe(false);
  });

  test('upgrade-insecure-requests is absent in development and present in production', async () => {
    expect(await policyOf(withMux)).not.toContain('upgrade-insecure-requests');
    const production = withMux.appWith({ production: true, appUrl: 'https://training.example.com', allowedOrigins: ['https://training.example.com'] });
    const policy = (await request(production).get('/api/health')).headers['content-security-policy'];
    expect(policy).toContain('upgrade-insecure-requests');
  });
});
