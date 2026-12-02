import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const APP_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

export class ConfigError extends Error {}

const isInside = (parent, child) => {
  const rel = path.relative(parent, child);
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
};

export function loadConfig(env = process.env, appRoot = APP_ROOT) {
  const value = (name) => String(env[name] ?? '').trim();
  const production = value('NODE_ENV') === 'production';

  const required = ['APP_URL', 'DB_HOST', 'DB_NAME', 'DB_USER', 'UPLOAD_DIR'];
  if (production) required.push('DB_PASSWORD');
  const missing = required.filter((name) => !value(name));
  if (missing.length) {
    throw new ConfigError(`Missing required environment variable(s): ${missing.join(', ')}. See .env.example.`);
  }

  const appUrl = value('APP_URL').replace(/\/+$/, '');
  if (!URL.canParse(appUrl)) throw new ConfigError('APP_URL must be a full address, for example https://training.example.com');
  if (production && !appUrl.startsWith('https://')) throw new ConfigError('APP_URL must start with https:// in production.');

  const uploadDir = value('UPLOAD_DIR');
  if (!path.isAbsolute(uploadDir)) throw new ConfigError('UPLOAD_DIR must be an absolute path.');
  if (isInside(appRoot, uploadDir)) throw new ConfigError('UPLOAD_DIR must be outside the app folder, or a redeploy deletes the files.');
  const replaced = path.resolve(uploadDir).split(path.sep).find((part) => part === 'hbuilds' || part === 'public_html');
  if (replaced) throw new ConfigError(`UPLOAD_DIR must not be inside ${replaced}: Hostinger overwrites it on every deploy.`);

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
  };
}
