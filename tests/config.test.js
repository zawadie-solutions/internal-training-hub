import os from 'node:os';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { ConfigError, loadConfig } from '../server/config.js';

const appRoot = path.resolve(os.tmpdir(), 'ith-app');
const good = {
  APP_URL: 'http://localhost:3000',
  DB_HOST: '127.0.0.1',
  DB_NAME: 'training',
  DB_USER: 'root',
  UPLOAD_DIR: path.resolve(os.tmpdir(), 'ith-uploads'),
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
    });
  });

  test('names every missing value', () => {
    expect(() => loadConfig({}, appRoot)).toThrow(ConfigError);
    expect(() => loadConfig({}, appRoot)).toThrow(/APP_URL, DB_HOST, DB_NAME, DB_USER, UPLOAD_DIR/);
  });

  test('production needs a database password and https', () => {
    expect(() => load({ NODE_ENV: 'production' })).toThrow(/DB_PASSWORD/);
    expect(() => load({ NODE_ENV: 'production', DB_PASSWORD: 'x' })).toThrow(/https/);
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
